import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import jwt from 'jsonwebtoken';
import { WebSocket } from 'ws';
import { createServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashPassword, signToken, verifyPassword } from '../src/auth.js';
import { DB } from '../src/db.js';
import { DocumentError } from '../src/documents/limits.js';

const originalPassword = 'mot-de-passe-initial-test';
const personalPassword = 'mot-de-passe-personnel-test';
const jwtSecret = 'temporary-password-tests-secret';
type Session = { token: string; user: { id: number; name: string; role: string }; roomId: number };
type Issued = { temporaryPassword: string; expiresAt: number; login: string; member: { id: number; temporaryPasswordExpiresAt: number } };
type Challenge = { passwordChangeRequired: true; changeToken: string; expiresAt: number; token?: string };

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temporary-password-'));
  const seed = new DB(dir);
  for (const name of ['Alice', 'Bob', 'Carol', 'Root']) seed.createUser(name, hashPassword(originalPassword));
  seed.close();
  const config = loadConfig({ JWT_SECRET: jwtSecret, ADMIN_NAMES: 'Alice,Carol', SUPERADMIN_NAMES: 'Root', FILE_STORAGE_MIN_FREE_MB: '0' });
  let ctx = createServer(config, dir), base = '';
  async function listen() {
    await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + (ctx.server.address() as { port: number }).port;
  }
  await listen();
  t.after(async () => { await ctx.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = (route: string, token = '', body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
    fetch(base + '/api' + route, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
  async function json<T>(response: Response, status = 200): Promise<T> {
    assert.equal(response.status, status, await response.clone().text()); return response.json() as Promise<T>;
  }
  const login = (name: string, password = originalPassword) => call('/auth/login', '', { name, password });
  const alice = await json<Session>(await login('Alice')), bob = await json<Session>(await login('Bob'));
  const carol = await json<Session>(await login('Carol')), root = await json<Session>(await login('Root'));
  const reset = (accountId = bob.user.id, actor = alice) =>
    call('/rooms/1/members/' + accountId + '/temporary-password', actor.token, {}).then((response) => json<Issued>(response));
  function sql<T>(query: string, args: (string | number)[] = [], write = false): T {
    const db = new DatabaseSync(path.join(dir, 'directory.db'));
    try { return (write ? db.prepare(query).run(...args) : db.prepare(query).get(...args)) as T; }
    finally { db.close(); }
  }
  const socket = async (token: string) => {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?room=1&token=' + encodeURIComponent(token));
    t.after(() => ws.terminate());
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    return ws;
  };
  return { get ctx() { return ctx; }, config, call, json, alice, bob, carol, root, reset, login, sql, socket,
    restart: async () => { await ctx.close(); ctx = createServer(config, dir); await listen(); } };
}

test('réinitialise sans suppression, ferme les sessions et impose un changement avant toute connexion normale', async (t) => {
  const f = await fixture(t);
  const message = f.ctx.db.insertMessage(f.bob.user.id, 'Message conservé après réinitialisation');
  await f.json(await f.call('/agenda', f.alice.token, { title: 'Réunion conservée', agenda: '',
    startsAt: Date.parse('2032-01-12T10:00:00Z'), timeZone: 'Europe/Paris', durationMinutes: 30, participantIds: [f.bob.user.id] }), 201);
  const ws = await f.socket(f.bob.token);
  const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
  const before = Date.now();
  const issued = await f.reset();
  assert.match(issued.temporaryPassword, /^[A-Za-z0-9_-]{24}$/);
  assert.ok(issued.expiresAt >= before + 24 * 60 * 60_000);
  assert.ok(issued.expiresAt <= Date.now() + 24 * 60 * 60_000);
  assert.equal(issued.login, 'Bob'); assert.equal(issued.member.id, f.bob.user.id);
  assert.equal(await closed, 4003);
  assert.equal((await f.call('/me', f.bob.token)).status, 401);
  assert.equal((await f.login('Bob')).status, 401);
  const stored = f.sql<{ password_hash: string; temporary_password_expires_at: number; removed_at: null }>('SELECT * FROM accounts WHERE id=?', [f.bob.user.id]);
  assert.notEqual(stored.password_hash, issued.temporaryPassword);
  assert.ok(verifyPassword(issued.temporaryPassword, stored.password_hash));
  assert.equal(stored.removed_at, null);
  const members = await f.json<{ members: { id: number }[] }>(await f.call('/rooms/1/members', f.alice.token));
  assert.ok(members.members.some(({ id }) => id === f.bob.user.id));
  assert.ok(!JSON.stringify(members).includes(issued.temporaryPassword));
  const challenge = await f.json<Challenge>(await f.login('Bob', issued.temporaryPassword));
  assert.equal(challenge.passwordChangeRequired, true); assert.equal(challenge.token, undefined);
  assert.ok(challenge.expiresAt <= Date.now() + 10 * 60_000);
  assert.equal((await f.call('/me', challenge.changeToken)).status, 401);
  assert.equal((await f.call('/messages', challenge.changeToken)).status, 401);
  assert.equal((await f.call('/calendar/history/scan', challenge.changeToken, {})).status, 401);
  const complete = (password: string, token = challenge.changeToken) => f.call('/auth/password/complete', '', { changeToken: token, password });
  assert.equal((await complete('short')).status, 400);
  assert.equal((await complete(issued.temporaryPassword)).status, 400);
  assert.equal((await complete(personalPassword, f.alice.token)).status, 401);
  assert.equal((await complete(personalPassword)).status, 204);
  assert.equal((await complete(personalPassword)).status, 401);
  assert.equal((await f.login('Bob', issued.temporaryPassword)).status, 401);
  const session = await f.json<Session>(await f.login('Bob', personalPassword));
  assert.equal(session.user.id, f.bob.user.id);
  assert.equal((await f.call('/me', session.token)).status, 200);
  assert.equal(f.ctx.db.getMessageById(message.id)?.user_id, f.bob.user.id);
  assert.deepEqual(await f.json(await f.call('/agenda/invitations', session.token)), { pending: 1 });
  assert.equal(f.sql<{ temporary_password_expires_at: null }>('SELECT temporary_password_expires_at FROM accounts WHERE id=?', [f.bob.user.id]).temporary_password_expires_at, null);
  const audit = f.sql<{ count: number }>('SELECT COUNT(*) AS count FROM password_reset_audit WHERE account_id=?', [f.bob.user.id]);
  assert.equal(audit.count, 2);
});

test('les permissions limitent les comptes et les salons réinitialisables', async (t) => {
  const f = await fixture(t);
  const route = '/rooms/1/members/' + f.bob.user.id + '/temporary-password';
  assert.equal((await f.call(route, '', {})).status, 401);
  assert.equal((await f.call(route, f.bob.token, {})).status, 403);
  assert.equal((await f.call('/rooms/1/members/' + f.alice.user.id + '/temporary-password', f.alice.token, {})).status, 403);
  assert.equal((await f.call('/rooms/1/members/' + f.carol.user.id + '/temporary-password', f.alice.token, {})).status, 403);
  assert.equal((await f.call('/rooms/1/members/' + f.root.user.id + '/temporary-password', f.alice.token, {})).status, 403);
  assert.equal((await f.call(route, f.alice.token, { password: 'choisi-par-client' })).status, 400);
  const other = await f.json<Session>(await f.call('/auth/register', '', {
    name: 'Autre', email: 'autre@example.test', password: originalPassword, roomName: 'Autre salon',
  }), 201);
  assert.equal((await f.call('/rooms/' + other.roomId + '/members/' + other.user.id + '/temporary-password', f.alice.token, {})).status, 403);
  assert.equal((await f.call('/rooms/1/members/' + other.user.id + '/temporary-password', f.root.token, {})).status, 404);
  const adminReset = await f.reset(f.carol.user.id, f.root);
  assert.equal(adminReset.member.id, f.carol.user.id);
  const integration = await f.json<{ token: string }>(await f.call('/rooms/1/api-tokens', f.alice.token, { name: 'Client' }), 201);
  assert.equal((await f.call(route, integration.token, {})).status, 401);
});

test('expiration, remplacement et persistance révoquent les anciennes autorisations', async (t) => {
  const f = await fixture(t);
  const first = await f.reset();
  const initialChallenge = await f.json<Challenge>(await f.login('Bob', first.temporaryPassword));
  await f.restart();
  assert.equal((await f.call('/me', f.bob.token)).status, 401);
  const second = await f.reset();
  assert.notEqual(second.temporaryPassword, first.temporaryPassword);
  assert.equal((await f.login('Bob', first.temporaryPassword)).status, 401);
  assert.equal((await f.call('/auth/password/complete', '', { changeToken: initialChallenge.changeToken, password: personalPassword })).status, 401);
  const challenge = await f.json<Challenge>(await f.login('Bob', second.temporaryPassword));
  const claims = jwt.decode(challenge.changeToken) as jwt.JwtPayload;
  const expired = jwt.sign({ ...claims, exp: Math.floor(Date.now() / 1000) - 1 }, jwtSecret, { algorithm: 'HS256' });
  assert.equal((await f.call('/auth/password/complete', '', { changeToken: expired, password: personalPassword })).status, 401);
  const account = f.sql<{ session_version: number }>('SELECT session_version FROM accounts WHERE id=?', [f.bob.user.id]);
  const forgedFullSession = signToken({ id: f.bob.user.id, name: 'Bob', version: account.session_version }, jwtSecret);
  assert.equal((await f.call('/me', forgedFullSession)).status, 401);
  f.sql('UPDATE accounts SET temporary_password_expires_at=? WHERE id=?', [Date.now() - 1, f.bob.user.id], true);
  assert.equal((await f.login('Bob', second.temporaryPassword)).status, 410);
  assert.equal((await f.call('/auth/password/complete', '', { changeToken: challenge.changeToken, password: personalPassword })).status, 401);
});

test('deux confirmations concurrentes ne peuvent consommer la même autorisation', async (t) => {
  const f = await fixture(t);
  const issued = await f.reset(), challenge = await f.json<Challenge>(await f.login('Bob', issued.temporaryPassword));
  const body = { changeToken: challenge.changeToken, password: personalPassword };
  const responses = await Promise.all([f.call('/auth/password/complete', '', body), f.call('/auth/password/complete', '', body)]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [204, 401]);
  assert.equal((await f.login('Bob', personalPassword)).status, 200);
  assert.equal(f.sql<{ count: number }>('SELECT COUNT(*) AS count FROM password_reset_audit WHERE account_id=? AND action=?', [f.bob.user.id, 'completed']).count, 1);
});

test('retirer puis réinviter un compte remet correctement son état de mot de passe à jour', async (t) => {
  const f = await fixture(t);
  await f.call('/rooms/1/members/' + f.bob.user.id, f.alice.token, { email: 'bob@example.test' }, 'PATCH');
  await f.reset();
  assert.equal((await f.call('/rooms/1/members/' + f.bob.user.id, f.alice.token, undefined, 'DELETE')).status, 204);
  const invitation = await f.json<{ token: string }>(await f.call('/rooms/1/invitations', f.alice.token, { email: 'bob@example.test' }), 201);
  const accepted = await f.json<Session>(await f.call('/auth/invitations/accept', '', {
    token: invitation.token, alias: 'Bob restauré', password: personalPassword,
  }), 201);
  assert.equal(accepted.user.id, f.bob.user.id);
  assert.equal((await f.call('/me', accepted.token)).status, 200);
});

test('un refus de stockage ne modifie pas le compte et les anciens JWT sans purpose restent compatibles', async (t) => {
  const f = await fixture(t);
  const legacyToken = jwt.sign({ sub: f.bob.user.id, name: 'Bob', version: 0 }, jwtSecret, { algorithm: 'HS256' });
  assert.equal((await f.call('/me', legacyToken)).status, 200);
  const resources = f.ctx.config.fileResources!;
  const reserve = resources.reserve;
  resources.reserve = () => { throw new DocumentError(507, 'Quota de test atteint.'); };
  try { assert.equal((await f.call('/rooms/1/members/' + f.bob.user.id + '/temporary-password', f.alice.token, {})).status, 507); }
  finally { resources.reserve = reserve; }
  assert.equal((await f.call('/me', f.bob.token)).status, 200);
  assert.equal((await f.login('Bob')).status, 200);
});
