import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { createServer as createProvider } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

test('le chat permet de reprendre la transcription et de lire le compte rendu jusqu’à la dernière ligne', async ({ page }) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-report-'));
  const password = 'password1234';
  const db = new DB(root);
  const user = db.createUser('Anne', hashPassword(password));
  const call = db.startCall(user.id, 'Point de suivi');
  const msg = db.insertMessage(user.id, 'Enregistrement du point de suivi');
  fs.mkdirSync(path.join(root, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(root, 'uploads', 'audio.webm'), 'audio test');
  db.insertFile(user.id, msg.id, 'audio.webm', 'video/webm', 10, 'audio.webm', call.id, null, 'recording');
  db.endCall(call.id);
  db.close();
  let stt = 0, llm = 0;
  const provider = createProvider(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url?.includes('transcriptions')) {
      stt++;
      if (stt === 1) { res.statusCode = 503; res.end('indisponible'); return; }
      res.end(JSON.stringify({ text: 'Anne présente les résultats de la semaine. La date de lancement est confirmée. Dernière décision de la réunion.'
        + (stt > 2 ? ' Le pipeline est prêt.' : ''), duration: 123 }));
    } else {
      llm++;
      const more = JSON.parse(body).messages.length === 1;
      res.end(JSON.stringify({ choices: [{ finish_reason: more ? 'length' : 'stop',
        message: { content: more ? '# Décision\nLa prochaine li' : 'vraison est validée.\n\nDernière ligne du rapport.' } }] }));
    }
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const url = 'http://127.0.0.1:' + (provider.address() as AddressInfo).port;
  const ctx = createServer(loadConfig({ JWT_SECRET: 'mock-e2e-report-token', FILE_STORAGE_MIN_FREE_MB: '0',
    LLM_BASE_URL: url, LLM_MODEL: 'mock', STT_BASE_URL: url }), root, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts: string[]) => ({ texts: texts.map(() => []), model_errors: [] }),
  }));
  try {
    await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    const login = await page.request.post(base + '/api/auth/login', { data: { name: 'Anne', password } });
    const { token } = await login.json();
    await page.addInitScript((value) => localStorage.setItem('chat.token', value), token);
    await page.goto(base);
    const transcribe = page.getByRole('button', { name: 'Transcrire', exact: true });
    await transcribe.click();
    await expect(page.getByText(/Échec de transcription.*503/)).toBeVisible();
    await transcribe.click();
    const transcript = page.getByRole('dialog', { name: 'Transcription' });
    await expect(transcript.getByText(/Dernière décision de la réunion/)).toBeVisible();
    await transcript.getByRole('button', { name: 'Fermer' }).click();
    await page.getByRole('button', { name: 'Générer le compte rendu' }).click();
    const reader = page.getByRole('dialog', { name: 'Compte rendu' });
    await expect(reader.getByText('La prochaine livraison est validée.')).toBeVisible();
    await expect(reader.getByText('Dernière ligne du rapport.')).toBeVisible();
    expect(stt).toBe(2);
    expect(llm).toBe(2);
    await reader.getByRole('button', { name: 'Fermer' }).click();
    await transcribe.click();
    await expect(transcript.getByText(/Transcription existante ouverte/)).toBeVisible();
    await transcript.getByRole('button', { name: 'Fermer' }).click();
    expect(stt).toBe(2);
    await page.getByRole('button', { name: 'Espace documentaire', exact: true }).click();
    await page.getByRole('button', { name: 'Actions du fichier audio.webm', exact: true }).click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('menuitem', { name: 'Retranscrire depuis l’audio' }).click();
    await expect(transcript.getByText(/Nouvelle transcription.*2 min 03 s/)).toBeVisible();
    await transcript.getByRole('textbox', { name: 'Rechercher dans la transcription' }).fill('PIPELINE');
    await expect(transcript.locator('mark')).toHaveText('pipeline');
    await transcript.getByRole('button', { name: 'Fin du texte' }).click();
    await transcript.getByRole('button', { name: 'Fermer' }).click();
    expect(stt).toBe(3);
    await expect(page.getByText('Format non pris en charge')).toHaveCount(0);
  } finally {
    await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('la progression suit les secondes traitées, même après un rechargement du salon', async ({ page }) => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  test.skip(spawnSync('ffmpeg', ['-version']).status !== 0, 'ffmpeg requis pour produire la piste de test');
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-progress-'));
  const password = 'password1234';
  const db = new DB(root);
  const user = db.createUser('Anne', hashPassword(password));
  const msg = db.insertMessage(user.id, 'Enregistrement du point de suivi');
  fs.mkdirSync(path.join(root, 'uploads'), { recursive: true });
  const input = path.join(root, 'uploads', 'audio.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=250', '-t', '90', '-c:a', 'libopus', input]);
  db.insertFile(user.id, msg.id, 'audio.webm', 'video/webm', fs.statSync(input).size, 'audio.webm');
  db.close();
  let requests = 0;
  let finish!: () => void;
  const gate = new Promise<void>((done) => { finish = done; });
  const provider = createProvider(async (req, res) => {
    for await (const _chunk of req) { /* lire tout le fichier */ }
    if (++requests === 2) await gate;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ text: 'Partie ' + requests }));
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const ctx = createServer(loadConfig({ JWT_SECRET: 'mock-e2e-progress', STT_CHUNK_MINUTES: '1', FILE_STORAGE_MIN_FREE_MB: '0',
    STT_BASE_URL: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port }), root);
  try {
    await new Promise<void>((done) => ctx.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    const login = await page.request.post(base + '/api/auth/login', { data: { name: 'Anne', password } });
    const { token } = await login.json();
    await page.addInitScript((value) => localStorage.setItem('chat.token', value), token);
    await page.goto(base);
    await page.getByRole('button', { name: 'Transcrire', exact: true }).click();
    const progress = page.getByRole('progressbar', { name: 'Transcription audio' });
    await expect(progress).toHaveAttribute('aria-valuenow', '66', { timeout: 15000 });
    await expect(progress).toHaveAttribute('aria-valuetext', /1\/2.*1 min 00 s.*1 min 30 s/);
    await page.reload();
    await expect(progress).toHaveAttribute('aria-valuenow', '66');
    await page.getByRole('button', { name: 'Espace documentaire', exact: true }).click();
    const inDrawer = page.getByRole('progressbar', { name: 'Transcription de audio.webm' });
    await expect(inDrawer).toHaveAttribute('aria-valuenow', '66');
    await page.getByRole('button', { name: 'Fermer l’espace documentaire' }).click();
    await page.getByRole('button', { name: 'Espace documentaire', exact: true }).click();
    await expect(inDrawer).toHaveAttribute('aria-valuenow', '66');
    await inDrawer.locator('..').screenshot({ path: test.info().outputPath('progression.png') });
    finish();
    await expect(inDrawer).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Détails de Transcription/ })).toBeVisible();
    expect(requests).toBe(2);
  } finally {
    finish();
    await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});
