import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let ctx: { close: () => Promise<void> }; let root: string; let base: string;
test.beforeAll(async () => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'call-audio-'));
  const seed = new DB(root); for (const name of ['Alice', 'Bob']) seed.createUser(name, hashPassword('password123')); seed.close();
  const runtime = createServer(loadConfig({ JWT_SECRET: 'browser-audio-tests', FILE_STORAGE_MIN_FREE_MB: '0' }), root);
  ctx = runtime; await new Promise<void>((resolve) => runtime.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(runtime.server.address() as { port: number }).port}`;
});
test.afterAll(async () => { await ctx?.close(); if (root) fs.rmSync(root, { recursive: true, force: true }); });
async function open(page: Page, name: string, deny = false) {
  page.on('pageerror', (error) => console.error(name, error.message));
  page.on('console', (message) => { if (message.type() === 'error') console.error(name, message.text()); });
  const login = await page.request.post(base + '/api/auth/login', { data: { name, password: 'password123' } });
  const { token } = await login.json();
  await page.addInitScript(({ token, frequency, deny }) => {
    localStorage.setItem('chat.token', token);
    const state = window as unknown as { deny: boolean; pcs: RTCPeerConnection[]; tones: AudioContext[] };
    state.deny = deny; state.pcs = []; state.tones = [];
    const Native = RTCPeerConnection;
    window.RTCPeerConnection = class extends Native { constructor(config?: RTCConfiguration) { super({ ...config, iceServers: [] }); state.pcs.push(this); } };
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext(); state.tones.push(context); await context.resume();
      const dest = context.createMediaStreamDestination(), tone = context.createOscillator(), gain = context.createGain();
      tone.frequency.value = frequency; gain.gain.value = 0.1; tone.connect(gain); gain.connect(dest); tone.start(); return dest.stream;
    };
    const nativePlay = HTMLMediaElement.prototype.play;
    const autoplay = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'autoplay')!;
    Object.defineProperty(HTMLMediaElement.prototype, 'autoplay', { ...autoplay, set(value) { autoplay.set!.call(this, this instanceof HTMLAudioElement && state.deny ? false : value); } });
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) { if (name.toLowerCase() === 'autoplay' && this instanceof HTMLAudioElement && state.deny) return; return setAttribute.call(this, name, value); };
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement && this.srcObject && state.deny) return Promise.reject(new DOMException('Autoplay refused for test', 'NotAllowedError'));
      return nativePlay.call(this);
    };
  }, { token, frequency: name === 'Alice' ? 440 : 880, deny });
  await page.goto(base); await expect(page.getByRole('button', { name: 'Compte de ' + name })).toBeVisible();
  await page.locator('button:has(svg[data-testid="PhoneIcon"])').first().click();
}
async function hasIncomingAudio(page: Page) {
  return page.evaluate(async () => {
    const state = window as unknown as { pcs: RTCPeerConnection[] };
    let bytes = 0;
    for (const pc of state.pcs) { const stats = await pc.getStats(); stats.forEach((s) => { if (s.type === 'inbound-rtp' && (s.kind === 'audio' || s.mediaType === 'audio')) bytes += Number(s.bytesReceived ?? 0); }); }
    const audio = document.querySelector('audio');
    return Boolean(bytes > 0 && audio && !audio.paused && !audio.muted && (audio.srcObject as MediaStream)?.getAudioTracks().length);
  });
}

test('appel réel à deux : audio reçu et lu dans les deux sens, y compris fenêtre d’appel fermée', async ({ browser }) => {
  const a = await browser.newContext(), b = await browser.newContext();
  try {
    const alice = await a.newPage(), bob = await b.newPage(); await open(alice, 'Alice');
    await alice.getByRole('button', { name: "Démarrer l'appel", exact: true }).click();
    await open(bob, 'Bob'); await bob.getByRole('button', { name: "Rejoindre l'appel", exact: true }).click();
    try { await expect.poll(() => hasIncomingAudio(alice)).toBe(true); await expect.poll(() => hasIncomingAudio(bob)).toBe(true); }
    catch (error) {
      for (const page of [alice, bob]) console.log(await page.evaluate(() => ({ pcs: (window as any).pcs.map((pc: RTCPeerConnection) => ({ connection: pc.connectionState, ice: pc.iceConnectionState, gathering: pc.iceGatheringState, localCandidates: pc.localDescription?.sdp.match(/a=candidate:/g)?.length ?? 0, remoteCandidates: pc.remoteDescription?.sdp.match(/a=candidate:/g)?.length ?? 0 })), audio: [...document.querySelectorAll('audio')].map((a) => ({ paused: a.paused, muted: a.muted, stream: Boolean(a.srcObject) })), contexts: (window as any).tones.map((c: AudioContext) => c.state) })));
      throw error;
    }
    await bob.getByRole('button', { name: 'Fermer', exact: true }).click(); await expect.poll(() => hasIncomingAudio(bob)).toBe(true);
    await alice.getByRole('button', { name: "Terminer l'appel", exact: true }).click();
  } finally { await a.close(); await b.close(); }
});
test('refus autoplay : le bouton reste disponible après échec puis relance vraiment la lecture', async ({ browser }) => {
  const a = await browser.newContext(), b = await browser.newContext();
  try {
    const alice = await a.newPage(), bob = await b.newPage(); await open(alice, 'Alice');
    await alice.getByRole('button', { name: "Démarrer l'appel", exact: true }).click();
    await open(bob, 'Bob', true); await bob.getByRole('button', { name: "Rejoindre l'appel", exact: true }).click();
    const activate = bob.getByRole('button', { name: 'Activer le son', exact: true }); await expect(activate).toBeVisible();
    await activate.click(); await expect(activate).toBeVisible();
    await bob.evaluate(() => { (window as unknown as { deny: boolean }).deny = false; }); await activate.click();
    await expect(activate).toHaveCount(0);
    await expect.poll(() => bob.locator('audio').evaluate((audio: HTMLAudioElement) => !audio.paused && !audio.muted && Boolean(audio.srcObject))).toBe(true);
    await alice.getByRole('button', { name: "Terminer l'appel", exact: true }).click();
  } finally { await a.close(); await b.close(); }
});
