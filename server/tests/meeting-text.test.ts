import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { DB } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { deriveDocument } from '../src/llm/derive.js';
import { IncompleteReport, meetingParts } from '../src/llm/meeting-text.js';
import type { ChatMessage } from '../src/llm/providers.js';
import { SecurityBlocked } from '../src/security/ai-guard.js';

async function fixture(t: TestContext, text: string, respond: (messages: ChatMessage[], index: number) => [string, string], anthropic = false) {
  const calls: ChatMessage[][] = [], reviews: ChatMessage[][] = [];
  const provider = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { messages } = JSON.parse(body);
    calls.push(messages);
    const [content, reason] = respond(messages, calls.length);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(anthropic ? { content: [{ type: 'text', text: content }], stop_reason: reason }
      : { choices: [{ message: { content }, finish_reason: reason }], usage: { prompt_tokens: 10, completion_tokens: 8 } }));
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-text-'));
  const db = new DB(uploadsDir);
  t.after(() => { provider.close(); db.close(); fs.rmSync(uploadsDir, { recursive: true, force: true }); });
  const userId = db.createUser('Anne', 'test').id;
  const call = db.startCall(userId, 'Présentation');
  const message = db.insertMessage(userId, 'Je confirme la décision écrite.');
  db.recordingSegments.linkMessage(call.id, message.id, 'answer');
  db.endCall(call.id);
  fs.writeFileSync(path.join(uploadsDir, 'test.txt'), text);
  const input = db.insertFile(userId, null, 'test.txt', 'text/plain', Buffer.byteLength(text), 'test.txt', call.id, null, 'transcript');
  const config = loadConfig({ JWT_SECRET: 'test-secret-transcripts', LLM_MODEL: 'mock', LLM_API_KEY: 'mock',
    LLM_PROVIDER: anthropic ? 'anthropic' : 'openai-compatible', LLM_BASE_URL: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port });
  config.reviewAI = async (messages) => { reviews.push(messages); return messages; };
  const generate = async () => {
    const report = await deriveDocument({ db, userId, uploadsDir, config }, input, 'cr');
    assert.equal(report.source_file_id, input.id);
    return fs.readFileSync(path.join(uploadsDir, report.path), 'utf8');
  };
  return { calls, reviews, generate, config, db };
}

test('la segmentation conserve chaque caractère aux frontières, même en UTF-16', () => {
  const source = 'x'.repeat(23999) + '🎤' + ' suite'.repeat(10000) + '\nDernière décision.';
  const chunks = meetingParts(source);
  assert.equal(chunks.join(''), source);
  assert.ok(chunks.every((c) => c.length <= 24000 && !/[\uD800-\uDBFF]$/.test(c)));
});

test('la synthèse couvre aussi le milieu et la fin au-delà de 60 000 caractères et conserve les réponses écrites', async (t) => {
  const source = 'ALPHA ' + 'point abordé. '.repeat(5100) + 'BRAVO ' + 'autre point. '.repeat(4400) + 'CHARLIE';
  const f = await fixture(t, source, ([message]) => {
    const found = message.content.match(/ALPHA|BRAVO|CHARLIE/g) ?? [];
    return [found.join(' ') || 'Pas de décision.', 'stop'];
  });
  assert.equal(await f.generate(), 'ALPHA BRAVO CHARLIE');
  assert.match(f.calls.at(-1)![0].content, /Je confirme la décision écrite/);
  assert.equal(f.calls.length, meetingParts(source).length + 1);
  assert.equal(f.reviews.length, f.calls.length);
  assert.equal(f.db.statsOverview().llmCalls, f.calls.length);
});

for (const anthropic of [false, true]) {
  test('reprend une réponse coupée et comptabilise chaque requête, ' + (anthropic ? 'Anthropic' : 'OpenAI compatible'), async (t) => {
    const f = await fixture(t, 'Les décisions sont consignées. '.repeat(8), (_messages, n) =>
      n === 1 ? ['# Décision\nLa prochaine li', anthropic ? 'max_tokens' : 'length'] : ['vraison aura lieu mardi.', anthropic ? 'end_turn' : 'stop'], anthropic);
    assert.equal(await f.generate(), '# Décision\nLa prochaine livraison aura lieu mardi.');
    assert.equal(f.calls[1][1].role, 'assistant');
    assert.match(f.calls[1][1].content, /prochaine li$/);
    assert.equal(f.reviews.length, 2);
    assert.equal(f.db.statsOverview().llmCalls, 2);
  });
}

test('les réponses interrompues à répétition ne produisent aucun fichier de compte rendu', async (t) => {
  const f = await fixture(t, 'Décisions de réunion. '.repeat(10), (_, n) => ['Texte partie ' + n, 'length']);
  await assert.rejects(f.generate(), IncompleteReport);
  assert.equal(f.calls.length, 4);
  assert.equal(f.db.listFiles(100).length, 1);
});

test('un blocage LinGuard à la reprise interrompt aussi la publication', async (t) => {
  const f = await fixture(t, 'Décisions de réunion. '.repeat(10), () => ['Contenu à compléter', 'length']);
  f.config.reviewAI = async (messages) => { if (messages.length > 1) throw new SecurityBlocked(); return messages; };
  await assert.rejects(f.generate(), SecurityBlocked);
  assert.equal(f.calls.length, 1);
  assert.equal(f.db.listFiles(100).length, 1);
});
