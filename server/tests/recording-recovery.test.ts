import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { test } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/app.js';
import { DB } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig } from '../src/config.js';

test('un participant termine l’appel, le collègue qui enregistre peut sauver une copie puis envoyer la suite', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prise-'));
  const seed = new DB(root);
  const password = 'password1234';
  const host = seed.createUser('Anne', hashPassword(password));
  const owner = seed.createUser('Paul', hashPassword(password));
  const other = seed.createUser('Martin', hashPassword(password));
  const meeting = seed.agenda.create(host.id, { title: 'Revue privée', agenda: '', startsAt: Date.now(),
    durationMinutes: 60, timeZone: 'Europe/Paris', participantIds: [owner.id] });
  seed.agenda.removeAttendee(meeting.id, other.id);
  seed.close();
  const ctx = createServer(loadConfig({ JWT_SECRET: 'test-secret-prise', FILE_STORAGE_MIN_FREE_MB: '0' }), root);
  t.after(async () => { await ctx.close(); fs.rmSync(root, { recursive: true, force: true }); });
  await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port + '/api';
  async function account(name: string) {
    const auth = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, password }) });
    const { token } = await auth.json();
    return (url: string, data?: unknown) => {
      const audio = data instanceof Buffer;
      return fetch(base + url, {
        method: audio ? 'PUT' : data ? 'POST' : 'GET',
        headers: { 'Content-Type': audio ? 'audio/webm;codecs=opus' : 'application/json', Authorization: 'Bearer ' + token },
        body: audio ? data : JSON.stringify(data),
      });
    };
  }
  const [anne, paul, martin] = await Promise.all(['Anne', 'Paul', 'Martin'].map(account));
  const { call } = await (await anne('/calls/start', { meetingId: meeting.id })).json();
  assert.equal((await paul('/calls/join', { callId: call.id })).status, 200);
  const { recordingId } = await (await paul('/calls/' + call.id + '/recording/start', {})).json();
  const prefix = '/calls/' + call.id + '/recording/' + recordingId;
  const recent = '/calls/recordings/recent';
  const webm = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
  const put = (idx: number) => paul(prefix + '/segments/' + idx, webm);
  const copy = (segments: number) => paul(prefix + '/copy', { segments });
  assert.equal((await put(0)).status, 201);
  assert.equal((await copy(1)).status, 409);
  assert.equal((await anne('/calls/end', { callId: call.id })).status, 200);
  const notices = async (send: typeof anne) => (await (await send('/file-notifications')).json()).items;
  assert.deepEqual(await notices(martin), []);
  for (const participant of [anne, paul]) {
    const items = await notices(participant);
    assert.equal(items.length, 1);
    assert.equal(items[0].stage, 'upload');
    assert.equal(items[0].state, 'running');
    assert.equal(items[0].callId, call.id);
    assert.ok(!JSON.stringify(items).includes(recordingId));
  }
  assert.deepEqual((await (await martin(recent)).json()).recordings, []);
  const [status] = (await (await anne(recent)).json()).recordings;
  assert.equal(status.copyId, null);
  assert.equal(status.owner, 'Paul');
  assert.equal(status.segments, 1);
  assert.equal(status.state, 'pending');
  assert.equal((await anne(prefix + '/copy', { segments: 1 })).status, 403);
  const [take] = (await (await paul(recent)).json()).recordings;
  assert.equal(take.copyId, recordingId);
  assert.deepEqual(Buffer.from(await (await copy(1)).arrayBuffer()), webm);
  assert.equal((await put(1)).status, 201);
  assert.equal((await copy(1)).status, 409);
  const response = await copy(2);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition')!, /copie-.*\.webm/);
  const audio = Buffer.from(await response.arrayBuffer());
  const samples = execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-f', 's16le', '-ar', '16000', '-ac', '1', 'pipe:1'], { input: audio });
  assert.ok(samples.length > 1.9 * 32000 && samples.length < 2.2 * 32000);
  assert.equal(ctx.db.getRecording(recordingId)?.file_id, null);
  assert.equal(ctx.db.callFiles(call.id).length, 0);
  // La fermeture du flux HTTP déclenche le nettoyage du fichier temporaire.
  const files = () => fs.readdirSync(path.join(root, 'uploads')).sort();
  for (let n = 0; n < 100 && files().length > 2; n++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(files(), ctx.db.recordingSegments.list(recordingId).map((part) => part.path).sort());
  assert.equal((await put(2)).status, 201);
  assert.equal((await paul(prefix + '/complete', { segments: 4 })).status, 409);
  const [failure] = await notices(anne);
  assert.equal(failure.stage, 'assembly');
  assert.equal(failure.state, 'failed');
  const final = await paul(prefix + '/complete', { segments: 3 });
  assert.equal(final.status, 201);
  assert.equal((await copy(3)).status, 409);
  const [ready] = (await (await anne(recent)).json()).recordings;
  assert.equal(ready.state, 'ready');
  assert.equal(ready.copyId, null);
  assert.equal(ready.file.id, (await final.json()).file.id);
  for (const participant of [anne, paul]) {
    const items = await notices(participant);
    assert.equal(items.length, 1);
    assert.equal(items[0].state, 'done');
    assert.notEqual(items[0].id, failure.id);
    assert.equal(items[0].fileId, ready.file.id);
  }
  assert.deepEqual(await notices(martin), []);
  ctx.db.agenda.removeAttendee(meeting.id, owner.id);
  assert.deepEqual(await notices(paul), []);
  assert.equal((await martin('/files/' + ready.file.id + '/download')).status, 403);
  assert.equal((await anne('/files/' + ready.file.id + '/download')).status, 200);
  fs.truncateSync(path.join(root, 'uploads', ctx.db.getFileById(ready.file.id)!.path), 1);
  const [missing] = (await (await anne(recent)).json()).recordings;
  assert.equal(missing.state, 'missing');
  assert.equal(missing.file, null);
});

test('secours sur la VM, une copie privée vérifiée sans modifier la base ni les segments', {
  skip: process.platform === 'win32',
}, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'export-prise-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  // Seul le transport Compose est simulé. SQLite, le script complet et FFmpeg s’exécutent localement.
  fs.writeFileSync(path.join(root, 'docker'), [
    '#!/bin/sh', '[ "$1 $2 $3 $4" = "compose exec -T chat" ] || exit 3', 'shift 4', 'exec "$@"',
  ].join('\n'), { mode: 0o700 });
  const script = fileURLToPath(new URL('../../deploy/secours-appel.sh', import.meta.url));
  const run = (...args: string[]) => execFileSync('bash', [script, ...args], {
    env: { ...process.env, DATA_DIR: root, HOME: root, PATH: root + ':' + process.env.PATH },
    encoding: 'utf8', stdio: 'pipe',
  });
  new DB(root).close();
  const room = path.join(root, 'rooms', '7');
  const uploads = path.join(room, 'uploads');
  fs.mkdirSync(uploads, { recursive: true });
  const db = new DB(room);
  const user = db.createUser('Anne', 'unused');
  const call = db.startCall(user.id, 'Confidentiel');
  db.insertRecording({ id: 'prise', callId: call.id, userId: user.id, fileId: null });
  const created = db.getRecording('prise')!.created_at;
  const webm = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=550:duration=1',
    '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
  const hash = createHash('sha256').update(webm).digest('hex');
  for (const idx of [0, 1]) {
    const name = 'piece-' + idx + '.media';
    fs.writeFileSync(path.join(uploads, name), webm);
    db.recordingSegments.add({ idx, recording_id: 'prise', hash, path: name, size: webm.length, mime: 'audio/webm; codecs=opus' });
  }
  db.endCall(call.id);
  db.close();
  const original = fs.readFileSync(path.join(room, 'chat.db'));
  const args = ['7', String(call.id), String(created)];
  const list = run();
  assert.doesNotMatch(list, /Confidentiel|Anne/);
  assert.match(list, /2\/2 segments présents/);
  assert.ok(list.includes('bash ~/secours-appel.sh ' + args.join(' ')));
  const output = run(...args);
  assert.match(output, /Durée décodée : 00:00:02/);
  const filename = output.match(/Copie privée vérifiée : (.+)/)![1];
  assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
  const source = path.join(uploads, 'piece-0.media');
  assert.deepEqual(fs.readFileSync(source), webm);
  fs.writeFileSync(source, Buffer.alloc(webm.length));
  assert.throws(() => run(...args), /Empreinte incorrecte/);
  assert.deepEqual(fs.readFileSync(path.join(room, 'chat.db')), original);
  assert.equal(fs.readdirSync(root, { recursive: true }).filter((f) => String(f).endsWith('.webm')).length, 1);
});
