import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer as provider } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createServer } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { DB } from '../src/db.js';
import { FileResources } from '../src/documents/resources.js';
import { ServerRecorder } from '../src/recordings/server-recorder.js';
import { ffmpegAvailable } from '../src/llm/stt.js';
import { cleanAnalyzer } from './mock-linguard.js';

const media = { skip: !ffmpegAvailable() };

async function until(check: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (check()) return;
    await sleep(20);
  }
  assert.fail('Le traitement attendu n’a pas abouti.');
}

function packet(id: string, value: number, seq = 0) {
  const b = Buffer.alloc(6440);
  b.write(id);
  b.writeUInt32LE(seq, 36);
  for (let i = 0; i < 3200; i++) b.writeInt16LE(i % 2 ? value : -value, 40 + 2 * i);
  return b;
}

async function fixture(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-server-'));
  const password = 'password1234';
  const seed = new DB(dir);
  const hash = hashPassword(password);
  const [a, b, outsider] = ['Anne', 'Hugo', 'Léa'].map(name => seed.createUser(name, hash));
  seed.close();
  const cfg = () => loadConfig({ JWT_SECRET: 'test-secret-server-rec', FILE_STORAGE_MIN_FREE_MB: '0', ...env });
  const ctx = createServer(cfg(), dir, cleanAnalyzer);
  ctx.server.listen(0, '127.0.0.1');
  await once(ctx.server, 'listening');
  const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
  const tokens = new Map<number, string>();
  const sockets = new Set<WebSocket>();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await ctx.close();
    for (const ws of sockets) ws.terminate();
  };
  t.after(async () => { await close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const request = (id: number, url: string, method = 'POST', body?: unknown) => fetch(base + '/api' + url, {
    method, headers: { Authorization: 'Bearer ' + tokens.get(id), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const connect = async (id: number) => {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + tokens.get(id));
    sockets.add(ws);
    await once(ws, 'open');
    return ws;
  };
  for (const { id, name } of [a, b, outsider]) {
    const r = await request(id, '/auth/login', 'POST', { name, password });
    tokens.set(id, (await r.json() as { token: string }).token);
  }
  assert.equal((await request(a.id, '/calls/start', 'POST', {})).status, 201);
  const start = () => request(a.id, '/calls/1/recording/start', 'POST', { mode: 'server' });
  const active = async () => (await (await request(b.id, '/calls/active', 'GET')).json() as any).call;
  const join = async () => assert.equal((await request(b.id, '/calls/join', 'POST', { callId: 1 })).status, 200);
  const stop = (id: number, recordingId: string) => request(id, '/calls/1/recording/stop', 'POST', { recordingId });
  return { dir, cfg, db: ctx.db, request, close, connect, tokens, a: a.id, b: b.id, other: outsider.id, base, start, stop, active, join };
}

test('seuls les présents pilotent REC, une piste par compte, arrêt au départ du dernier et purge des sources privées', media, async t => {
  const { db, dir, request, connect, a, b, other, start, join, active, stop, tokens, base } = await fixture(t);
  const [one, two, outside] = await Promise.all([connect(a), connect(b), connect(other)]);
  const { recordingId: id, call } = await (await start()).json() as any;
  assert.equal(call.recording.mode, 'server');
  const disabled = await (await request(a, '/calls/1/stt', 'GET')).json() as any;
  assert.equal(disabled.configured, false);
  assert.equal(disabled.rateUsdPerMinute, null);
  await join();
  assert.equal((await start()).status, 409);
  assert.equal((await stop(other, id)).status, 403);
  assert.equal((await stop(b, 'autre')).status, 409);
  assert.equal((await request(b, '/calls/1/recording/stop', 'POST', {})).status, 409);
  const prefix = '/calls/1/recording/' + id;
  assert.equal((await request(a, prefix + '/segments/0', 'PUT', {})).status, 409);
  assert.equal((await request(a, prefix + '/complete', 'POST', { segments: 1 })).status, 409);
  const form = new FormData();
  form.set('recordingId', id); form.set('file', new Blob(['x'], { type: 'audio/webm' }), 'fake.webm');
  assert.equal((await fetch(base + '/api/calls/1/recording', { method: 'POST', body: form,
    headers: { Authorization: 'Bearer ' + tokens.get(a) } })).status, 409);
  one.send(Buffer.alloc(12)); one.send(packet('ancienne', 77)); outside.send(packet(id, 88));
  one.send(packet(id, 101)); one.send(packet(id, 202));
  two.send(packet(id, 303));
  const duplicate = await connect(a);
  duplicate.send(packet(id, 404, 1));
  await sleep(80);
  assert.deepEqual((await active()).recording.microphones.sort(), [a, b].sort());
  await request(a, '/calls/leave', 'POST', { callId: 1 });
  assert.equal((await active()).recording.id, id);
  one.send(packet(id, 505, 1));
  two.send(packet(id, 606, 1));
  await sleep(60);
  await request(b, '/calls/leave', 'POST', { callId: 1 });
  await until(() => !!db.getRecording(id)?.file_id);
  const tracks = db.recordingSegments.tracks(id, 0);
  assert.deepEqual(tracks.map(r => r.user_id).sort(), [a, b].sort());
  const files = tracks.map(s => path.join(dir, 'uploads', s.path));
  const anne = fs.readFileSync(files[tracks.findIndex(r => r.user_id === a)]);
  assert.equal(anne.readInt16LE(46), 101);
  assert.ok(anne.subarray(44 + 6400).every(v => v === 0));
  const take = db.getRecording(id)!;
  assert.equal(db.fileNotices.list(b)[0].state, 'done');
  assert.equal(db.getFileById(take.file_id!)?.mime, 'audio/webm; codecs=opus');
  assert.equal((await request(a, '/files/' + take.file_id, 'DELETE')).status, 200);
  assert.deepEqual(db.recordingSegments.trackPaths(id), []);
  assert.ok(files.every(f => !fs.existsSync(f)));
  assert.deepEqual(db.recordingSegments.interrupted(), []);
  assert.equal((await request(a, prefix + '/complete', 'POST', { segments: 1 })).status, 409);
});

test('STT par micro, reprise de la seule piste en échec, vraie retranscription et durée commune', media, async t => {
  const values: number[] = [];
  let failed = false;
  const mock = provider(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    const value = data.readInt16LE(data.indexOf('RIFF') + 46);
    values.push(value);
    if (value === 222 && !failed) { failed = true; res.writeHead(503).end('temporaire'); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ text: value === 111 ? 'Qui prend le pipeline ?' : 'Pas moi.' }));
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => { mock.closeAllConnections(); mock.close(); });
  const { db, dir, request, connect, a, b, other, start, join, stop } = await fixture(t,
    { STT_COST_PER_AUDIO_MIN: '0.006', STT_BASE_URL: 'http://127.0.0.1:' + (mock.address() as AddressInfo).port });
  const stats = async () => {
    const response = await request(b, '/calls/1/stt', 'GET');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json() as any;
    assert.equal(data.configured, true);
    assert.equal(data.rateUsdPerMinute, 0.006);
    assert.doesNotMatch(JSON.stringify(data), /pipeline|127\.0\.0\.1|\.wav|Pas moi/);
    return data.usage;
  };
  assert.equal((await request(other, '/calls/1/stt', 'GET')).status, 403);
  await join();
  const [one, two] = await Promise.all([connect(a), connect(b)]);
  const { recordingId: id } = await (await start()).json() as any;
  assert.equal((await stats()).total.sent, 0);
  one.send(packet(id, 111)); two.send(packet(id, 222));
  await sleep(80);
  await stop(b, id);
  const store = db.recordingSegments;
  await until(() => store.status(id).failed === 1 && db.fileNotices.list(a)[0]?.state === 'failed');
  const partial = await stats();
  assert.equal(partial.recordingId, id);
  assert.equal(partial.total.failed, 1);
  assert.equal(partial.total.completed, 1);
  assert.equal(partial.total.costLabel, '0,00002 USD');
  assert.equal(db.callFiles(1).length, 1);
  const file = db.callFiles(1)[0];
  const retry = (force = false) => request(b, '/files/' + file.id + '/transcribe', 'POST', { force });
  assert.equal((await retry()).status, 201);
  assert.deepEqual(values, [111, 222, 222]);
  const after = await stats();
  assert.deepEqual(after.streams.map((s: any) => [s.name, s.sent, s.completed, s.failed]),
    [['Anne', 1, 1, 0], ['Hugo', 2, 1, 1]]);
  assert.equal(after.total.seconds, 0.4);
  assert.equal(after.total.bytes, 3 * (6400 + 44));
  assert.equal(after.total.costLabel, '0,00004 USD');
  assert.match(db.sttUsage.report(id), /0,00004 USD[\s\S]*exclues du calcul \(1\)/);
  const transcript = db.transcriptFor(file)!;
  const text = fs.readFileSync(path.join(dir, 'uploads', transcript.path), 'utf8');
  assert.equal(text, '[Micro · Anne] Qui prend le pipeline ?\n[Micro · Hugo] Pas moi.');
  assert.equal(store.list(id)[0].duration, 0.2);
  assert.equal(store.livePassages(1, [])[0].author, null);
  assert.equal((await retry(true)).status, 201);
  assert.deepEqual(values, [111, 222, 222, 111, 222]);
  assert.equal((await stats()).total.costLabel, '0,00008 USD');
  assert.equal((await request(b, '/files/' + transcript.id, 'DELETE')).status, 200);
  assert.ok(store.tracks(id, 0).every(row => row.transcript === null));
  assert.equal((await stats()).total.sent, 5);
  assert.equal((await request(a, '/files/' + file.id, 'DELETE')).status, 200);
  assert.equal((await stats()).total.sent, 0);
});

test('le redémarrage reprend une prise serveur et signale la coupure sans publier deux fois', media, async t => {
  const { db, dir, cfg, close, connect, a, start } = await fixture(t);
  const ws = await connect(a);
  const { recordingId: id } = await (await start()).json() as any;
  ws.send(packet(id, 123));
  await sleep(80);
  assert.equal(db.getRecording(id)?.file_id, null);
  await close();
  const restored = createServer(cfg(), dir, cleanAnalyzer);
  try {
    await until(() => !!restored.db.getRecording(id)?.file_id);
    assert.match(restored.db.recordingSegments.serverTake(id)?.warning ?? '', /interruption/);
    assert.equal(restored.db.recordingSegments.interrupted().length, 0);
    assert.equal(restored.db.callFiles(1).length, 1);
  } finally { await restored.close(); }
});

test('plafond de micros, exclusion du silence et échec explicite sans aucune trame', media, async t => {
  const { db, request, connect, a, b, start, stop, join } = await fixture(t, { CALL_RECORDING_MICS: '1' });
  await join();
  assert.equal((await start()).status, 409);
  await request(b, '/calls/leave', 'POST', { callId: 1 });
  const { recordingId: empty } = await (await start()).json() as any;
  await stop(a, empty);
  assert.equal(db.fileNotices.list(a)[0].state, 'failed');
  assert.equal(db.callFiles(1).length, 0);
  const ws = await connect(a);
  const { recordingId: id } = await (await start()).json() as any;
  ws.send(packet(id, 0));
  await sleep(80);
  await stop(a, id);
  await until(() => !!db.getRecording(id)?.file_id);
  assert.deepEqual(db.recordingSegments.tracks(id, 0), []);
  assert.equal(db.callFiles(1).length, 1);
});

test('horloge serveur, plafonds de la prise et du volume, conservation exclusive des fenêtres complètes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-limit-'));
  const db = new DB(dir);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const a = db.createUser('Anne', 'unused').id;
  const b = db.createUser('Hugo', 'unused').id;
  const callId = db.startCall(a, 'Limites').id;
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const capture = (max: number) => {
    const id = randomUUID();
    db.insertRecording({ id, callId, userId: a, fileId: null });
    db.recordingSegments.startServer(id);
    const cfg = loadConfig({ RECORDING_MAX_MB: '1', CALL_SEGMENT_SECONDS: '5' });
    cfg.fileResources = new FileResources(dir, max, 0);
    let interruption = '';
    const rec = new ServerRecorder(db.getRecording(id)!, cfg, db, dir, {
      changed() {}, saved() {}, interrupted(reason) { interruption = reason; rec.stop(reason); },
    });
    const sa = {}, sb = {};
    for (let seq = 0; seq < 80 && !interruption; seq++) {
      now += 200;
      rec.receive(a, sa, packet(id, 333, seq));
      rec.receive(b, sb, packet(id, 444, seq));
      t.mock.timers.tick(200);
    }
    rec.stop();
    return { id, interruption };
  };
  const full = capture(16 * 1024 * 1024);
  assert.match(full.interruption, /Plafond/);
  const store = db.recordingSegments;
  assert.equal(store.status(full.id).segments, 2);
  assert.equal(store.trackPaths(full.id).length, 4);
  const refused = capture(1);
  assert.match(refused.interruption, /Quota/);
  assert.equal(store.status(refused.id).segments, 0);
  assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.wav')).length, 6);
});
