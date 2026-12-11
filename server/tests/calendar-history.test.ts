import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DB } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { calendarTimes } from '../src/calendar/store.js';
import { scanCalendarHistory, type HistoryDraft } from '../src/calendar/history.js';
import type { CalendarInput } from '../src/calendar/schema.js';

type Page = { proposals: HistoryDraft[]; scanned: number; duplicates: number; through: number; nextBefore: number; hasMore: boolean };
type Result = { results: { draftId: string; status: string; item: { id: string; title: string; startsAt: number; sourceMessageId: number } }[] };

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-history-'));
  const seed = new DB(dir);
  for (const name of ['Alice', 'Bob']) seed.createUser(name, hashPassword('password123'));
  seed.close();
  const config = loadConfig({ JWT_SECRET: 'calendar-history-tests', ADMIN_NAMES: 'Alice', FILE_STORAGE_MIN_FREE_MB: '0' });
  let ctx = createServer(config, dir), base = '';
  async function listen() {
    await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + (ctx.server.address() as { port: number }).port;
  }
  await listen();
  t.after(async () => { await ctx.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = (route: string, token: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', headers: Record<string, string> = {}) =>
    fetch(base + '/api' + route, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
  async function json<T>(response: Response, status = 200): Promise<T> {
    assert.equal(response.status, status, await response.clone().text()); return response.json() as Promise<T>;
  }
  const alice = await json<{ token: string; user: { id: number } }>(await call('/auth/login', '', { name: 'Alice', password: 'password123' }));
  const bob = await json<{ token: string; user: { id: number } }>(await call('/auth/login', '', { name: 'Bob', password: 'password123' }));
  const scan = (input: { before?: number; through?: number; draftLimit?: number } = {}) =>
    call('/calendar/history/scan', bob.token, input).then((response) => json<Page>(response));
  const entry = (draft: HistoryDraft, changes: Partial<Omit<CalendarInput, 'description'>> = {}) =>
    ({ messageId: draft.messageId, draftId: draft.id, changes });
  return { get ctx() { return ctx; }, config, call, json, alice, bob, scan, entry,
    restart: async () => { await ctx.close(); ctx = createServer(config, dir); await listen(); } };
}

test('parcourt au-delà de 50 messages, toutes les sources, dates anciennes et relatives ancrées à l’envoi', async (t) => {
  const f = await fixture(t);
  const originalNow = Date.now;
  let human;
  try { Date.now = () => Date.parse('2025-11-30T12:00:00Z'); human = f.ctx.db.insertMessage(f.bob.user.id, 'Préparer le dossier demain à 09h30'); }
  finally { Date.now = originalNow; }
  const assistant = f.ctx.db.insertMessage(f.ctx.db.getBot().id, 'Atelier proposé le 12 janvier 2027 à 14h00');
  const notice = f.ctx.db.insertMessage(f.ctx.db.getBot().id, '🔔 Ancienne app\n\nValidation\n\nValider le 15 décembre 2026 à 08h00');
  for (let index = 0; index < 70; index++) f.ctx.db.insertMessage(f.bob.user.id, 'Message de discussion sans date ' + index);
  const first = await f.scan();
  assert.equal(first.scanned, 50); assert.equal(first.proposals.length, 0); assert.equal(first.hasMore, true);
  f.ctx.db.insertMessage(f.bob.user.id, 'Nouveau rendez-vous le 20 janvier 2027 à 10h00');
  const second = await f.scan({ before: first.nextBefore, through: first.through });
  assert.equal(second.hasMore, false); assert.equal(second.proposals.length, 3);
  assert.deepEqual(new Set(second.proposals.map(({ messageId }) => messageId)), new Set([human!.id, assistant.id, notice.id]));
  const historic = second.proposals.find(({ messageId }) => messageId === human!.id)!;
  assert.equal(historic.localStart, '2025-12-01T09:30');
  assert.equal(historic.senderName, 'Bob');
  assert.match(historic.warnings.join(' '), /2025-11-30/);
  assert.equal(f.ctx.db.calendar.list(0, Date.UTC(2040, 0, 1)).length, 0);
});

test('confirme le lot, conserve les corrections et les sources, puis déduplique après redémarrage', async (t) => {
  const f = await fixture(t);
  const content = 'Atelier budget le 17 décembre 2026 à 08h00';
  const message = f.ctx.db.insertMessage(f.bob.user.id, content);
  f.ctx.db.insertMessage(f.ctx.db.getBot().id, content);
  const page = await f.scan();
  assert.equal(page.proposals.length, 1); assert.equal(page.duplicates, 1);
  const draft = page.proposals[0];
  const input = { items: [f.entry(draft, { title: 'Budget confirmé', localStart: '2026-12-18T18:00' })] };
  const result = await f.json<Result>(await f.call('/calendar/history/import', f.bob.token, input));
  assert.equal(result.results[0].status, 'created');
  assert.equal(result.results[0].item.title, 'Budget confirmé');
  assert.equal(result.results[0].item.startsAt, Date.parse('2026-12-18T17:00:00Z'));
  assert.equal(result.results[0].item.sourceMessageId, draft.messageId);
  const replay = await f.json<Result>(await f.call('/calendar/history/import', f.alice.token, input));
  assert.equal(replay.results[0].status, 'existing');
  await f.restart();
  f.ctx.db.insertMessage(f.bob.user.id, content);
  assert.equal((await f.scan()).proposals.length, 0);
  assert.equal(f.ctx.db.calendar.list(0, Date.UTC(2040, 0, 1)).length, 1);
  assert.ok(message.id > 0);
});

test('refuse les tokens de service, les autres salons, les identifiants forgés et les lots excessifs', async (t) => {
  const f = await fixture(t);
  f.ctx.db.insertMessage(f.bob.user.id, 'Revue sécurité le 18 décembre 2026 à 15h00');
  const draft = (await f.scan()).proposals[0];
  const integration = await f.json<{ token: string }>(await f.call('/rooms/1/api-tokens', f.alice.token, { name: 'Test' }), 201);
  const other = await f.json<{ token: string }>(await f.call('/auth/register', '', {
    name: 'Autre', email: 'autre@example.test', password: 'password123', roomName: 'Autre salon',
  }), 201);
  assert.equal((await f.call('/calendar/history/scan', '', {})).status, 401);
  assert.equal((await f.call('/calendar/history/scan', integration.token, {})).status, 401);
  assert.equal((await f.call('/calendar/history/scan', other.token, {}, 'POST', { 'X-Chat-Room': '1' })).status, 403);
  const input = { items: [f.entry(draft)] };
  assert.equal((await f.call('/calendar/history/import', integration.token, input)).status, 401);
  assert.equal((await f.call('/calendar/history/import', other.token, input)).status, 409);
  assert.equal((await f.call('/calendar/history/import', f.bob.token, { items: [{ ...f.entry(draft), draftId: '0'.repeat(64) }] })).status, 409);
  assert.equal((await f.call('/calendar/history/import', f.bob.token, { items: [f.entry(draft, { sourceUrl: 'https://forged.example' } as never)] })).status, 400);
  assert.equal((await f.call('/calendar/history/import', f.bob.token, { items: Array(21).fill(f.entry(draft)) })).status, 400);
  assert.equal(f.ctx.db.calendar.list(0, Date.UTC(2040, 0, 1)).length, 0);
});

test('un lot est atomique si le plafond de calendrier est atteint', async (t) => {
  const f = await fixture(t);
  f.ctx.db.insertMessage(f.bob.user.id, 'Atelier finance le 17 décembre 2026 à 10h00');
  f.ctx.db.insertMessage(f.bob.user.id, 'Revue produit le 18 décembre 2026 à 11h00');
  const drafts = (await f.scan()).proposals;
  const fields: CalendarInput = { title: 'Élément de quota', description: '', kind: 'event', localStart: '2026-01-01T10:00',
    timeZone: 'Europe/Paris', allDay: false, durationMinutes: 30 };
  f.ctx.db.transaction(() => {
    for (let index = 0; index < 999; index++) f.ctx.db.calendar.create(f.bob.user.id, drafts[0].messageId, 'quota-' + index, undefined, fields, calendarTimes(fields));
  });
  assert.equal((await f.call('/calendar/history/import', f.bob.token, { items: drafts.map((draft) => f.entry(draft)) })).status, 409);
  assert.equal(f.ctx.db.calendar.list(0, Date.UTC(2040, 0, 1)).length, 999);
  assert.equal(f.ctx.db.calendar.historyMatch(drafts[0].groupKey), undefined);
});

test('les appels déjà planifiés sont exclus et les annulations restent signalées', async (t) => {
  const f = await fixture(t);
  await f.json(await f.call('/agenda', f.alice.token, { title: 'Atelier budget', agenda: '',
    startsAt: Date.parse('2026-12-17T07:00:00Z'), durationMinutes: 30, timeZone: 'Europe/Paris' }), 201);
  f.ctx.db.insertMessage(f.bob.user.id, 'Atelier budget le 17 décembre 2026 à 08h00');
  f.ctx.db.insertMessage(f.bob.user.id, 'Réunion annulée le 18 décembre 2026 à 09h00');
  const page = await f.scan();
  assert.equal(page.duplicates, 1); assert.equal(page.proposals.length, 1);
  assert.match(page.proposals[0].warnings.join(' '), /annulation/);
});

test('limite les pages et sérialise les analyses, avec libération après annulation', async (t) => {
  const f = await fixture(t);
  for (let index = 0; index < 60; index++) f.ctx.db.insertMessage(f.bob.user.id, 'Atelier ' + index + ' le 17 décembre 2026 à 08h00');
  const active = scanCalendarHistory(f.ctx.db, f.config, {}, () => false);
  await assert.rejects(scanCalendarHistory(f.ctx.db, f.config, {}, () => false), /déjà en cours/);
  const page = await active;
  assert.equal(page!.scanned, 50); assert.equal(page!.hasMore, true);
  assert.equal(await scanCalendarHistory(f.ctx.db, f.config, {}, () => true), undefined);
  assert.ok(await scanCalendarHistory(f.ctx.db, f.config, { draftLimit: 6 }, () => false));
});
