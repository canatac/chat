import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from '../src/config.js';
import { DB } from '../src/db.js';

function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-cost-'));
  let db = new DB(dir);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const user = db.createUser('Anne', 'unused');
  const call = db.startCall(user.id, 'Test');
  const take = (id: string) => db.insertRecording({ id, callId: call.id, userId: user.id, fileId: null });
  const reopen = () => { db.close(); db = new DB(dir); return db.sttUsage; };
  return { meter: db.sttUsage, take, reopen, callId: call.id, userId: user.id };
}

test('STT persiste les montants au tarif de chaque envoi et sépare deux prises du même appel', t => {
  const { meter, take, reopen, userId, callId } = setup(t);
  assert.equal(meter.latest(callId), undefined);
  take('first');
  assert.equal(meter.report('first'), '');
  const first = meter.observe('first', userId, 0.006, () => {});
  const finish = first(1024);
  assert.equal(meter.read('first').total.running, 1);
  assert.equal(meter.read('first').total.failed, 0);
  finish({ durationSeconds: 30 });
  first(512); // coupure avant la réponse du service
  const restored = reopen();
  const prior = restored.read('first').total;
  assert.equal(prior.running, 0);
  assert.equal(prior.failed, 1);
  assert.equal(prior.costLabel, '0,003 USD');
  restored.observe('first', userId, 0.012, () => {})(128)({ durationSeconds: 15 });
  const before = restored.report('first');
  assert.match(before, /0,006 USD/);
  assert.match(before, /45 s d’audio cumulé/);
  assert.doesNotMatch(before, /Anne/);
  take('second');
  assert.equal(restored.latest(callId)?.total.sent, 0);
  restored.observe('second', 0, 0.1, () => {})(100)({ durationSeconds: 60 });
  assert.equal(restored.latest(callId)?.total.costLabel, '0,10 USD');
  assert.equal(restored.latest(callId)?.streams[0].name, 'Audio mixé');
  assert.equal(restored.report('first'), before);
});

test('STT distingue tarif absent, gratuité explicite et durée inconnue', t => {
  const { meter, take } = setup(t);
  assert.equal(loadConfig({ STT_COST_PER_AUDIO_MIN: '  ' }).STT_COST_PER_AUDIO_MIN, undefined);
  assert.equal(loadConfig({ STT_COST_PER_AUDIO_MIN: '0' }).STT_COST_PER_AUDIO_MIN, 0);
  assert.throws(() => loadConfig({ STT_COST_PER_AUDIO_MIN: '-1' }));
  take('absent');
  meter.observe('absent', 0, undefined, () => {})(128)({ durationSeconds: 30 });
  meter.observe('absent', 0, 0.003, () => {})(128)({ durationSeconds: 30 });
  assert.equal(meter.read('absent').total.costUsd, null);
  assert.match(meter.report('absent'), /Tarif non renseigné/);
  assert.doesNotMatch(meter.report('absent'), /USD/);
  take('free');
  meter.observe('free', 0, 0, () => {})(128)({ durationSeconds: 15 });
  assert.match(meter.report('free'), /0,00 USD/);
  take('unknown');
  meter.observe('unknown', 0, 0.003, () => {})(128)({ durationSeconds: null });
  assert.equal(meter.read('unknown').total.costUsd, null);
  assert.match(meter.report('unknown'), /Durée inconnue/);
});
