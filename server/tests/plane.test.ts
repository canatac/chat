import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer as provider } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { DB } from '../src/db.js';
import { reportActions } from '../src/plane/sources.js';
import { PlaneClient } from '../src/plane/client.js';
import { planeFixture } from './helpers/plane.js';
import { editNotes, readNotes } from '../src/recordings/live.js';

async function fixture(settings: Record<string, string> = {}) {
  const plane = await planeFixture();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plane-'));
  const db = new DB(root);
  const password = 'plane-tests-password';
  const hash = hashPassword(password);
  const anne = db.createUser('Anne', hash), paul = db.createUser('Paul', hash), other = db.createUser('Camille', hash);
  const meeting = db.agenda.create(anne.id, { title: 'Projet', agenda: '', startsAt: Date.now(),
    durationMinutes: 45, timeZone: 'Europe/Paris', participantIds: [paul.id] });
  db.agenda.removeAttendee(meeting.id, other.id);
  const call = db.startCall(anne.id, 'Projet', meeting.id);
  db.endCall(call.id);
  const txt = db.insertFile(anne.id, null, 'transcription.txt', 'text/plain', 130, 'src.txt', call.id, null, 'transcript');
  const doc = db.insertFile(anne.id, null, 'CR.md', 'text/markdown', 150, 'cr.md', call.id, null, 'report', txt.id);
  for (const [file, text] of [[txt, 'Verbatim confidentiel'], [doc, '## Actions à suivre\n- Tester la reprise\n- Mettre à jour le guide\n## Décisions\n- Confidentialité']] as const) {
    db.saveDocumentText(file.id, text);
    db.setDocumentStatus(file.id, 'ready');
  }
  db.close();
  const start = () => createServer(loadConfig({ ...plane.env, ...settings }), root, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async texts => {
      if (texts.join(' ').includes('secret')) throw Error('Détection');
      return { texts: texts.map(() => []), model_errors: [] };
    },
  }));
  let ctx = start();
  async function listen() {
    await new Promise<void>(r => ctx.server.listen(0, '127.0.0.1', r));
    return 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
  }
  let base = await listen();
  async function login(name: string) {
    const response = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, password }) });
    return (await response.json()).token;
  }
  const token = await login('Anne');
  async function api(route: string, value?: unknown, expected = 200, auth = token) {
    const res = await fetch(base + '/api/plane/' + route, {
      method: value ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
      body: value ? JSON.stringify(value) : undefined,
    });
    const data = await res.json();
    assert.equal(res.status, expected, JSON.stringify(data).slice(0, 360));
    return data;
  }
  const route = 'calls/' + call.id;
  const read = () => api(route);
  async function finish() {
    for (let i = 0; i < 80; i++) {
      const r = await read();
      if (!r.busy) return r;
      await new Promise(r => setTimeout(r, 25));
    }
    throw Error('Publication bloquée');
  }
  const setup = await api('setup');
  assert.equal(setup.members.length, 1);
  assert.ok(!JSON.stringify(setup).includes(plane.env.PLANE_API_KEY));
  await api('setup', { version: 0, links: { [paul.id]: plane.owner } });
  const review = await read();
  assert.equal(review.actions.length, 2);
  const row = { id: review.actions[0].id, title: review.actions[0].title, owner: paul.id, destination: 'todo', due: '2098-01-05' };
  const body = { revision: review.revision, mappingVersion: 1, rows: [row], cycle: plane.cycle, consent: true, publish: true, batchId: randomUUID() };
  return { plane, api, read, finish, body, row, route, login, review, paul, get db() { return ctx.db; },
    async restart() { await ctx.close(); ctx = start(); base = await listen(); },
    async close() { await ctx.close(); plane.close(); fs.rmSync(root, { force: true, recursive: true }); } };
}

test('Plane · aucune destination arbitraire, 13 actions du CR et aucun titre hors section', () => {
  assert.throws(() => new PlaneClient(loadConfig({ PLANE_URL: 'http://remote.invalid' })));
  const list = Array.from({ length: 13 }, (_, i) => '| Action numéro ' + i + ' | Paul |').join('\n');
  const found = reportActions('# Objet\n- Introduction\n## Actions à suivre\n| Action | Responsable |\n|--|--|\n' + list + '\n## Divers\n- Ignorer');
  assert.equal(found.length, 13);
  assert.equal(found[12].title, 'Action numéro 12');
});

test('Plane · droits de réunion, confirmation, correspondance et lot idempotent', async t => {
  const f = await fixture(); t.after(f.close);
  const outsider = await f.login('Camille'), paul = await f.login('Paul');
  await f.api(f.route, undefined, 403, outsider);
  assert.equal((await f.api(f.route, undefined, 200, paul)).edit, false);
  await f.api('setup', undefined, 403, paul);
  await f.api(f.route, f.body, 403, paul);
  await f.api(f.route, { ...f.body, consent: false }, 422);
  await f.api(f.route, { ...f.body, mappingVersion: 0 }, 409);
  await f.api(f.route, { ...f.body, rows: [{ ...f.row, owner: 12345 }] }, 409);
  await f.api(f.route, { ...f.body, rows: [{ ...f.row, due: '2098-01-10' }] }, 422);
  assert.equal(f.plane.writes.length, 0);
  const payload = { ...f.body, rows: [f.row, { id: f.review.actions[1].id, title: 'Guide', owner: null, destination: 'backlog', due: null },
    { title: 'Ancien ticket', owner: null, destination: 'link', link: 'CHAT-77', due: null }] };
  await f.api(f.route, payload);
  await f.api(f.route, payload);
  const result = await f.finish();
  assert.deepEqual(result.actions.map((a: any) => a.code), ['CHAT-101', 'CHAT-102', 'CHAT-77']);
  assert.ok(result.actions.every((a: any) => a.status === 'done'));
  assert.equal(f.plane.items.size, 2);
  const [ticket, guide] = [...f.plane.items.values()];
  assert.equal(ticket.state, f.plane.todo);
  assert.deepEqual(ticket.assignees, [f.plane.owner]);
  assert.equal(f.plane.associated.get(ticket.id), f.plane.cycle);
  assert.equal(guide.state, f.plane.backlog);
  assert.deepEqual(guide.assignees, []);
  assert.ok(!JSON.stringify(f.plane.writes).includes('Verbatim'));
  assert.equal((await f.api(f.route, undefined, 200, paul)).actions[0].url, undefined);
  const alerts = await f.api('notices', undefined, 200, paul);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].done, 3);
  assert.equal(alerts[0].seen, 0);
  assert.deepEqual(await f.api('notices', undefined, 200, outsider), []);
  assert.equal((await f.api('notices', alerts, 200, paul))[0].seen, 1);
  assert.equal((await f.api('notices'))[0].seen, 0);
  await f.api(f.route, { ...payload, batchId: randomUUID() }, 409);
});

test('Plane · réponse de création perdue, redémarrage, recherche externe et aucune deuxième création', async t => {
  const f = await fixture(); t.after(f.close);
  f.plane.controls.loseCreate = true;
  await f.api(f.route, f.body);
  const pending = await f.finish();
  assert.equal(pending.actions[0].status, 'error');
  assert.equal(f.plane.items.size, 1);
  await f.restart();
  await f.api(f.route + '/retry', { id: f.row.id, revision: pending.revision });
  const result = await f.finish();
  assert.equal(result.actions[0].status, 'done', result.actions[0].error);
  assert.equal(f.plane.items.size, 1);
  assert.equal(f.plane.writes.filter(w => w.path === 'work-items/').length, 1);
});

test('Plane · refus du cycle puis modification humaine, ne jamais écraser le ticket', async t => {
  const f = await fixture(); t.after(f.close);
  f.plane.controls.failCycle = true;
  await f.api(f.route, f.body);
  const r = await f.finish();
  assert.equal(r.actions[0].code, 'CHAT-101');
  assert.equal(r.actions[0].status, 'error');
  f.plane.controls.failCycle = false;
  const ticket = [...f.plane.items.values()][0];
  ticket.name = 'Modifié par un humain';
  await f.api(f.route + '/retry', { id: f.row.id, revision: r.revision });
  assert.match((await f.finish()).actions[0].error, /diffère/);
  assert.equal(f.plane.writes.length, 2);
});

test('Plane · responsable par défaut, contrôle local, révocation et limitation HTTP', async t => {
  const f = await fixture(); t.after(f.close);
  f.plane.controls.defaultOwner = true;
  await f.api(f.route, { ...f.body, rows: [{ ...f.row, destination: 'backlog', owner: null }] }, 422);
  await f.api(f.route, { ...f.body, rows: [{ ...f.row, title: 'secret' }] });
  const blocked = await f.finish();
  assert.match(blocked.actions[0].error, /MaelGard/);
  assert.equal(f.plane.writes.length, 0);
  f.plane.controls.revoked = true;
  await f.api('setup', undefined, 401);
  f.plane.controls.revoked = false;
  f.plane.controls.paused = true;
  await f.api(f.route, { ...f.body, revision: blocked.revision, batchId: randomUUID() });
  const paused = await f.finish();
  assert.ok(paused.actions[0].retryAfter > Date.now());
  await f.api(f.route + '/retry', { id: f.row.id, revision: paused.revision }, 429);
  await f.api(f.route, { ...f.body, revision: paused.revision, batchId: randomUUID() }, 429);
  assert.equal(f.plane.writes.length, 1);
});

test('Plane · nouveau cycle, reprise du backlog sans recréer et refus de déplacer un ticket', async t => {
  const f = await fixture(); t.after(f.close);
  const path = f.route + '/cycles';
  const cycle = { name: 'Livraison', start: '2098-01-11', end: '2098-01-15' };
  await f.api(path, { ...cycle, start: '2098-01-08' }, 409);
  const created = await f.api(path, cycle);
  await f.api(path, cycle, 409);
  assert.equal(f.plane.writes[0].body.timezone, 'Europe/Paris');
  const rows = f.review.actions.map((a: any) => ({ id: a.id, title: a.title, owner: null, due: null, destination: 'backlog' }));
  await f.api(f.route, { ...f.body, rows });
  const initial = await f.finish();
  const plan = { revision: initial.revision, mappingVersion: 1, id: rows[0].id, cycle: created.id, owner: f.paul.id, consent: true };
  await f.api(f.route + '/plan', { ...plan, owner: 999 }, 422);
  await f.api(f.route + '/plan', plan);
  const final = await f.finish();
  assert.equal(final.actions[0].status, 'done', final.actions[0].error);
  assert.equal(final.actions[0].code, initial.actions[0].code);
  const [first, second] = [...f.plane.items.values()];
  assert.equal(first.state, f.plane.todo);
  assert.equal(f.plane.associated.get(first.id), created.id);
  assert.deepEqual(first.assignees, [f.plane.owner]);
  f.plane.associated.set(second.id, f.plane.cycle);
  await f.api(f.route + '/plan', { ...plan, id: rows[1].id, revision: final.revision });
  assert.match((await f.finish()).actions[1].error, /autre cycle/);
  assert.deepEqual(second.assignees, []);
  assert.equal(f.plane.associated.get(second.id), f.plane.cycle);
  assert.equal(f.plane.items.size, 2);
});

test('Plane · en lecture seule, conserver les brouillons et suspendre les écritures distantes', async t => {
  const f = await fixture({ PLANE_READ_ONLY: '1' }); t.after(f.close);
  assert.equal(f.review.suspended, true);
  await f.api(f.route, f.body, 409);
  await f.api(f.route + '/cycles', { name: 'Livraison', start: '2098-01-11', end: '2098-01-15' }, 409);
  await f.api(f.route, { ...f.body, publish: false });
  assert.equal((await f.read()).actions[0].owner, f.paul.id);
  assert.equal(f.plane.writes.length, 0);
});

test('Plane · engagement authentifié dans le direct, aucun rapprochement par nom', async t => {
  const f = await fixture(); t.after(f.close);
  const cid = f.review.callId;
  const m = f.db.insertMessage(f.paul.id, '@assistant Je prends le suivi');
  const segments = f.db.recordingSegments;
  segments.enable(cid, f.paul.id, true);
  segments.linkMessage(cid, m.id, 'answer');
  const draft = { ...readNotes(), revision: 1, actions: [
    { source: 'm' + m.id, action: 'Suivre la livraison', confirme: false, responsable: null, echeance: null },
    { source: 'm' + m.id, action: 'Inviter les clients', confirme: false, responsable: 'Paul', echeance: null },
  ] };
  const notes = editNotes(draft, { section: 'actions', revision: 1, index: 0, text: draft.actions[0].action, claim: true }, 'Paul', f.paul.id);
  segments.saveEdit(cid, JSON.stringify(notes));
  assert.ok(!segments.context(cid).includes('claimedBy'));
  const r = await f.read();
  assert.deepEqual(r.actions.slice(-2).map((a: any) => a.owner), [f.paul.id, null]);
  assert.equal(r.actions[2].destination, 'hold');
  assert.equal(f.plane.writes.length, 0);
});

test('Plane · analyse facultative de la fin de la transcription, source vérifiée puis supprimée', async t => {
  let requests = 0;
  const model = provider(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    requests++;
    const actions = [{ titre: 'Action inventée', extrait: 'Citation introuvable' }];
    if (text.includes('Déployer le pipeline demain')) actions.push({ titre: 'Déployer le pipeline', extrait: 'Déployer le pipeline demain' });
    const content = JSON.stringify({ actions });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>(ok => model.listen(0, '127.0.0.1', ok));
  t.after(() => { model.closeAllConnections(); model.close(); });
  const f = await fixture({ LLM_MODEL: 'mock', LLM_BASE_URL: 'http://127.0.0.1:' + (model.address() as AddressInfo).port });
  t.after(f.close);
  const txt = f.db.callFiles(f.review.callId).find(file => file.meeting_artifact === 'transcript')!;
  f.db.saveDocumentText(txt.id, 'Échange sur les ventes. '.repeat(1120) + 'Déployer le pipeline demain');
  const scanned = await f.api(f.route + '/scan', { revision: f.review.revision });
  assert.equal(requests, 2);
  assert.equal(scanned.actions.length, 3);
  assert.equal(scanned.actions[2].source.text, 'Déployer le pipeline demain');
  assert.equal(scanned.actions[2].owner, null);
  assert.equal(scanned.canScan, false);
  f.db.deleteFile(txt.id);
  const r = await f.read();
  assert.ok(r.actions.every((a: any) => a.missing && !a.source));
  await f.api(f.route, { ...f.body, revision: r.revision }, 422);
  assert.equal(f.plane.writes.length, 0);
});
