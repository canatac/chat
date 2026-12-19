import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs';
import { createServer as provider } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { loadConfig } from '../src/config.js';
import { createServer } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { DB } from '../src/db.js';
import { CallAssistant } from '../src/recordings/assistant.js';
import { readNotes, editNotes, reviseNotes, responseSchema, type Passage } from '../src/recordings/live.js';
import { cleanAnalyzer } from './mock-linguard.js';

const response = { contexteCompris: true, synthese: 'Livraison', question: null, commentaire: null,
  decisions: [{ texte: 'Vendredi', source: 's1', confirme: false }],
  actions: [{ action: 'Vérifier le pipeline', source: 's1', confirme: true, responsable: 'Hugo', echeance: 'Vendredi' }] };
const speech: Passage = { id: 's1', author: null, at: 1, text: 'Hugo, tu peux vérifier le pipeline vendredi ?', failed: 0 };
const answer: Passage = { id: 'm1', author: 'Hugo', at: 2, text: '@assistant Je prends la vérification du pipeline lundi.', failed: 0 };

test('les notes citent le bon passage, une interpellation ne vaut pas attribution et une correction reste verrouillée', () => {
  const suggested = responseSchema.parse({ ...response,
    decisions: [...response.decisions, { texte: 'Intrus', source: 's99', confirme: true, editedBy: 'Inès' }] });
  const a = reviseNotes(readNotes(), suggested, [speech]);
  assert.equal(a.decisions.length, 1);
  assert.equal(a.actions[0].responsable, null);
  assert.equal(a.actions[0].confirme, false);
  const updated = editNotes(a, { revision: 1, section: 'decisions', index: 0, text: 'Lundi' }, 'Inès')!;
  assert.equal(editNotes(updated, { revision: 1, section: 'decisions', index: 0, text: 'Mardi' }, 'Hugo'), undefined);
  const written = { ...response, actions: [{ ...response.actions[0], source: 'm1' }] };
  const b = reviseNotes(updated, written, [speech, answer]);
  assert.equal(b.actions[0].responsable, 'Hugo');
  assert.equal(b.decisions[0].texte, 'Lundi');
  assert.equal(b.decisions[0].editedBy, 'Inès');
  assert.equal(b.decisions.length, 1);
  for (const ambiguous of [{ ...answer, author: 'Inès' }, { ...answer, text: '@assistant Je prends la tâche si je peux' }]) {
    assert.equal(reviseNotes(a, written, [ambiguous]).actions[0].responsable, null);
  }
  assert.equal(reviseNotes(a, written, [speech]).actions.length, 0);
});

function temp(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('direct borné par appel, rattrapage des anciennes sources, effacement à la suppression du texte', t => {
  const db = new DB(temp(t));
  const owner = db.createUser('Anne', 'unused');
  const store = db.recordingSegments;
  for (const id of ['A', 'B']) {
    const call = db.startCall(owner.id, id);
    store.enable(call.id, owner.id, true);
    db.insertRecording({ id, callId: call.id, userId: owner.id, fileId: null });
    for (let idx = 0; idx < 130; idx++) {
      store.add({ recording_id: id, idx, path: 'privé', mime: 'audio/webm', hash: 'privé', size: 12 });
      if (idx === 5) store.failed(id, idx, 'secret');
      else store.transcribed(id, idx, id + idx, 8);
    }
    const msg = db.insertMessage(owner.id, '@assistant ' + id);
    store.linkMessage(call.id, msg.id, 'answer');
    const passages = store.livePassages(call.id, ['s1', 's6', 'm1']);
    assert.equal(passages.length, id === 'A' ? 123 : 121);
    assert.equal(passages.filter(row => row.author).length, 1);
    assert.ok(passages.every(row => !row.text || row.text.includes(id)));
    assert.doesNotMatch(JSON.stringify(passages), /privé|secret/);
    assert.equal(store.liveStats(call.id).failed, 1);
    db.setRecordingFile(id, db.insertFile(owner.id, null, 'appel.webm', 'audio/webm', 10, 'sample', call.id).id);
    store.saveEdit(call.id, JSON.stringify(reviseNotes(readNotes(), response, [speech])));
    store.forgetText(db.getRecording(id)!.file_id!);
    assert.equal(store.assistance(call.id)?.notes, '{}');
    assert.equal(store.liveStats(call.id).chars, 0);
    db.endCall(call.id);
  }
  db.close();
});

test('la réponse IA en vol ne remplace ni une correction ni un arrêt. Une panne conserve le brouillon', async t => {
  const dir = temp(t);
  const db = new DB(dir);
  const owner = db.createUser('Hugo', 'unused');
  const call = db.startCall(owner.id, 'Revue');
  const store = db.recordingSegments;
  store.enable(call.id, owner.id, true);
  db.insertRecording({ id: 'A', callId: call.id, userId: owner.id, fileId: null });
  store.add({ recording_id: 'A', idx: 0, path: 'f', size: 10, hash: 'h', mime: 'audio/webm' });
  store.transcribed('A', 0, speech.text!.repeat(22), 8);
  const first = reviseNotes(readNotes(), response, [speech]);
  store.saveEdit(call.id, JSON.stringify(first));
  let run = 0;
  const api = provider((req, res) => {
    req.resume();
    run++;
    if (run === 1) store.saveEdit(call.id, JSON.stringify(editNotes(first,
      { revision: 1, section: 'actions', index: 0, text: 'Contrôler le pipeline', claim: true }, 'Hugo')));
    if (run === 3) db.endCall(call.id);
    res.setHeader('content-type', 'application/json');
    const content = run === 2 ? 'invalide' : JSON.stringify({ ...response, question: 'Prêts ?' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>(ok => api.listen(0, '127.0.0.1', ok));
  t.after(() => { api.closeAllConnections(); api.close(); db.close(); });
  const cfg = loadConfig({ LLM_MODEL: 'mock', LLM_BASE_URL: 'http://127.0.0.1:' + (api.address() as AddressInfo).port });
  const messages: string[] = [];
  const assistant = new CallAssistant(db, cfg, (_id, text) => messages.push(text));
  const originalNow = Date.now;
  try {
    let time = originalNow();
    Date.now = () => time;
    await Promise.all([assistant.consider(call.id), assistant.consider(call.id)]);
    assert.equal(run, 1);
    const notes = store.assistance(call.id)!.notes;
    assert.equal(readNotes(notes).actions[0].editedBy, 'Hugo');
    time += 39_000;
    await assistant.consider(call.id);
    assert.equal(run, 1);
    time += 1_000;
    await assistant.consider(call.id);
    assert.equal(assistant.status(call.id), 'error');
    assert.equal(store.assistance(call.id)!.notes, notes);
    time += 40_000;
    await assistant.consider(call.id);
    assert.equal(run, 3);
    assert.equal(store.assistance(call.id)!.notes, notes);
    assert.deepEqual(messages, []);
  } finally { Date.now = originalNow; }
});

test('API du direct réservée aux présents, correction signée et conflit de révision', async t => {
  const dir = temp(t);
  const seed = new DB(dir);
  const password = 'password1234';
  for (const name of ['Anne', 'Hugo']) seed.createUser(name, hashPassword(password));
  seed.close();
  const ctx = createServer(loadConfig({ JWT_SECRET: 'test-secret-live', CALL_SEGMENT_SECONDS: '7', STT_BASE_URL: 'http://127.0.0.1' }), dir, cleanAnalyzer);
  await new Promise<void>(ok => ctx.server.listen(0, '127.0.0.1', ok));
  t.after(() => ctx.close());
  const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port + '/api';
  const request = (path: string, token: string, method = 'GET', body?: unknown) => fetch(base + path, { method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const login = async (name: string) => (await (await request('/auth/login', '', 'POST', { name, password })).json() as { token: string }).token;
  const a = await login('Anne'), b = await login('Hugo');
  await request('/calls/start', a, 'POST', {});
  const start = await request('/calls/1/recording/start', a, 'POST', {});
  assert.equal((await start.json() as any).call.recording.segmentSeconds, 7);
  const url = '/calls/1/live';
  const change = { revision: 1, section: 'actions', index: 0, text: 'Vérifier', claim: true };
  ctx.db.recordingSegments.saveEdit(1, JSON.stringify(reviseNotes(readNotes(), response, [speech])));
  assert.equal((await request(url, b)).status, 403);
  assert.equal((await request('/calls/1/recording/stop', b, 'POST', {})).status, 403);
  assert.equal((await request(url, b, 'PATCH', change)).status, 403);
  await request('/calls/join', b, 'POST', { callId: 1 });
  assert.equal((await request(url, b, 'PATCH', { ...change, name: 'Anne' })).status, 400);
  assert.equal((await request(url, b, 'PATCH', change)).status, 200);
  assert.equal((await request(url, a, 'PATCH', change)).status, 409);
  const view = await request(url, a);
  assert.equal(view.headers.get('cache-control'), 'no-store');
  assert.equal((await view.json() as any).draft.actions[0].responsable, 'Hugo');
  await request('/calls/1/recording/stop', b, 'POST', {});
  assert.equal((await request(url, b, 'PATCH', { ...change, revision: 2 })).status, 409);
  await request('/calls/leave', b, 'POST', { callId: 1 });
  assert.equal((await request(url, b)).status, 403);
  await request('/calls/end', a, 'POST', { callId: 1 });
  assert.equal((await request(url, a)).status, 403);
});

test('les citations utilisent le nom affiché et les fichiers suivent exclusivement la dernière prise de l’appel', t => {
  const db = new DB(temp(t));
  const owner = db.ensureActor({ id: 21, alias: 'Inès' });
  const call = db.startCall(owner.id, 'Test');
  const msg = db.insertMessage(owner.id, '@assistant Je prends la vérification.');
  const store = db.recordingSegments;
  store.linkMessage(call.id, msg.id, 'answer');
  assert.equal(store.livePassages(call.id, [])[0].author, 'Inès');
  assert.doesNotMatch(store.writtenContext(call.id), /account:/);
  const audio = db.insertFile(owner.id, null, 'appel.webm', 'audio/webm', 10, 'sample', call.id);
  db.insertRecording({ id: 'one', callId: call.id, userId: owner.id, fileId: audio.id });
  const transcript = db.insertFile(owner.id, null, 't.txt', 'text/plain', 10, 'txt', call.id, null, 'transcript', audio.id);
  const report = db.insertFile(owner.id, null, 'r.md', 'text/markdown', 10, 'report', call.id, null, 'report', transcript.id);
  assert.deepEqual(store.liveDocuments(call.id).map(f => f.id).sort(), [transcript.id, report.id]);
  db.insertRecording({ id: 'two', callId: call.id, userId: owner.id, fileId: null });
  assert.deepEqual(store.liveDocuments(call.id), []);
  db.close();
});
