import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createProvider } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { callRequest } from '../src/recordings/requests.js';
import { cleanAnalyzer } from './mock-linguard.js';

test('demandes de compte rendu ciblées et mentions ordinaires', () => {
  for (const prompt of ['Peux-tu me faire un compte-rendu de la dernière réunion ?', 'CR du dernier appel', 'Régénère le compte rendu', 'Fais-moi le CR de notre réunion']) {
    assert.deepEqual(callRequest(prompt, false), { kind: 'cr', target: '' }, prompt);
  }
  assert.equal(callRequest('transcris cet enregistrement', true)?.kind, 'transcript');
  assert.equal(callRequest('compte rendu de la réunion du 4 mai', false)?.target, '4 mai');
  assert.equal(callRequest('Est-ce que le compte rendu est disponible ?', false), null);
  assert.equal(callRequest('Je rédigerai le compte rendu lundi.', false), null);
  assert.equal(callRequest('Fais un compte rendu de ce livre', false), null);
});

test('STT par prise, échecs multiples, reprise ciblée et CR depuis l’audio et @assistant', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-flow-'));
  const calls = [0, 0, 0], prompts: string[] = [];
  let retry = false;
  const provider = createProvider(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    res.setHeader('content-type', 'application/json');
    if (req.url?.includes('transcriptions')) {
      const match = /filename="segment-(\d+)\.wav"/.exec(body);
      if (!match) { res.statusCode = 415; res.end('incorrect extension'); return; }
      const i = Number(match[1]);
      calls[i]++;
      await delay(55);
      if (!retry && i < 2) { res.statusCode = 503; res.end('détail confidentiel'); return; }
      res.end(JSON.stringify({ text: 'Étape ' + (i + 1) + '. Nous validons les décisions relatives au prototype pour ce vendredi.', duration: 1 }));
    } else {
      const payload = JSON.parse(body);
      prompts.push(payload.messages[0].content);
      const n = payload.messages.length;
      const message = { content: n === 1 ? '# Compte rendu\nLivrai' : 'son vendredi.\n\n## Fin' };
      res.end(JSON.stringify({ choices: [{ finish_reason: n === 1 ? 'length' : 'stop', message }] }));
    }
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const providerUrl = 'http://127.0.0.1:' + (provider.address() as AddressInfo).port;
  const ctx = createServer(loadConfig({ JWT_SECRET: 'secret-test-meeting-flow', FILE_STORAGE_MIN_FREE_MB: '0',
    LLM_MODEL: 'mock', LLM_BASE_URL: providerUrl, STT_MODEL: 'mock', STT_BASE_URL: providerUrl, STT_COST_PER_AUDIO_MIN: '0.006' }), root, cleanAnalyzer);
  await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
  t.after(async () => { await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port + '/api';
  const reg = await fetch(base + '/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Camille', email: 'camille@example.test', password: 'password123', roomName: 'Test' }) });
  const { token } = await reg.json() as { token: string };
  const auth = { Authorization: 'Bearer ' + token };
  const post = (url: string, value: unknown = {}) => fetch(base + url, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  });
  type Message = { content: string; files: { id: number; artifact: string }[] };
  async function waitMessage(pattern: RegExp) {
    for (let i = 0; i < 160; i++) {
      const result = await (await fetch(base + '/messages', { headers: auth })).json() as { messages: Message[] };
      const found = result.messages.find((m) => pattern.test(m.content));
      if (found) return found;
      await delay(25);
    }
    throw new Error('Message attendu absent ' + pattern);
  }
  const { call } = await (await post('/calls/start', { title: 'Revue' })).json() as { call: { id: number } };
  const start = '/calls/' + call.id + '/recording';
  const { recordingId } = await (await post(start + '/start')).json() as { recordingId: string };
  const url = start + '/' + recordingId;
  const wav = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000', '-t', '1', '-f', 'wav', '-']);
  for (const index of [0, 1, 2]) {
    const put = await fetch(base + url + '/segments/' + index, { method: 'PUT', headers: { ...auth, 'Content-Type': 'audio/wav' }, body: wav });
    assert.equal(put.status, 201);
  }
  await post('/calls/end', { callId: call.id });
  const response = await post(url + '/complete', { segments: 3 });
  assert.equal(response.status, 201);
  const { file } = await response.json() as { file: { id: number } };
  const failed = await waitMessage(/Transcription incomplète/);
  const notifications = async () => (await (await fetch(base + '/file-notifications', { headers: auth })).json()).items;
  const first = await notifications();
  assert.equal(first.length, 1);
  assert.equal(first[0].state, 'failed');
  assert.equal(first[0].stage, 'transcription');
  assert.doesNotMatch(JSON.stringify(first), /détail confidentiel/);
  assert.doesNotMatch(failed.content, /détail confidentiel/);
  assert.equal(prompts.length, 0);
  const documents = await (await fetch(base + '/files', { headers: auth })).json() as { files: unknown[] };
  assert.equal(documents.files.length, 1);
  assert.equal(calls[2], 1, 'Une erreur ne bloque pas la suite');
  assert.deepEqual(calls, [2, 2, 1], 'La finalisation doit reprendre chaque échec pendant que le STT est actif');
  const before = [...calls];
  retry = true;
  const [a, b, d] = await Promise.all(['transcribe', 'transcribe', 'derive'].map((route) => post('/files/' + file.id + '/' + route, { kind: 'cr' })));
  for (const result of [a, b, d]) assert.equal(result.status, 201, await result.clone().text());
  const tr = await a.json() as { file: { id: number; sourceFileId: number } };
  assert.deepEqual(tr, await b.json());
  assert.equal(tr.file.sourceFileId, file.id);
  assert.deepEqual(calls, [before[0] + 1, before[1] + 1, 1]);
  assert.match(prompts[0], /Étape 1[\s\S]+Étape 2[\s\S]+Étape 3/);
  assert.equal(prompts[0].includes('"duration"'), false);
  const report = await d.json() as { file: { id: number; sourceFileId: number } };
  assert.equal(report.file.sourceFileId, tr.file.id);
  const afterRetry = await notifications();
  assert.equal(afterRetry.length, 1);
  assert.equal(afterRetry[0].stage, 'report');
  assert.equal(afterRetry[0].state, 'done');
  assert.equal(afterRetry[0].fileId, file.id);
  assert.equal(afterRetry[0].result.id, report.file.id);
  assert.equal(prompts.length, 2);
  const download = (id: number) => fetch(base + '/files/' + id + '/download', { headers: auth }).then((r) => r.text());
  const prefix = '# Compte rendu\nLivraison vendredi.\n\n## Fin\n\n---\n\n### Transcription vocale (STT)\n\n**Coût STT estimé de la prise** · ';
  const expected = prefix + '0,0003 USD\n\n3 envois transcrits · 3 s d’audio cumulé · hors génération du compte rendu.'
    + ' Tentatives sans succès confirmé exclues du calcul (4).\n';
  assert.equal(await download(report.file.id), expected);
  await post('/messages', { content: '@assistant fais-moi le compte rendu de la dernière réunion' });
  const last = await waitMessage(/^# Compte rendu/);
  assert.equal(last.content, expected);
  const [attached] = last.files;
  assert.equal(attached.artifact, 'report');
  assert.equal(await download(attached.id), expected);
  assert.equal(prompts.length, 4);
  assert.notEqual(attached.id, report.file.id);
  assert.equal(await download(report.file.id), expected);
  assert.deepEqual(calls, [before[0] + 1, before[1] + 1, 1]);
  const next = await (await post('/calls/start', { title: 'Autre appel' })).json() as { call: { id: number } };
  await post('/calls/end', { callId: next.call.id });
  await post('/messages', { content: '@assistant CR du dernier appel' });
  await waitMessage(/^Le dernier appel/);
  assert.equal(prompts.length, 4);

  const third = await (await post('/calls/start', { title: 'Revue finale' })).json() as { call: { id: number } };
  const thirdPath = '/calls/' + third.call.id + '/recording';
  const take = await (await post(thirdPath + '/start')).json() as { recordingId: string };
  for (const index of [0, 1]) {
    const put = await fetch(base + thirdPath + '/' + take.recordingId + '/segments/' + index,
      { method: 'PUT', headers: { ...auth, 'Content-Type': 'audio/wav' }, body: wav });
    assert.equal(put.status, 201);
  }
  await post('/calls/end', { callId: third.call.id });
  assert.equal((await post(thirdPath + '/' + take.recordingId + '/complete', { segments: 2 })).status, 201);
  const automatic = await waitMessage(/^📝 Compte rendu/);
  assert.equal(automatic.files[0].artifact, 'report');
  const all = await notifications();
  assert.equal(all.length, 2);
  assert.equal(all[0].result.id, automatic.files[0].id);
  assert.equal(await download(automatic.files[0].id), prefix
    + '0,0002 USD\n\n2 envois transcrits · 2 s d’audio cumulé · hors génération du compte rendu.\n');
  assert.ok(prompts.every(prompt => !prompt.includes('Coût STT')));
  assert.equal(prompts.length, 6);
  assert.doesNotMatch(prompts[4], /Étape 3/);
});
