import { expect, test, type Page } from '@playwright/test';
import { createServer as provider } from 'node:http';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

async function open(page: Page, base: string, name: string) {
  const { token } = await (await page.request.post(base + '/api/auth/login', { data: { name, password: 'motdepasse123' } })).json();
  await page.addInitScript(({ token }) => {
    localStorage.setItem('chat.token', token);
    const Native = RTCPeerConnection;
    window.RTCPeerConnection = class extends Native {
      constructor(config?: RTCConfiguration) { super({ ...config, iceServers: [] }); }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext();
      await ctx.resume();
      const dest = ctx.createMediaStreamDestination(), tone = ctx.createOscillator();
      tone.connect(dest); tone.start();
      return dest.stream;
    };
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas');
      const stream = canvas.captureStream(5);
      canvas.getContext('2d')!.fillRect(0, 0, 100, 100);
      return stream;
    };
  }, { token });
  await page.goto(base);
  await page.locator('button:has(svg[data-testid="PhoneIcon"])').first().click();
  await page.getByRole('button', { name: name === 'Anne' ? "Démarrer l'appel" : "Rejoindre l'appel", exact: true }).click();
}

test('direct à deux, source, correction protégée, révision automatique et arrêt depuis le second navigateur', async ({ browser }, testInfo) => {
  test.setTimeout(85_000);
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-live-'));
  const db = new DB(dir);
  for (const name of ['Anne', 'Hugo']) db.createUser(name, hashPassword('motdepasse123'));
  db.close();
  let stt = 0, notes = 0;
  let finalPrompt = '';
  const mock = provider(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    res.setHeader('content-type', 'application/json');
    if (req.url?.includes('transcriptions')) {
      stt++;
      res.end(JSON.stringify({ text: stt === 1
        ? 'Nous proposons de déployer vendredi à quatorze heures. Hugo, peux-tu vérifier le pipeline avant cette mise en production ?'
        : 'Les tests finissent vendredi soir. Nous décidons de déployer lundi à dix heures.' }));
      return;
    }
    const prompt = Buffer.concat(body).toString();
    let content = '# Compte rendu\n\nMise en production lundi.';
    if (prompt.includes('contexteCompris')) {
      notes++;
      content = JSON.stringify({ contexteCompris: true, synthese: 'Le calendrier de livraison dépend des tests.',
        decisions: [{ texte: notes === 1 ? 'Livraison vendredi' : 'Livraison lundi', source: notes === 1 ? 's1' : 's2', confirme: notes > 1 }],
        actions: [{ action: 'Vérifier le pipeline', source: 's1', responsable: 'Hugo', echeance: 'Vendredi', confirme: true }],
        question: null, commentaire: null });
    } else finalPrompt = prompt;
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
  });
  await new Promise<void>(ok => mock.listen(0, '127.0.0.1', ok));
  const providerUrl = 'http://127.0.0.1:' + (mock.address() as AddressInfo).port;
  const ctx = createServer(loadConfig({ CALL_RECORDING_MODE: 'browser', JWT_SECRET: 'browser-live-tests', FILE_STORAGE_MIN_FREE_MB: '0',
    CALL_SEGMENT_SECONDS: '5', CALL_NOTES_SECONDS: '30', STT_BASE_URL: providerUrl, LLM_MODEL: 'mock',
    LLM_BASE_URL: providerUrl }), dir, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts: string[]) => ({ texts: texts.map(() => []), model_errors: [] }),
  }));
  const anne = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const hugo = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await new Promise<void>(ok => ctx.server.listen(0, '127.0.0.1', ok));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    await open(anne, base, 'Anne');
    await open(hugo, base, 'Hugo');
    const a = anne.getByRole('region', { name: 'Réunion en direct' });
    const b = hugo.getByRole('region', { name: 'Réunion en direct' });
    await anne.locator('button:has(svg[data-testid="FiberManualRecordIcon"])').click();
    await expect(a).toBeVisible();
    await expect(b.getByText('Livraison vendredi')).toBeVisible({ timeout: 18_000 });
    await expect(a.getByText(/Responsable à confirmer/)).toBeVisible();
    await b.locator('.live-item .live-source').first().click();
    await expect(b.locator('.selected')).toContainText('Nous proposons');
    await b.getByRole('button', { name: 'Corriger Vérifier le pipeline' }).click();
    await b.getByLabel('Correction', { exact: true }).fill('Relire le pipeline');
    await b.getByLabel('Échéance').fill('Lundi 9 h');
    await b.getByLabel('Je prends cette action').check();
    await b.getByRole('button', { name: 'Valider' }).click();
    await expect(a.getByText('Hugo · Lundi 9 h')).toBeVisible();
    await anne.screenshot({ path: testInfo.outputPath('desktop.png') });
    await hugo.setViewportSize({ width: 375, height: 730 });
    await b.getByRole('button', { name: /Compte rendu/ }).click();
    await expect(b.getByText('Relire le pipeline')).toBeVisible();
    await expect.poll(() => b.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const sttBar = hugo.getByRole('button', { name: /Suivi STT/ });
    await expect(sttBar).toContainText('Tarif non renseigné');
    await expect.poll(() => sttBar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await hugo.screenshot({ path: testInfo.outputPath('mobile.png') });
    await sttBar.click();
    const detail = hugo.getByRole('dialog', { name: 'Flux de transcription' });
    await expect(detail).toContainText('Audio mixé');
    await detail.getByRole('button', { name: 'Fermer le suivi STT' }).click();
    await b.getByRole('button', { name: 'Rétracter le direct' }).click();
    await hugo.setViewportSize({ width: 1280, height: 800 });
    await hugo.getByRole('button', { name: 'Partager mon écran' }).click();
    await hugo.getByRole('button', { name: 'Réunion en direct' }).click();
    await expect(b.getByText(/Nous proposons/)).toBeVisible();
    await expect(hugo.getByText('Vous partagez votre écran.')).toBeVisible();
    await hugo.getByRole('button', { name: "Arrêter le partage d'écran" }).click();
    await expect(a.getByText('Livraison lundi')).toBeVisible({ timeout: 44_000 });
    await expect(a.getByText('Relire le pipeline')).toBeVisible();
    await expect(a.getByText('Livraison vendredi')).toHaveCount(0);
    await hugo.locator('button:has(svg[data-testid="StopIcon"])').click();
    await expect.poll(() => ctx.db.listFiles(20).filter(f => f.call_id === 1).map(f => f.meeting_artifact), { timeout: 15_000 })
      .toEqual(expect.arrayContaining(['recording', 'transcript', 'report']));
    await expect(a.getByRole('heading', { name: 'Compte rendu', exact: true })).toBeVisible();
    await expect(a.getByText('Mise en production lundi.')).toBeVisible();
    await expect(a.getByRole('button', { name: 'Lire la transcription complète' })).toBeVisible();
    await expect(a).toContainText('Tarif non renseigné');
    expect(finalPrompt).toContain('Relire le pipeline');
    expect(notes).toBe(2);
    const audio = ctx.db.callFiles(1).find(f => f.meeting_artifact === 'recording')!;
    const parts = ctx.db.recordingSegments.list(ctx.db.getRecordingByFile(audio.id)!.id);
    expect(parts.length).toBeGreaterThan(6);
    expect(stt).toBe(parts.length);
    await anne.getByRole('button', { name: "Terminer l'appel", exact: true }).click();
    await expect(b).toHaveCount(0);
  } finally {
    await anne.close(); await hugo.close(); await ctx.close();
    mock.closeAllConnections(); mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
