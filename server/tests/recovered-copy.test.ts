import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from '../src/config.js';
import { DB } from '../src/db.js';
import { FileResources } from '../src/documents/resources.js';
import { MediaTasks } from '../src/recordings/media-tasks.js';
import { recoverTranscript } from '../src/recordings/recovered-copy.js';
import { callSource } from '../src/recordings/requests.js';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'copie-webm-'));
  const db = new DB(root, -1);
  const uploadsDir = path.join(root, 'uploads');
  fs.mkdirSync(uploadsDir);
  t.after(() => { db.close(); fs.rmSync(root, { force: true, recursive: true }); });
  const config = { ...loadConfig({ JWT_SECRET: 'test-copy' }), mediaTasks: new MediaTasks(),
    fileResources: new FileResources(root, 32 * 1048576, 0) };
  const userId = db.createUser('Anne', 'unused').id;
  const recorder = db.createUser('Paul', 'unused').id;
  const call = db.startCall(userId, 'Revue');
  db.insertRecording({ id: 'rec', callId: call.id, userId: recorder, fileId: null });
  const created = db.getRecording('rec')!.created_at;
  const tone = (hz: number) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'sine=frequency=' + hz + ':duration=1', '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
  const part = tone(550);
  const add = (idx: number) => {
    const name = 'piece-' + idx + '.media';
    fs.writeFileSync(path.join(uploadsDir, name), part);
    db.recordingSegments.add({ idx, recording_id: 'rec', path: name, mime: 'audio/webm; codecs=opus',
      size: part.length, hash: createHash('sha256').update(part).digest('hex') });
  };
  add(0);
  db.endCall(call.id);
  const name = 'appel-' + call.id + '.webm';
  let count = 0;
  const upload = (bytes = part, display = name) => {
    const file = 'audio-' + (++count) + '.webm';
    fs.writeFileSync(path.join(uploadsDir, file), bytes);
    return db.insertFile(userId, null, display, 'video/webm', bytes.length, file);
  };
  const transcript = (id: number, author = db.getBot().id) => {
    const file = 'texte-' + (++count) + '.txt';
    fs.writeFileSync(path.join(uploadsDir, file), 'test');
    return db.insertFile(author, null, 'Transcription — ' + name + '.txt', 'text/plain', 4, file, null, null, 'transcript', id);
  };
  const copies = () => db.recordingSegments.importedCopies(call.id);
  const lookup = (target = '#' + call.id, allowed = true) => callSource(db, [], {
    request: { kind: 'cr', target }, allowed: () => allowed, zone: 'Europe/Paris', timestamp: Date.now(), running: new Set(),
  });
  const options = { db, config, uploadsDir, userId, allowed: () => true, running: () => false };
  return { db, call, userId, created, add, tone, upload, transcript, copies, lookup, options };
}

test('copie privée du collègue, dernière relecture et lien persistant sans clôture de REC', async (t) => {
  const { db, call, created, upload, transcript, copies, lookup, options } = fixture(t);
  const audio = upload(undefined, 'appel-' + call.id + '-copie-' + created + '.webm');
  const old = transcript(audio.id);
  const current = transcript(audio.id);
  db.renameFile(current.id, 'Décisions.txt');
  assert.throws(() => lookup('#' + call.id, false), /Aucun appel accessible/);
  assert.deepEqual(lookup(), copies()[0]);
  const [copy] = copies();
  const [source, concurrent] = await Promise.all([recoverTranscript(copy, options), recoverTranscript(copy, options)]);
  assert.equal(concurrent.id, source.id);
  assert.equal(source.id, current.id);
  assert.equal(source.call_id, call.id);
  assert.equal(db.getFileById(old.id)?.call_id, call.id);
  assert.equal(db.getFileById(audio.id)?.meeting_artifact, 'recording');
  assert.equal(db.getRecording('rec')?.file_id, null);
  assert.equal(db.recordingSegments.list('rec').length, 1);
  assert.deepEqual(db.listFileEvents({ fileId: audio.id, limit: 10 }).map(e => e.action), ['file_linked']);
  assert.equal(lookup().id, current.id);
  assert.deepEqual(copies(), []);
  assert.equal(fs.readdirSync(options.uploadsDir).some(name => name.startsWith('verify-')), false);
});

test('nom identique et piste différente, import simple, TXT isolé et suppression de la source', async (t) => {
  const { db, call, userId, tone, upload, transcript, copies, lookup, options } = fixture(t);
  db.insertFile(userId, null, 'Transcription — appel-1.webm.txt', 'text/plain', 5, 'faux.txt');
  const audio = upload(tone(320));
  transcript(audio.id, userId);
  assert.deepEqual(copies(), []);
  assert.throws(() => lookup(), /Demander le CR dans le chat/);
  const text = transcript(audio.id);
  await assert.rejects(recoverTranscript(copies()[0], options), /Impossible de confirmer/);
  assert.equal(db.getFileById(text.id)?.call_id, null);
  assert.deepEqual(db.callFiles(call.id), []);
  db.deleteFile(audio.id);
  assert.deepEqual(copies(), []);
  assert.equal(fs.readdirSync(options.uploadsDir).some(name => name.startsWith('verify-')), false);
});

test('plusieurs imports demandent une précision, une véritable prise reste prioritaire', (t) => {
  const { db, call, upload, transcript, copies, lookup } = fixture(t);
  const first = upload();
  transcript(first.id);
  transcript(upload().id);
  assert.equal(copies().length, 2);
  assert.throws(() => lookup(), /Plusieurs prises/);
  assert.equal(lookup('#' + call.id + ' prise #' + first.id).id, first.id);
  const linked = db.insertFile(db.getBot().id, null, 'original.txt', 'text/plain', 6, 'natif.txt', call.id, null, 'transcript');
  assert.equal(lookup().id, linked.id);
});

test('révocation, retranscription et nouveau segment pendant la vérification annulent le rattachement', async (t) => {
  const { db, call, add, upload, transcript, copies, options } = fixture(t);
  const audio = upload();
  transcript(audio.id);
  const [copy] = copies();
  let checks = 0;
  await assert.rejects(recoverTranscript(copy, { ...options, allowed: () => ++checks === 1 }), /réservée/);
  await assert.rejects(recoverTranscript(copy, { ...options, running: () => true }), /retranscription/);
  const pending = recoverTranscript(copy, options);
  add(1);
  await assert.rejects(pending, /Impossible de confirmer/);
  assert.deepEqual(db.callFiles(call.id), []);
  assert.equal(db.getFileById(audio.id)?.call_id, null);
});
