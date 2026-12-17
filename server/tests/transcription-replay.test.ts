import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createProvider } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { DB } from '../src/db.js';
import { ffmpegAvailable } from '../src/llm/stt.js';
import { cleanAnalyzer } from './mock-linguard.js';

test('WebM déjà finalisé, TXT supprimé avant et après migration, relecture concurrente, échec sans écrasement', { skip: !ffmpegAvailable() }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webm-replay-'));
  const db = new DB(root);
  const user = db.createUser('Anne', hashPassword('password123'));
  const call = db.startCall(user.id, 'Réunion');
  fs.mkdirSync(path.join(root, 'uploads'), { recursive: true });
  const audio = path.join(root, 'uploads', 'audio.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220', '-t', '3', '-c:a', 'libopus', audio]);
  const source = db.insertFile(user.id, null, 'audio.webm', 'video/webm', fs.statSync(audio).size, 'audio.webm', call.id, null, 'recording');
  db.insertRecording({ id: 'prise', callId: call.id, userId: user.id, fileId: source.id });
  for (const idx of [0, 1, 2]) {
    db.recordingSegments.add({ idx, recording_id: 'prise', path: 'supprime-' + idx, size: 125, hash: 'test', mime: 'audio/webm' });
    db.recordingSegments.transcribed('prise', idx, 'ancien cache ' + idx, 1);
  }
  db.endCall(call.id);
  db.close();
  const clock = new DatabaseSync(path.join(root, 'chat.db'));
  clock.prepare('UPDATE calls SET ended_at = (SELECT created_at FROM recordings WHERE id = ?) + 130000 WHERE id = ?').run('prise', call.id);
  clock.close();
  let requests = 0;
  let failing = false;
  const provider = createProvider(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.ok(Buffer.concat(chunks).includes(fs.readFileSync(audio)));
    requests++;
    await delay(120);
    res.setHeader('content-type', 'application/json');
    if (failing) { res.statusCode = 503; res.end('détail confidentiel'); return; }
    res.end(JSON.stringify({ text: 'Nouvelle lecture ' + requests + ' du média.', duration: 3 }));
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const ctx = createServer(loadConfig({ JWT_SECRET: 'test-retranscription', FILE_STORAGE_MIN_FREE_MB: '0',
    STT_BASE_URL: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port }), root, cleanAnalyzer);
  await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
  t.after(async () => { await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port + '/api';
  const registration = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Anne', password: 'password123' }) });
  const { token } = await registration.json() as { token: string };
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const url = base + '/files/' + source.id + '/transcribe';
  const request = (opts = {}) => fetch(url, { method: 'POST', headers, body: JSON.stringify(opts) });
  const download = (id: number) => fetch(base + '/files/' + id + '/download', { headers }).then((res) => res.text());
  type ResponseBody = { job: { source: string; id: string; completed: number; durationSeconds: number; gapSeconds?: number }; file: { id: number } };
  const first = await (await request()).json() as ResponseBody;
  assert.equal(first.job.source, 'audio');
  assert.equal(first.job.gapSeconds, 127);
  assert.equal(await download(first.file.id), 'Nouvelle lecture 1 du média.');
  assert.equal((await (await request()).json() as ResponseBody).job.source, 'existing');
  assert.equal(requests, 1);
  assert.equal((await request({ force: 'false' })).status, 400);
  const both = await Promise.all([request({ force: true, background: true }), request({ force: true, background: true })]);
  assert.ok(both.every((r) => r.status === 202));
  const jobs = await Promise.all(both.map((r) => r.json())) as ResponseBody[];
  assert.equal(jobs[0].job.id, jobs[1].job.id);
  const statusUrl = url + '/' + jobs[0].job.id;
  assert.equal((await fetch(statusUrl)).status, 401);
  assert.equal((await fetch(statusUrl.replace('/files/' + source.id + '/', '/files/' + first.file.id + '/'), { headers })).status, 404);
  let progress = await fetch(statusUrl, { headers });
  for (let i = 0; i < 200 && progress.status === 202; i++) {
    await delay(25);
    progress = await fetch(statusUrl, { headers });
  }
  assert.equal(progress.status, 200);
  const second = await progress.json() as ResponseBody;
  assert.equal(second.job.completed, 1);
  assert.equal(second.job.durationSeconds, 3);
  assert.equal(requests, 2);
  assert.notEqual(first.file.id, second.file.id);
  assert.equal(await download(first.file.id), 'Nouvelle lecture 1 du média.');
  assert.equal(await download(second.file.id), 'Nouvelle lecture 2 du média.');
  assert.equal(ctx.db.transcriptFor(source)?.id, second.file.id);
  failing = true;
  const failed = await request({ force: true });
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /confidentiel/);
  assert.equal(ctx.db.transcriptFor(source)?.id, second.file.id);
  for (const id of [first.file.id, second.file.id]) {
    assert.equal((await fetch(base + '/files/' + id, { method: 'DELETE', headers })).status, 200);
    assert.equal(fs.existsSync(audio), true);
  }
  assert.equal(ctx.db.recordingSegments.callTranscript(call.id), '');
  assert.equal((await fetch(statusUrl, { headers })).status, 404);
  failing = false;
  const after = await (await request()).json() as ResponseBody;
  assert.equal(after.job.source, 'audio');
  assert.equal(await download(after.file.id), 'Nouvelle lecture 4 du média.');
  assert.equal(requests, 4);
});
