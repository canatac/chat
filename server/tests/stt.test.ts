import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import {
  buildTranscriptionRequest,
  ffmpegAvailable,
  isAudioMime,
  parseTranscriptionVerboseJson,
  resolveSttBaseUrl,
  sttConfigured,
  toSttConfig,
  transcribeFile,
  type SttProgress,
} from '../src/llm/stt.js';

const cfg = loadConfig({ LLM_API_KEY: '', STT_API_KEY: '' });

test('sttConfigured est faux sans base URL ni clé', () => {
  assert.equal(sttConfigured(cfg), false);
});

test('sttConfigured réutilise LLM_API_KEY si STT_API_KEY absent', () => {
  const withLlmKey = loadConfig({ LLM_API_KEY: 'sk-llm', STT_API_KEY: '' });
  assert.equal(sttConfigured(withLlmKey), true);
});

test('buildTranscriptionRequest vise /audio/transcriptions du provider connu', () => {
  const stt = toSttConfig(loadConfig({ STT_PROVIDER: 'groq', STT_API_KEY: 'gsk-x', STT_MODEL: 'whisper-large-v3', STT_LANGUAGE: 'fr' }));
  const req = buildTranscriptionRequest(stt, 'appel.webm', 'audio/webm');
  assert.equal(req.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(req.headers.Authorization, 'Bearer gsk-x');
  assert.equal(req.model, 'whisper-large-v3');
  assert.equal(req.language, 'fr');
  assert.equal(req.filename, 'appel.webm');
});

test('STT_BASE_URL personnalisé (serveur Whisper local) prioritaire', () => {
  const stt = toSttConfig(loadConfig({ STT_PROVIDER: 'openai', STT_BASE_URL: 'http://127.0.0.1:9000/v1/', STT_API_KEY: '' }));
  assert.equal(resolveSttBaseUrl(stt), 'http://127.0.0.1:9000/v1');
  const req = buildTranscriptionRequest(stt, 'a.wav', 'audio/wav');
  assert.equal(req.url, 'http://127.0.0.1:9000/v1/audio/transcriptions');
  assert.equal(req.headers.Authorization, undefined);
});

test('provider inconnu sans base URL échoue', () => {
  const stt = toSttConfig(loadConfig({ STT_PROVIDER: 'inconnu', STT_API_KEY: '', STT_BASE_URL: '' }));
  assert.throws(() => resolveSttBaseUrl(stt), /STT_BASE_URL/);
});

test('buildTranscriptionRequest : response_format text par défaut, verbose_json si coût suivi', () => {
  const stt = toSttConfig(loadConfig({ STT_PROVIDER: 'openai', STT_API_KEY: 'k' }));
  assert.equal(buildTranscriptionRequest(stt, 'a.webm', 'audio/webm').responseFormat, 'text');
  assert.equal(buildTranscriptionRequest(stt, 'a.webm', 'audio/webm', true).responseFormat, 'verbose_json');
});

test('parseTranscriptionVerboseJson extrait texte et durée (billing à la minute)', () => {
  const r1 = parseTranscriptionVerboseJson({ text: 'bonjour', duration: 42.5 });
  assert.equal(r1.text, 'bonjour');
  assert.equal(r1.durationSeconds, 42.5);
  const r2 = parseTranscriptionVerboseJson({ text: 'salut', usage: { duration: 12 } });
  assert.equal(r2.durationSeconds, 12);
  const r3 = parseTranscriptionVerboseJson({ text: 'hey', usage: { seconds: 7 } });
  assert.equal(r3.durationSeconds, 7);
  assert.throws(() => parseTranscriptionVerboseJson({}), /invalide/);
  assert.throws(() => parseTranscriptionVerboseJson({ text: ' ' }), /invalide/);
  assert.equal(parseTranscriptionVerboseJson({ text: '', segments: [], duration: 60 }).text, '');
});

test('isAudioMime reconnaît les mime audio et extensions usuelles', () => {
  assert.equal(isAudioMime('audio/webm', 'appel.webm'), true);
  assert.equal(isAudioMime('audio/mpeg', 'x'), true);
  assert.equal(isAudioMime('application/octet-stream', 'note.mp3'), true);
  assert.equal(isAudioMime('application/octet-stream', 'rapport.pdf'), false);
  assert.equal(isAudioMime('text/plain', 'compte.txt'), false);
});

test('config Scaleway MaaS : base api.scaleway.ai + modèle whisper-large-v3', () => {
  const cfg2 = loadConfig({
    STT_PROVIDER: 'openai-compatible',
    STT_BASE_URL: 'https://api.scaleway.ai/v1',
    STT_API_KEY: 'SCWXXXXXXXX',
    STT_MODEL: 'whisper-large-v3',
    STT_LANGUAGE: 'fr',
    STT_COST_PER_AUDIO_MIN: '0.0032',
  });
  assert.equal(sttConfigured(cfg2), true);
  const req = buildTranscriptionRequest(toSttConfig(cfg2), 'appel.webm', 'audio/webm', true);
  assert.equal(req.url, 'https://api.scaleway.ai/v1/audio/transcriptions');
  assert.equal(req.headers.Authorization, 'Bearer SCWXXXXXXXX');
  assert.equal(req.model, 'whisper-large-v3');
  assert.equal(req.language, 'fr');
  assert.equal(req.responseFormat, 'verbose_json');
});

test('config : STT_MAX_FILE_MB=24 et STT_CHUNK_MINUTES=10 par défaut, surchargeables', () => {
  const c = loadConfig({});
  assert.equal(c.STT_MAX_FILE_MB, 24);
  assert.equal(c.STT_CHUNK_MINUTES, 10);
  const c2 = loadConfig({ STT_MAX_FILE_MB: '50', STT_CHUNK_MINUTES: '15' });
  assert.equal(c2.STT_MAX_FILE_MB, 50);
  assert.equal(c2.STT_CHUNK_MINUTES, 15);
});

async function withMockStt(
  handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, calls: { n: number }) => void,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const http = await import('node:http');
  const calls = { n: 0 };
  const srv = http.createServer((req, res) => {
    calls.n++;
    handler(req, res, calls);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  srv.unref();
  const port = (srv.address() as { port: number }).port;
  try {
    await fn(`http://127.0.0.1:${port}/v1`);
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
  return void calls;
}

function sttCfg(baseUrl: string, extra: Record<string, string> = {}) {
  return loadConfig({
    STT_PROVIDER: 'openai-compatible',
    STT_BASE_URL: baseUrl,
    STT_API_KEY: 'k',
    STT_MODEL: 'whisper-large-v3',
    STT_LANGUAGE: 'fr',
    STT_COST_PER_AUDIO_MIN: '0.0032',
    ...extra,
  });
}

test('transcribeFile : fichier sous la limite = 1 appel direct vers le STT (mock) + jalons start/done', async () => {
  let calls = 0;
  await withMockStt(
    (_req, res, c) => {
      calls = c.n;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: 'transcription de test', duration: 12 }));
    },
    async (baseUrl) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-'));
      try {
        const f = path.join(dir, 'note.webm');
        fs.writeFileSync(f, Buffer.alloc(1024, 1));
        const events: SttProgress[] = [];
        const r = await transcribeFile(sttCfg(baseUrl), f, 'note.webm', 'audio/webm', (p) => events.push(p));
        assert.equal(calls, 1);
        assert.equal(r.text, 'transcription de test');
        assert.equal(r.durationSeconds, 12);
        assert.equal(events[0]?.phase, 'start');
        assert.equal(events[events.length - 1]?.phase, 'done');
        assert.equal(events[events.length - 1]?.durationSeconds, 12);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test('transcribeFile : une erreur HTTP du STT est remontée explicitement (HTTP 401 + détail)', async () => {
  await withMockStt(
    (_req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
    },
    async (baseUrl) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-'));
      try {
        const f = path.join(dir, 'note.webm');
        fs.writeFileSync(f, Buffer.alloc(1024, 1));
        await assert.rejects(() => transcribeFile(sttCfg(baseUrl), f, 'note.webm', 'audio/webm'), /HTTP 401.*Invalid API key/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test('transcribeFile : gros fichier sans ffmpeg -> erreur explicite (pas de "non configuré" silencieux)', async (t) => {
  if (ffmpegAvailable()) return t.skip('ffmpeg présent : couvert par le test de découpage');
  await withMockStt(
    (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: 'x', duration: 1 }));
    },
    async (baseUrl) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-'));
      try {
        const f = path.join(dir, 'gros.m4a');
        fs.writeFileSync(f, Buffer.alloc(2 * 1024 * 1024, 1)); // 2 Mo > STT_MAX_FILE_MB=1
        await assert.rejects(
          () => transcribeFile(sttCfg(baseUrl, { STT_MAX_FILE_MB: '1' }), f, 'gros.m4a', 'audio/mp4'),
          /trop gros.*ffmpeg indisponible/,
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test('transcribeFile : gros fichier avec ffmpeg -> compression 16k mono puis 6 segments recousus avec jalons de progression', async (t) => {
  if (!ffmpegAvailable()) return t.skip('ffmpeg absent dans cet environnement');
  const { execFileSync } = await import('node:child_process');
  let calls = 0;
  await withMockStt(
    (_req, res, c) => {
      calls = c.n;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: `partie ${c.n}`, duration: c.n === 6 ? 55 : 60 }));
    },
    async (baseUrl) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-'));
      try {
        const wav = path.join(dir, 'long.wav');
        // Le bruit garde la version Opus au-dessus de 1 Mio. La durée laisse un dernier segment partiel.
        execFileSync('ffmpeg', [
          '-y', '-f', 'lavfi', '-i', 'anoisesrc=r=16000:color=pink:amplitude=0.45:seed=21', '-t', '355', wav,
        ], { stdio: 'ignore' });
        const events: SttProgress[] = [];
        const durations: (number | null | undefined)[] = [];
        const r = await transcribeFile(sttCfg(baseUrl, { STT_MAX_FILE_MB: '1', STT_CHUNK_MINUTES: '1' }), wav, 'long.wav',
          'audio/wav', p => events.push(p), 'file', () => result => durations.push(result?.durationSeconds));
        assert.deepEqual(durations, [60, 60, 60, 60, 60, 55]);
        assert.equal(calls, 6);
        assert.ok(r.text.includes('partie 1'));
        assert.ok(r.text.includes('partie 6'));
        assert.equal(r.durationSeconds, 355);
        assert.ok(events.some((e) => e.phase === 'prepare'));
        const segs = events.filter((e) => e.phase === 'segment');
        assert.deepEqual(segs.map((e) => e.segment), [1, 2, 3, 4, 5, 6]);
        assert.ok(segs.every((e) => e.totalSegments === 6));
        assert.equal(events[events.length - 1]?.phase, 'done');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test('STT tolère le texte malgré verbose_json, réessaie un format refusé et rejette une page HTML', async () => {
  await withMockStt((req, res, c) => {
    req.resume();
    if (c.n === 1) { res.writeHead(422); res.end('verbose_json unsupported'); }
    else if (c.n === 2) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('  Décision de fin.  '); }
    else { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>Erreur</html>'); }
  }, async (url) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-formats-'));
    try {
      const file = path.join(dir, 'test.m4a');
      fs.writeFileSync(file, 'fixture');
      const attempts: [number, boolean][] = [];
      const run = () => transcribeFile(sttCfg(url), file, 'test.m4a', 'audio/mp4', undefined, 'file',
        bytes => result => attempts.push([bytes, !!result]));
      assert.deepEqual(await run(), { text: 'Décision de fin.', durationSeconds: null });
      await assert.rejects(run, /invalide/);
      assert.deepEqual(attempts, [[7, false], [7, true], [7, false]]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

test('WebM léger sans durée, dernière partie courte, durée STT incomplète et nettoyage', { skip: !ffmpegAvailable() }, async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { FileResources } = await import('../src/documents/resources.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-stream-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'firefox.webm');
  const data = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=250', '-t', '123.5',
    '-c:a', 'libopus', '-b:a', '24k', '-f', 'webm', 'pipe:1']);
  fs.writeFileSync(file, data);
  let interrupted = false;
  await withMockStt((req, res, calls) => {
    req.resume();
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(interrupted ? { text: 'début', duration: 7 } : { text: 'extrait ' + calls.n }));
  }, async (base) => {
    const cfg = sttCfg(base, { STT_CHUNK_MINUTES: '1' });
    cfg.fileResources = new FileResources(dir, 5 * 1048576, 0);
    const run = () => transcribeFile(cfg, file, 'firefox.webm', 'video/webm');
    const result = await run();
    assert.match(result.text, /extrait 1[\s\S]+extrait 2[\s\S]+extrait 3$/);
    assert.ok(Math.abs(result.durationSeconds! - 123.5) < 0.02);
    interrupted = true;
    await assert.rejects(run, /incomplète.*partie 1/);
    assert.deepEqual(fs.readdirSync(dir), ['firefox.webm']);
    assert.throws(() => parseTranscriptionVerboseJson({ text: 'amorce', finish_reason: 'length' }), /tronquée/);
  });
});

test('WebM assemblé sans durée, horodatages répétés et fin courte, toutes les secondes sont transcrites', { skip: !ffmpegAvailable() }, async (t) => {
  const { execFileSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-timestamps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'secours.webm');
  const data = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=340:duration=66.375',
    '-af', 'asetpts=floor(PTS/4000)*4000', '-c:a', 'libopus', '-b:a', '32k', '-f', 'webm', 'pipe:1']);
  fs.writeFileSync(file, data);
  await withMockStt((req, res, calls) => {
    req.resume();
    res.end('passage ' + calls.n);
  }, async (base) => {
    const progress: SttProgress[] = [];
    const result = await transcribeFile(sttCfg(base, { STT_CHUNK_MINUTES: '1' }), file, 'secours.webm', 'audio/webm', p => progress.push(p));
    const processing = progress.find(p => p.phase === 'processing');
    assert.equal(processing?.totalSegments, 2);
    assert.ok(Math.abs(processing!.totalSeconds! - 66.375) < 0.1);
    assert.equal(result.text, 'passage 1\n\npassage 2');
    assert.ok(Math.abs(result.durationSeconds! - 66.375) < 0.02);
    assert.deepEqual(fs.readFileSync(file), data);
  });
});

test('une fin WebM prématurée signalée par le décodeur ne crée pas de transcription', { skip: !ffmpegAvailable() }, async (t) => {
  const { execFileSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-damaged-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'court.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=250', '-t', '75', '-c:a', 'libopus', file]);
  fs.truncateSync(file, Math.floor(fs.statSync(file).size / 2));
  let calls = 0;
  await withMockStt((req, res) => {
    req.resume(); calls++;
    res.end('résultat partiel');
  }, async (base) => {
    await assert.rejects(transcribeFile(sttCfg(base, { STT_CHUNK_MINUTES: '1' }), file, 'court.webm', 'video/webm'), /Décodage audio interrompu/);
  });
  assert.equal(calls, 0);
});
