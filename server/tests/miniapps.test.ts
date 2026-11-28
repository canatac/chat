import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../src/app.js';
import { DB } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { normalizeDefinition, validateAnswers, MiniAppError } from '../src/miniapps/schema.js';
import { MiniAppStore } from '../src/miniapps/store.js';
import { renderPage } from '../src/miniapps/render.js';
import { wantsMiniApp } from '../src/miniapps/generate.js';

const site = { kind: 'site', title: 'Projet Atlas', description: 'Notre équipe', sections: [{ heading: 'Objectifs', body: 'Un projet à partager.' }] };
const form = { kind: 'form', title: 'Préparer le rendez-vous', questions: [{ label: 'Objectif', type: 'text', required: true }, { label: 'Participants', type: 'number', required: false }] };
const poll = { kind: 'availability', title: 'Notre prochain appel', timeZone: 'Europe/Paris', slots: [{ localStart: '2026-12-07T10:00', durationMinutes: 30 }, { localStart: '2026-12-08T14:00', durationMinutes: 45 }] };
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean | Promise<boolean>) { for (let n = 0; n < 150; n++) { if (await check()) return; await delay(15); } throw Error('État attendu non reçu'); }

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'miniapps-'));
  const seed = new DB(root);
  for (const name of ['Alice', 'Bob', 'Admin']) seed.createUser(name, hashPassword('password123'));
  seed.close();
  let output: unknown = site; let gate = Promise.resolve(); let release = () => {}; let blocked = false;
  const sent: { messages: { content: string }[] }[] = []; const analyzed: string[][] = [];
  const provider = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    sent.push(JSON.parse(Buffer.concat(chunks).toString()));
    await gate;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }));
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const ctx = createServer(loadConfig({ JWT_SECRET: 'miniapps-test-secret', ADMIN_NAMES: 'Admin', FILE_STORAGE_MIN_FREE_MB: '0', LLM_MODEL: 'test', LLM_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1` }), root, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts) => { analyzed.push(texts); return { texts: texts.map((text) => blocked ? [{ start: 0, end: Buffer.byteLength(text), type: 'EMAIL', score: 9500, text }] : []), model_errors: [] }; },
  }));
  await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { release(); await ctx.close(); provider.closeAllConnections(); await new Promise<void>((resolve) => provider.close(() => resolve())); fs.rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(ctx.server.address() as { port: number }).port}`;
  const call = (route: string, token = '', method = 'GET', body?: unknown, room?: number) => fetch(base + '/api' + route, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(room === undefined ? {} : { 'X-Chat-Room': String(room) }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = async (name: string) => { const res = await call('/auth/login', '', 'POST', { name, password: 'password123' }); assert.equal(res.status, 200); return res.json() as Promise<{ token: string; user: { id: number } }>; };
  const alice = await login('Alice'), bob = await login('Bob'), admin = await login('Admin');
  const create = async (definition: unknown, ttlHours = 168) => { const res = await call('/mini-apps', alice.token, 'POST', { definition, ttlHours }); assert.equal(res.status, 201, await res.clone().text()); return (await res.json()).app as { id: string; creatorId: number }; };
  return { ctx, base, call, alice, bob, admin, create, sent, analyzed,
    output: (value: unknown) => { output = value; }, block: () => { blocked = true; },
    hold: () => { gate = new Promise<void>((resolve) => { release = resolve; }); return () => { release(); }; } };
}

test('mini-apps : schémas bornés, contenu textuel échappé et absence de scripts', () => {
  const spec = normalizeDefinition({ ...site, title: '<script>window.pwn=1</script>', sections: [{ heading: 'Titre', body: '<img src=x onerror=alert(1)>', bullets: ['<iframe>'] }] });
  const html = renderPage(spec);
  assert.doesNotMatch(html, /<script|<img|<iframe/); assert.match(html, /&lt;script&gt;/); assert.match(html, /script-src 'none'/);
  assert.throws(() => normalizeDefinition({ ...site, javascript: 'while(true){}' }), MiniAppError);
  assert.throws(() => normalizeDefinition({ ...site, sections: [{ heading: 'Lien', link: { label: 'Go', href: 'javascript:alert(1)' } }] }), MiniAppError);
  assert.throws(() => normalizeDefinition({ ...poll, slots: [{ localStart: '2026-02-30T10:00', durationMinutes: 30 }, poll.slots[1]] }), MiniAppError);
  const normalized = normalizeDefinition(form);
  assert.throws(() => validateAnswers(normalized, { q1: '', q2: 1 }), MiniAppError);
  assert.throws(() => validateAnswers(normalized, { q1: 'test', q2: '3' }), MiniAppError);
  assert.throws(() => validateAnswers(normalized, { q1: 'test', fake: 'x' }), MiniAppError);
  const dates = normalizeDefinition({ kind: 'form', title: 'Dates', questions: [{ label: 'Date', type: 'date' }] });
  assert.throws(() => validateAnswers(dates, { q1: '2026-02-30' }), MiniAppError);
  assert.throws(() => validateAnswers(dates, { q1: '9999-99-99' }), MiniAppError);
  for (const p of ['Crée un site statique', 'Peux-tu générer une mini-app de disponibilités ?', 'Fais un questionnaire', 'Je veux créer une application de prise de rendez-vous']) assert.equal(wantsMiniApp(p), true, p);
  for (const p of ['Quel site est utilisé ?', 'Comment créer une app ?', 'Résume ce site']) assert.equal(wantsMiniApp(p), false, p);
});

test('mini-apps : expiration durable, purge des réponses et quotas partagés entre salons', () => {
  let now = Date.UTC(2026, 10, 28); const db = new DatabaseSync(':memory:'); const store = new MiniAppStore(db, () => now);
  try {
    const app = store.create(1, 7, normalizeDefinition(form), 1);
    store.submit(1, app.id, 8, 'Participant', { q1: 'PRIVATE_RESPONSE', q2: 3 });
    assert.equal(store.detail(1, app.id, 8, false).ownAnswers?.q1, 'PRIVATE_RESPONSE');
    assert.throws(() => store.get(2, app.id), (e: unknown) => e instanceof MiniAppError && e.statusCode === 404);
    now += 3_600_001; store.expire();
    assert.equal(store.get(1, app.id).definition, '{}'); assert.equal(store.summary(store.get(1, app.id)).responseCount, 0);
    assert.throws(() => store.detail(1, app.id, 7, true), (e: unknown) => e instanceof MiniAppError && e.statusCode === 410);
    for (let room = 1; room <= 4; room++) for (let n = 0; n < 8; n++) store.create(room, 7, normalizeDefinition(site), 1);
    assert.throws(() => store.create(5, 7, normalizeDefinition(site), 1), (e: unknown) => e instanceof MiniAppError && e.statusCode === 409);
    for (let i = 0; i < 6; i++) store.attempt(7);
    assert.throws(() => store.attempt(7), (e: unknown) => e instanceof MiniAppError && e.statusCode === 429);
    now += 3_600_001; store.expire(); store.attempt(7); assert.ok(store.create(5, 7, normalizeDefinition(site), 1));
  } finally { db.close(); }
});

test('mini-apps API : session, cloisonnement des salons, réponses privées, export et suppression', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.call('/mini-apps')).status, 401);
  const app = await f.create(form); const path = '/mini-apps/' + app.id;
  const registered = await (await f.call('/auth/register', '', 'POST', { name: 'Charlie', email: 'charlie@example.test', password: 'password123', roomName: 'Privé' })).json();
  assert.equal((await f.call(path, registered.token)).status, 404);
  assert.equal((await f.call(path, registered.token, 'GET', undefined, 1)).status, 403);
  const submit = (token: string, answers: unknown) => f.call(path + '/response', token, 'PUT', { answers });
  assert.equal((await submit(f.alice.token, { q1: 'PRIVATE_ALICE', q2: 3 })).status, 200);
  let detail = await (await f.call(path, f.bob.token)).json();
  assert.equal(detail.app.responseCount, 1); assert.deepEqual(detail.results.responses, []); assert.equal(detail.ownAnswers, null);
  assert.equal((await submit(f.bob.token, { q1: '=1+1', q2: 2 })).status, 200);
  assert.equal((await submit(f.bob.token, { q1: '=2+2', q2: 4 })).status, 200);
  detail = await (await f.call(path, f.alice.token)).json(); assert.equal(detail.app.responseCount, 2); assert.equal(detail.results.responses.length, 2);
  assert.equal((await f.call(path + '/export', f.bob.token)).status, 403);
  const csv = await (await f.call(path + '/export', f.alice.token)).text(); assert.match(csv, /'=2\+2/); assert.match(csv, /PRIVATE_ALICE/);
  assert.equal((await f.call(path + '/close', f.bob.token, 'POST', {})).status, 403);
  assert.equal((await f.call(path + '/close', f.alice.token, 'POST', {})).status, 200);
  assert.equal((await submit(f.bob.token, { q1: 'trop tard', q2: 1 })).status, 409);
  assert.equal((await f.call(path, f.admin.token, 'DELETE')).status, 204);
  assert.equal((await f.call(path, f.alice.token)).status, 410);
  assert.equal(f.ctx.db.miniApps.get(1, app.id).definition, '{}');
  const history = await (await f.call('/messages', f.alice.token)).json();
  const card = history.messages.flatMap((m: { apps: { id: string; state: string }[] }) => m.apps).find((a: { id: string }) => a.id === app.id);
  assert.equal(card.state, 'deleted');
});

test('disponibilités : votes modifiables, accord calculé, créneau choisi et brouillon agenda sans création implicite', async (t) => {
  const f = await fixture(t); const app = await f.create(poll); const path = '/mini-apps/' + app.id;
  for (const token of [f.alice.token, f.bob.token]) assert.equal((await f.call(path + '/response', token, 'PUT', { answers: { s1: 'yes', s2: 'maybe' } })).status, 200);
  const detail = await (await f.call(path, f.bob.token)).json();
  assert.equal(detail.results.slots[0].id, 's1'); assert.equal(detail.results.slots[0].yes, 2); assert.equal(detail.app.responseCount, 2);
  assert.equal((await f.call(path + '/agenda-draft', f.alice.token)).status, 409);
  assert.equal((await f.call(path + '/close', f.alice.token, 'POST', { slotId: 'no-such-slot' })).status, 400);
  assert.equal((await f.call(path + '/close', f.alice.token, 'POST', { slotId: 's1' })).status, 200);
  const draft = await (await f.call(path + '/agenda-draft', f.alice.token)).json();
  assert.equal(draft.startsAt, Date.UTC(2026, 11, 7, 9)); assert.equal(draft.durationMinutes, 30);
  assert.deepEqual(draft.participantIds.sort(), [f.alice.user.id, f.bob.user.id].sort());
  const meetings = await (await f.call('/agenda', f.alice.token)).json(); assert.equal(meetings.meetings.length, 0);
});

test('site : HTML servi sans script, session requise, contenu supprimé inaccessible', async (t) => {
  const f = await fixture(t); const app = await f.create(site); const path = '/mini-apps/' + app.id;
  const page = await f.call(path + '/page', f.bob.token);
  assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy')!, /script-src 'none'/);
  assert.match(page.headers.get('content-security-policy')!, /sandbox/); assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(await page.text(), /<!doctype html>/); assert.equal((await f.call(path + '/page')).status, 401);
  assert.equal((await f.call(path, f.alice.token, 'DELETE')).status, 204);
  assert.equal((await f.call(path + '/page', f.bob.token)).status, 410);
});

test('génération : @assistant crée une vraie app, avec documents, carte persistante et contrôle LinGuard', async (t) => {
  const f = await fixture(t);
  const body = new FormData(); body.append('file', new Blob(['SOURCE_PROJET_ATLAS : notre projet aide les équipes.']), 'brief.txt'); body.append('message', '@assistant Crée un site web statique pour présenter ce projet à partir du document pendant 24 heures.');
  const uploaded = await fetch(f.base + '/api/files', { method: 'POST', headers: { Authorization: 'Bearer ' + f.alice.token }, body }); assert.equal(uploaded.status, 201);
  await until(() => f.ctx.db.miniApps.list(1).length === 1);
  assert.equal(f.sent.length, 1); assert.match(JSON.stringify(f.sent[0]), /SOURCE_PROJET_ATLAS/);
  const app = f.ctx.db.miniApps.list(1)[0]; assert.equal(app.expiresAt - app.createdAt, 24 * 3_600_000);
  assert.ok(f.analyzed.some((texts) => texts.some((text) => text.includes('SOURCE_PROJET_ATLAS'))));
  const history = await (await f.call('/messages', f.alice.token)).json();
  assert.ok(history.messages.some((m: { user: { isBot: boolean }; apps: unknown[] }) => m.user.isBot && m.apps.length === 1));
  assert.equal(f.ctx.db.usageByCommand().find((r) => r.command === 'miniapp-generate')?.calls, 1);
});

test('génération : clarification et sortie arbitraire ne publient aucune app', async (t) => {
  const f = await fixture(t);
  f.output({ kind: 'clarify', question: 'Quels créneaux souhaitez-vous proposer ?' });
  let response = await f.call('/mini-apps/generate', f.alice.token, 'POST', { prompt: 'Crée un sondage', ttlHours: 24 });
  assert.equal(response.status, 200); assert.match((await response.json()).question, /créneaux/);
  f.output({ kind: 'site', title: 'Code', html: '<script>PRIVATE_PROVIDER_RESPONSE</script>' });
  response = await f.call('/mini-apps/generate', f.alice.token, 'POST', { prompt: 'Crée un site', ttlHours: 24 });
  assert.equal(response.status, 502); assert.doesNotMatch(await response.text(), /PRIVATE_PROVIDER_RESPONSE/);
  assert.equal(f.ctx.db.miniApps.list(1).length, 0);
});

test('génération : LinGuard bloque avant le fournisseur et le verrou est global', async (t) => {
  const f = await fixture(t); const release = f.hold();
  const first = f.call('/mini-apps/generate', f.alice.token, 'POST', { prompt: 'Crée un site statique', ttlHours: 24 });
  await until(() => f.sent.length === 1);
  assert.equal((await f.call('/mini-apps/generate', f.bob.token, 'POST', { prompt: 'Crée un autre site', ttlHours: 24 })).status, 429);
  release(); assert.equal((await first).status, 201);
  f.block();
  assert.equal((await f.call('/mini-apps/generate', f.bob.token, 'POST', { prompt: 'Crée une page avec des informations privées', ttlHours: 24 })).status, 403);
  assert.equal(f.sent.length, 1); assert.equal(f.ctx.db.miniApps.list(1).length, 1);
});
