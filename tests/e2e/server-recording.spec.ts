import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer as provider } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

async function join(page: Page, base: string, name: string, frequency: number) {
  page.on('pageerror', err => console.error(err.message));
  const { token } = await (await page.request.post(base + '/api/auth/login', { data: { name, password: 'motdepasse123' } })).json();
  await page.addInitScript(({ token, frequency }) => {
    localStorage.setItem('chat.token', token);
    const Native = RTCPeerConnection;
    window.RTCPeerConnection = class extends Native {
      constructor(config?: RTCConfiguration) { super({ ...config, iceServers: [] }); }
    };
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { value: async () => {
      const context = new AudioContext();
      await context.resume();
      const dest = context.createMediaStreamDestination(), tone = context.createOscillator(), gain = context.createGain();
      tone.frequency.value = frequency;
      gain.gain.value = 0.3;
      tone.connect(gain).connect(dest); tone.start();
      return dest.stream;
    } });
  }, { token, frequency });
  await page.goto(base);
  await page.locator('button:has(svg[data-testid="PhoneIcon"])').first().click();
  await page.getByRole('button', { name: name === 'Anne' ? "Démarrer l'appel" : "Rejoindre l'appel", exact: true }).click();
  await expect(page.locator('button:has(svg[data-testid="FiberManualRecordIcon"])')).toBeVisible({ timeout: 8000 });
}

function strength(pcm: Buffer, hz: number) {
  let x = 0, y = 0;
  for (let i = 0; i < pcm.length / 2; i++) {
    const sample = pcm.readInt16LE(2 * i) / 32768;
    const phase = i * 2 * Math.PI * hz / 16000;
    x += sample * Math.cos(phase);
    y += sample * Math.sin(phase);
  }
  return Math.hypot(x, y) * 4 / pcm.length;
}

test('REC serveur continue après la fermeture du premier navigateur, avec pistes séparées et arrêt par le second', async ({ browser }, testInfo) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rec-server-'));
  const db = new DB(dir);
  for (const name of ['Anne', 'Hugo']) db.createUser(name, hashPassword('motdepasse123'));
  db.close();
  let reportRequest = '';
  let sent = 0, bytes = 0;
  let answer!: () => void;
  const firstResponse = new Promise<void>(resolve => { answer = resolve; });
  const mock = provider(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    res.setHeader('content-type', 'application/json');
    if (!req.url?.includes('transcriptions')) {
      const prompt = data.toString();
      const notes = prompt.includes('contexteCompris');
      if (!notes) reportRequest = prompt;
      const content = notes ? JSON.stringify({ contexteCompris: true, synthese: 'Tests audio.', decisions: [],
        actions: [], question: null, commentaire: null }) : '# Compte rendu\n\nTest des deux micros.';
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
      return;
    }
    const wav = data.indexOf('RIFF');
    const samples = data.subarray(wav + 44, wav + 44 + data.readUInt32LE(wav + 40));
    sent++;
    if (sent === 1) await firstResponse;
    bytes += samples.length + 44;
    const text = strength(samples, 440) > strength(samples, 880) ? 'Fréquence basse' : 'Fréquence haute';
    res.end(JSON.stringify({ text }));
  });
  await new Promise<void>(ok => mock.listen(0, '127.0.0.1', ok));
  const url = 'http://127.0.0.1:' + (mock.address() as AddressInfo).port;
  const ctx = createServer(loadConfig({ JWT_SECRET: 'browser-rec-tests', FILE_STORAGE_MIN_FREE_MB: '0',
    CALL_SEGMENT_SECONDS: '5', STT_COST_PER_AUDIO_MIN: '0.0032', STT_BASE_URL: url, LLM_MODEL: 'mock', LLM_BASE_URL: url }), dir, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts: string[]) => ({ texts: texts.map(() => []), model_errors: [] }),
  }));
  const a = await browser.newPage(), b = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await new Promise<void>(ok => ctx.server.listen(0, '127.0.0.1', ok));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    await join(a, base, 'Anne', 440);
    await join(b, base, 'Hugo', 880);
    await a.locator('button:has(svg[data-testid="FiberManualRecordIcon"])').click();
    await expect(b.getByText('REC serveur · 2/2 micros')).toBeVisible({ timeout: 8500 });
    const monitor = b.getByRole('button', { name: /Suivi STT/ });
    await expect(monitor).toContainText('En attente du premier envoi');
    await expect(a.getByRole('button', { name: /Suivi STT/ })).toBeVisible();
    await expect(monitor).toContainText('1 en cours', { timeout: 12000 });
    await expect(monitor).toContainText('Estimation en attente');
    answer();
    const feed = b.getByRole('log', { name: 'Transcription de la réunion' });
    await expect(feed).toContainText('Anne Fréquence basse', { timeout: 12000 });
    await expect(feed).toContainText('Hugo Fréquence haute');
    await expect(monitor).toContainText('2 envois');
    await expect(monitor).toContainText(/0,000[0-9]+ USD/);
    await b.screenshot({ path: testInfo.outputPath('micros.png') });
    await monitor.click();
    const detail = b.getByRole('dialog', { name: 'Flux de transcription' });
    await expect(detail).toContainText('Anne');
    await expect(detail).toContainText('Hugo');
    await expect(detail).toContainText('2 sur 2 transcrits');
    await b.screenshot({ path: testInfo.outputPath('flux.png'), animations: 'disabled' });
    await detail.getByRole('button', { name: 'Fermer le suivi STT' }).click();
    await expect(detail).toBeHidden();
    await a.close();
    await b.getByRole('button', { name: 'Couper le micro', exact: true }).click({ timeout: 5000 });
    await expect(b.getByText(/micros · Muet/)).toBeVisible();
    // Laisser le serveur sceller une fenêtre contenant le silence, puis reprendre la parole.
    await expect.poll(() => ctx.db.recordingSegments.liveStats(1).segments, { timeout: 8000 }).toBeGreaterThanOrEqual(2);
    await b.getByRole('button', { name: 'Activer le micro', exact: true }).click();
    await expect(b.getByText('REC serveur · 1/1 micros')).toBeVisible({ timeout: 10000 });
    await expect.poll(() => ctx.db.recordingSegments.liveStats(1).transcribed, { timeout: 9000 }).toBeGreaterThanOrEqual(3);
    await b.locator('button:has(svg[data-testid="StopIcon"])').click();
    await expect.poll(() => ctx.db.listFiles(20).filter(f => f.call_id === 1).map(f => f.meeting_artifact), { timeout: 10000 })
      .toEqual(expect.arrayContaining(['recording', 'transcript', 'report']));
    expect(reportRequest).toContain('[Micro · Anne] Fréquence basse');
    expect(reportRequest).toContain('[Micro · Hugo] Fréquence haute');
    expect(reportRequest).toContain('engagement explicite');
    expect(reportRequest).not.toContain('Coût STT');
    const total = ctx.db.sttUsage.latest(1)!.total;
    expect(total.sent).toBe(sent);
    expect(total.bytes).toBe(bytes);
    expect(total.seconds).toBeCloseTo((bytes - 44 * sent) / 32000, 5);
    expect(total.costUsd).toBeCloseTo(total.seconds / 60 * 0.0032, 9);
    await expect(monitor).toContainText(total.costLabel);
    const report = ctx.db.listFiles(20).find(f => f.meeting_artifact === 'report')!;
    const markdown = fs.readFileSync(path.join(dir, 'uploads', report.path), 'utf8');
    expect(markdown).toContain('**Coût STT estimé de la prise** · ' + total.costLabel);
    await expect(b.getByRole('region', { name: 'Réunion en direct' })).toContainText(total.costLabel);
    const audio = ctx.db.callFiles(1).filter(f => f.meeting_artifact === 'recording');
    expect(audio).toHaveLength(1);
    expect(audio[0].name).toMatch(/\.webm$/);
    const file = path.join(dir, 'uploads', audio[0].path);
    const pcm = execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-xerror', '-i', file, '-ar', '16000', '-ac', '1', '-f', 's16le', '-']);
    const start = pcm.subarray(32000, 64000), end = pcm.subarray(-48000, -16000);
    expect(strength(start, 440)).toBeGreaterThan(0.08);
    expect(strength(start, 880)).toBeGreaterThan(0.08);
    const silence = pcm.subarray(8 * 32000, 9 * 32000);
    expect(strength(silence, 440)).toBeLessThan(0.01);
    expect(strength(silence, 880)).toBeLessThan(0.01);
    expect(strength(end, 440)).toBeLessThan(0.01);
    expect(strength(end, 880)).toBeGreaterThan(0.08);
    const transcript = ctx.db.callFiles(1).find(f => f.meeting_artifact === 'transcript')!;
    const text = fs.readFileSync(path.join(dir, 'uploads', transcript.path), 'utf8');
    expect(text).toContain('[Micro · Anne] Fréquence basse');
    expect(text).toContain('[Micro · Hugo] Fréquence haute');
    expect(text).not.toContain('[Micro · Hugo] Fréquence basse');
  } finally {
    answer();
    await a.close(); await b.close(); await ctx.close();
    mock.closeAllConnections(); mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
