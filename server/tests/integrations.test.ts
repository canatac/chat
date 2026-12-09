import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { createServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DB } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { IntegrationTokens, IntegrationError, digest } from '../src/integrations/store.js';

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'integration-api-'));
  const seed = new DB(root); for (const name of ['Alice', 'Bob', 'Root']) seed.createUser(name, hashPassword('password123')); seed.close();
  const config = loadConfig({ JWT_SECRET: 'integration-tests-secret', ADMIN_NAMES: 'Alice', SUPERADMIN_NAMES: 'Root', FILE_STORAGE_MIN_FREE_MB: '0' });
  let ctx = createServer(config, root), base = '';
  const listen = async () => { await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${(ctx.server.address() as { port: number }).port}`; };
  await listen();
  t.after(async () => { await ctx.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const call = (route: string, token = '', body?: unknown, method = body === undefined ? 'GET' : 'POST', headers: Record<string, string> = {}) => fetch(base + '/api' + route, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = async (name: string) => { const response = await call('/auth/login', '', { name, password: 'password123' }); assert.equal(response.status, 200); return response.json() as Promise<{ token: string; user: { id: number } }>; };
  const alice = await login('Alice'), bob = await login('Bob'), admin = await login('Root');
  const create = async () => { const response = await call('/rooms/1/api-tokens', alice.token, { name: 'Mon application', expiresInDays: 30 }); assert.equal(response.status, 201, await response.clone().text()); return response.json() as Promise<{ token: string; integration: { id: string } }>; };
  return { root, get ctx() { return ctx; }, get base() { return base; }, call, alice, bob, admin, create,
    restart: async () => { await ctx.close(); ctx = createServer(config, root); await listen(); } };
}
const payload = (recipients: number[] | 'all', message = 'Le traitement est terminé.') => ({ title: 'Traitement terminé', message, recipients });

test('API : token de salon à usage limité, secret visible une fois, stockage par empreinte et droits admin', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.call('/rooms/1/api-tokens', f.bob.token, { name: 'Interdit' })).status, 403);
  const integration = await f.create(); assert.match(integration.token, /^chrn_[A-Za-z0-9_-]{43}$/);
  const listed = await (await f.call('/rooms/1/api-tokens', f.alice.token)).json(); assert.equal(listed.tokens.length, 1);
  assert.ok(!JSON.stringify(listed).includes(integration.token)); assert.equal(listed.tokens[0].token_hash, undefined);
  const db = new DatabaseSync(path.join(f.root, 'directory.db'), { readOnly: true });
  try { const row = db.prepare('SELECT * FROM integration_tokens').get()!; assert.equal(row.token_hash, digest(integration.token)); assert.notEqual(row.prefix, integration.token); } finally { db.close(); }
  assert.equal((await f.call('/me', integration.token)).status, 401);
  assert.equal((await f.call('/messages', integration.token)).status, 401);
  assert.equal((await f.call('/rooms/1/api-tokens', integration.token)).status, 401);
  assert.equal((await f.call('/v1/rooms/1/members', f.alice.token)).status, 401);
  const members = await (await f.call('/v1/rooms/1/members', integration.token)).json(); assert.ok(members.members.some((m: { id: number }) => m.id === f.bob.user.id));
  assert.deepEqual(Object.keys(members.members[0]).sort(), ['id', 'name']);
  assert.equal((await f.call('/rooms/1/api-tokens/' + integration.integration.id, f.alice.token, undefined, 'DELETE')).status, 204);
  assert.equal((await f.call('/v1/rooms/1/members', integration.token)).status, 401);
});

test('API : notification persistée et temps réel pour les seuls destinataires, sans commande IA', async (t) => {
  const f = await fixture(t), integration = await f.create();
  const ws = new WebSocket(f.base.replace('http:', 'ws:') + '/ws?room=1&token=' + encodeURIComponent(f.bob.token));
  const events: { type: string; notification?: { messageId: number } }[] = [];
  ws.on('message', (raw) => events.push(JSON.parse(raw.toString())));
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  t.after(() => ws.terminate());
  const response = await f.call('/v1/rooms/1/notifications', integration.token, payload([f.bob.user.id], '@assistant Résume ce message.'), 'POST', { 'Idempotency-Key': 'evt-01' });
  assert.equal(response.status, 201, await response.clone().text()); const sent = await response.json();
  assert.equal(sent.notifiedUsers, 1); assert.equal(sent.replayed, false);
  assert.equal((await (await f.call('/notifications', f.bob.token)).json()).unread, 1);
  assert.equal((await (await f.call('/notifications', f.alice.token)).json()).unread, 0);
  for (let n = 0; n < 40 && !events.some((e) => e.type === 'notificationsChanged'); n++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(events.some((e) => e.type === 'notificationsChanged' && e.notification?.messageId === sent.messageId));
  const messages = await (await f.call('/messages', f.alice.token)).json();
  assert.ok(messages.messages.some((m: { id: number; content: string; user: { isBot: boolean } }) => m.id === sent.messageId && m.content.includes('Mon application') && m.user.isBot));
  assert.equal(f.ctx.db.listMessages(50).length, 1);
  ws.terminate();
});

test('API : idempotence après redémarrage, collision détectée et absence de doublons', async (t) => {
  const f = await fixture(t), integration = await f.create(); const body = payload([f.bob.user.id]); const headers = { 'Idempotency-Key': 'stable-event' };
  const first = await (await f.call('/v1/rooms/1/notifications', integration.token, body, 'POST', headers)).json();
  await f.restart();
  const response = await f.call('/v1/rooms/1/notifications', integration.token, body, 'POST', headers); assert.equal(response.status, 200);
  const repeated = await response.json(); assert.equal(repeated.messageId, first.messageId); assert.equal(repeated.replayed, true);
  assert.equal((await f.call('/v1/rooms/1/notifications', integration.token, { ...body, message: 'Différent' }, 'POST', headers)).status, 409);
  assert.equal(f.ctx.db.listMessages(50).length, 1); assert.equal((await (await f.call('/notifications', f.bob.token)).json()).unread, 1);
});

test('API : refus entre salons, destinataires étrangers, archivage et suppression de l’émetteur admin', async (t) => {
  const f = await fixture(t), integration = await f.create();
  const other = await (await f.call('/auth/register', '', { name: 'Charlie', email: 'charlie@example.test', password: 'password123', roomName: 'Autre salon' })).json();
  const otherRoom = other.roomId;
  assert.equal((await f.call(`/v1/rooms/${otherRoom}/notifications`, integration.token, payload('all'))).status, 403);
  assert.equal((await f.call('/v1/rooms/1/notifications', integration.token, payload([f.bob.user.id, other.user.id]))).status, 422);
  assert.equal((await f.call(`/rooms/${otherRoom}/api-tokens`, f.alice.token)).status, 403);
  assert.equal(f.ctx.db.listMessages(50).length, 0);
  assert.equal((await f.call('/rooms/1/archive', f.admin.token, { archived: true }, 'PUT')).status, 200);
  assert.equal((await f.call('/v1/rooms/1/notifications', integration.token, payload('all'))).status, 403);
  await f.call('/rooms/1/archive', f.admin.token, { archived: false }, 'PUT');
  assert.equal((await f.call(`/rooms/1/members/${f.alice.user.id}`, f.admin.token, undefined, 'DELETE')).status, 204);
  assert.equal((await f.call('/v1/rooms/1/notifications', integration.token, payload('all'))).status, 403);
});

test('API : validation stricte, réponses JSON et sélection explicite du salon entier', async (t) => {
  const f = await fixture(t), integration = await f.create();
  for (const body of [ { title: 'X', message: 'X' }, { ...payload('all'), userId: 12 }, { ...payload('all'), url: 'javascript:alert(1)' }, payload([f.bob.user.id, f.bob.user.id]) ])
    assert.equal((await f.call('/v1/rooms/1/notifications', integration.token, body)).status, 400);
  const malformed = await fetch(f.base + '/api/v1/rooms/1/notifications', { method: 'POST', headers: { Authorization: 'Bearer ' + integration.token, 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(malformed.status, 400); assert.match(malformed.headers.get('Content-Type')!, /json/);
  assert.equal((await f.call('/v1/rooms/1/notifications', integration.token, payload('all', 'é'.repeat(10_000)))).status, 413);
  const sent = await (await f.call('/v1/rooms/1/notifications', integration.token, payload('all'))).json(); assert.equal(sent.notifiedUsers, 3);
  assert.equal((await (await f.call('/notifications', f.bob.token)).json()).unread, 1);
});

test('API : durée de vie et compteurs de débit persistés et bornés par token, salon et VM', () => {
  const db = new DatabaseSync(':memory:'); let now = Date.UTC(2026, 11, 9);
  db.exec('CREATE TABLE rooms (id INTEGER PRIMARY KEY); CREATE TABLE accounts (id INTEGER PRIMARY KEY); INSERT INTO rooms VALUES (1),(2),(3); INSERT INTO accounts VALUES (1);');
  const store = new IntegrationTokens(db, () => now);
  try {
    const raw = store.create(1, 1, 'Client', 1).token, row = store.authenticate(raw);
    for (let n = 0; n < 30; n++) store.consume(row);
    assert.throws(() => new IntegrationTokens(db, () => now).consume(row), (e: unknown) => e instanceof IntegrationError && e.statusCode === 429 && e.retryAfter === 60);
    const second = store.authenticate(store.create(1, 1, 'Deuxième client', 1).token); for (let n = 0; n < 30; n++) store.consume(second);
    const roomLimited = store.authenticate(store.create(1, 1, 'Troisième client', 1).token);
    assert.throws(() => store.consume(roomLimited), (e: unknown) => e instanceof IntegrationError && e.statusCode === 429);
    for (let c = 0; c < 2; c++) { const next = store.authenticate(store.create(2, 1, 'Autre client', 1).token); for (let n = 0; n < 30; n++) store.consume(next); }
    const vmLimited = store.authenticate(store.create(3, 1, 'Autre salon', 1).token); assert.throws(() => store.consume(vmLimited), IntegrationError);
    now += 60_000; store.consume(row);
    now += 86_400_000; assert.throws(() => store.authenticate(raw), (e: unknown) => e instanceof IntegrationError && e.statusCode === 401);
  } finally { db.close(); }
});

test('API : une limite HTTP renvoie Retry-After et les quotas de création sont partagés', async (t) => {
  const f = await fixture(t), integration = await f.create();
  for (let n = 0; n < 30; n++) assert.equal((await f.call('/v1/rooms/1/members', integration.token)).status, 200);
  const response = await f.call('/v1/rooms/1/members', integration.token); assert.equal(response.status, 429); assert.ok(Number(response.headers.get('Retry-After')) > 0);
  for (let n = 0; n < 9; n++) await f.create();
  assert.equal((await f.call('/rooms/1/api-tokens', f.alice.token, { name: 'Trop de tokens' })).status, 409);
});
