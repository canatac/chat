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
import type { CalendarInput } from '../src/calendar/schema.js';

type Item = CalendarInput & { id: string; startsAt: number; sourceUrl: string; canEdit: boolean };
type Draft = CalendarInput & { id: string; existing: Item | null };
const notice = { title: 'Post LinkedIn à valider', message: "[S2-5] Les données de santé — jeu. 17 déc. 2026, 08:00 (dans 6 j), en attente de validation 1/2 votes\nhttps://linkedin.example/#/post/4", recipients: 'all' };

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-calendar-'));
  const seed = new DB(dir);
  for (const name of ['Alice', 'Bob', 'Chloé']) seed.createUser(name, hashPassword('password123'));
  seed.close();
  const config = loadConfig({ JWT_SECRET: 'notification-calendar-tests', ADMIN_NAMES: 'Alice', FILE_STORAGE_MIN_FREE_MB: '0' });
  let ctx = createServer(config, dir), base = '';
  async function listen() {
    await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + (ctx.server.address() as { port: number }).port;
  }
  await listen();
  t.after(async () => { await ctx.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = (route: string, token = '', body?: unknown, method = body === undefined ? 'GET' : 'POST', headers: Record<string, string> = {}) =>
    fetch(base + '/api' + route, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
  async function json<T>(response: Response, status = 200): Promise<T> {
    assert.equal(response.status, status, await response.clone().text());
    return response.json() as Promise<T>;
  }
  const login = async (name: string) => json<{ token: string; user: { id: number } }>(await call('/auth/login', '', { name, password: 'password123' }));
  const alice = await login('Alice'), bob = await login('Bob'), chloe = await login('Chloé');
  const integration = await json<{ token: string }>(await call('/rooms/1/api-tokens', alice.token, { name: 'LinkedInPosts' }), 201);
  const notify = async (data: unknown = notice, headers?: Record<string, string>) =>
    json<{ messageId: number }>(await call('/v1/rooms/1/notifications', integration.token, data, 'POST', headers), 201);
  const drafts = async (id: number, token = alice.token) =>
    (await json<{ drafts: Draft[] }>(await call('/messages/' + id + '/calendar-drafts', token))).drafts;
  const list = async () => (await json<{ items: Item[] }>(await call('/calendar/items?from=1796083200000&until=1798761600000', alice.token))).items;
  const input = (draft: Draft) => {
    const { title, description, kind, localStart, allDay, timeZone, durationMinutes, id } = draft;
    return { title, description, kind, localStart, allDay, timeZone, durationMinutes, draftId: id };
  };
  return { get ctx() { return ctx; }, alice, bob, chloe, integration, call, json, notify, drafts, list, input,
    restart: async () => { await ctx.close(); ctx = createServer(config, dir); await listen(); } };
}

test('proposition sans ajout automatique, confirmation, édition, répétitions et persistance', async (t) => {
  const f = await fixture(t);
  const sent = await f.notify();
  assert.deepEqual(await f.list(), []);
  const messages = await f.json<{ messages: { id: number; calendarSuggested?: boolean }[] }>(await f.call('/messages', f.alice.token));
  assert.equal(messages.messages.find(({ id }) => id === sent.messageId)?.calendarSuggested, true);
  const draft = (await f.drafts(sent.messageId))[0];
  assert.equal(draft.localStart, '2026-12-17T08:00'); assert.equal(draft.existing, null);
  const route = '/messages/' + sent.messageId + '/calendar-items';
  const { item } = await f.json<{ item: Item }>(await f.call(route, f.bob.token, { ...f.input(draft), title: 'Valider le post santé', localStart: '2026-12-16T18:00' }), 201);
  assert.equal(item.startsAt, Date.parse('2026-12-16T17:00:00Z'));
  const { draftId: _key, ...edited } = f.input(draft);
  assert.equal((await f.call('/calendar/items/' + item.id, f.chloe.token, edited, 'PATCH')).status, 403);
  assert.equal((await f.call('/calendar/items/' + item.id, f.chloe.token, undefined, 'DELETE')).status, 403);
  assert.equal((await f.call('/calendar/items/' + item.id, f.bob.token, { ...edited, title: 'Titre modifié', localStart: '2026-12-16T18:00' }, 'PATCH')).status, 200);
  const duplicate = await f.notify({ ...notice, title: '1 post LinkedIn à valider sous 7 jours', message: notice.message.replace('6 j', '5 j') });
  await f.restart();
  const repeated = (await f.drafts(duplicate.messageId, f.bob.token))[0];
  assert.equal(repeated.existing?.id, item.id);
  assert.equal(repeated.existing?.title, 'Titre modifié');
  const result = await f.json<{ item: Item; created: boolean }>(await f.call('/messages/' + duplicate.messageId + '/calendar-items', f.chloe.token, f.input(repeated)));
  assert.equal(result.created, false); assert.equal(result.item.id, item.id);
  assert.equal((await f.list()).length, 1);
  // Calendar entries never become scheduled calls or assistant messages.
  assert.deepEqual(await f.json(await f.call('/agenda', f.alice.token)), { meetings: [] });
  assert.equal(f.ctx.db.listMessages(50).length, 2);
  const withoutFragment = await f.notify({ ...notice, message: notice.message.replace('/post/4', '/post/5') });
  assert.equal((await f.drafts(withoutFragment.messageId))[0].existing, null);
  assert.equal((await f.call('/calendar/items/' + item.id, f.alice.token, undefined, 'DELETE')).status, 204);
  assert.equal((await f.drafts(sent.messageId))[0].existing, null);
});

test('accès par session et salon, proposition forgée, message humain et dates invalides refusés', async (t) => {
  const f = await fixture(t);
  const sent = await f.notify(), draft = (await f.drafts(sent.messageId))[0];
  const route = '/messages/' + sent.messageId;
  assert.equal((await f.call(route + '/calendar-drafts')).status, 401);
  assert.equal((await f.call(route + '/calendar-drafts', f.integration.token)).status, 401);
  assert.equal((await f.call(route + '/calendar-items', f.integration.token, f.input(draft))).status, 401);
  const other = await f.json<{ token: string }>(await f.call('/auth/register', '', {
    name: 'Autre', email: 'autre@example.test', password: 'password123', roomName: 'Autre salon',
  }), 201);
  assert.equal((await f.call(route + '/calendar-drafts', other.token, undefined, 'GET', { 'X-Chat-Room': '1' })).status, 403);
  assert.equal((await f.call(route + '/calendar-drafts', other.token)).status, 404);
  const human = f.ctx.db.insertMessage(f.bob.user.id, '🔔 17 décembre 2026 à 08h00');
  assert.equal((await f.call('/messages/' + human.id + '/calendar-drafts', f.bob.token)).status, 404);
  assert.equal((await f.call(route + '/calendar-items', f.alice.token, { ...f.input(draft), draftId: '0'.repeat(64) })).status, 409);
  for (const change of [{ localStart: '2026-02-30T08:00' }, { localStart: '2026-03-29T02:30' }, { timeZone: 'Faux/Fuseau' },
    { sourceUrl: 'https://forged.example' }, { allDay: true, localStart: '2026-12-17T08:00' }, { durationMinutes: 0 }]) {
    assert.equal((await f.call(route + '/calendar-items', f.alice.token, { ...f.input(draft), ...change })).status, 400);
  }
  assert.equal((await f.call('/calendar/items?from=0&until=9999999999999', f.alice.token)).status, 400);
  assert.deepEqual(await f.list(), []);
});

test('anciennes notifications compatibles, journée entière et créations simultanées idempotentes', async (t) => {
  const f = await fixture(t);
  const old = f.ctx.db.insertMessage(f.ctx.db.getBot().id, '🔔 Ancienne app\n\nLivraison\n\nLivraison le 18 décembre 2026\nhttps://example.test/livraison');
  const draft = (await f.drafts(old.id))[0];
  assert.equal(draft.allDay, true);
  const route = '/messages/' + old.id + '/calendar-items';
  const responses = await Promise.all([f.call(route, f.bob.token, f.input(draft)), f.call(route, f.chloe.token, f.input(draft))]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 201]);
  const results = await Promise.all(responses.map((response) => response.json()));
  assert.equal(results[0].item.id, results[1].item.id);
  assert.equal((await f.list()).length, 1);
  assert.equal(results[0].item.endsAt - results[0].item.startsAt, 86_400_000);
});

test('métadonnées de l’API : priorité, idempotency hash, validation et plafond de l’agenda', async (t) => {
  const f = await fixture(t);
  const data = { ...notice, calendarEvents: [{ title: 'Valider la publication', start: '2026-12-18T08:00:00+01:00',
    timeZone: 'Europe/Paris', externalId: 'linkedin-post-4', kind: 'deadline', url: 'https://linkedin.example/#/post/4' }] };
  const sent = await f.notify(data, { 'Idempotency-Key': 'metadata-test' });
  const draft = (await f.drafts(sent.messageId))[0];
  assert.equal(draft.localStart, '2026-12-18T08:00');
  const added = await f.json<{ item: Item }>(await f.call('/messages/' + sent.messageId + '/calendar-items', f.alice.token, f.input(draft)), 201);
  assert.equal(added.item.startsAt, Date.parse('2026-12-18T07:00:00Z'));
  const rescheduled = await f.notify({ ...data, title: 'Rappel sans date dans le texte', message: 'Le planning a été modifié.',
    calendarEvents: [{ ...data.calendarEvents[0], start: '2026-12-19' }] });
  assert.equal((await f.drafts(rescheduled.messageId))[0].existing?.id, added.item.id);
  const messages = await f.json<{ messages: { id: number; calendarSuggested?: boolean }[] }>(await f.call('/messages', f.alice.token));
  assert.equal(messages.messages.find(({ id }) => id === rescheduled.messageId)?.calendarSuggested, true);
  assert.equal((await f.call('/calendar/items/' + added.item.id, f.alice.token, undefined, 'DELETE')).status, 204);
  assert.equal((await f.call('/v1/rooms/1/notifications', f.integration.token,
    { ...data, calendarEvents: [{ ...data.calendarEvents[0], start: '2026-12-19' }] }, 'POST', { 'Idempotency-Key': 'metadata-test' })).status, 409);
  for (const calendarEvents of [[{ ...data.calendarEvents[0], start: '2026-12-18T08:00' }], Array(7).fill(data.calendarEvents[0]),
    [{ ...data.calendarEvents[0], url: 'javascript:alert(1)' }]]) {
    assert.equal((await f.call('/v1/rooms/1/notifications', f.integration.token, { ...data, calendarEvents })).status, 400);
  }
  const { draftId: _id, ...input } = f.input(draft);
  f.ctx.db.transaction(() => {
    for (let index = 0; index < 1000; index++) f.ctx.db.calendar.create(f.bob.user.id, sent.messageId, 'quota-' + index, undefined, input, calendarTimes(input));
  });
  assert.equal((await f.call('/messages/' + sent.messageId + '/calendar-items', f.bob.token, f.input(draft))).status, 409);
  assert.equal((await f.list()).length, 1000);
});
