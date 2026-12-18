import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createProvider } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

test('la cloche des deux participants suit un seul fichier, sa transcription et sa reprise en erreur', async ({ browser, page }, testInfo) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bell-'));
  const password = 'password1234';
  const db = new DB(root);
  for (const name of ['Anne', 'Paul']) db.createUser(name, hashPassword(password));
  db.close();
  const audio = path.join(root, 'appel.webm');
  // Comme la copie de secours, ce WebM en flux n’a pas de durée dans son en-tête.
  fs.writeFileSync(audio, execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=250', '-t', '90',
    '-c:a', 'libopus', '-b:a', '32k', '-f', 'webm', 'pipe:1']));
  let requests = 0;
  let finish!: () => void;
  let failure = false;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const provider = createProvider(async (req, res) => {
    for await (const _chunk of req) { /* lire les octets transmis */ }
    if (++requests === 2) await gate;
    if (failure) { res.statusCode = 503; res.end('détail confidentiel'); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ text: 'Passage ' + requests }));
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const ctx = createServer(loadConfig({ JWT_SECRET: 'mock-e2e-bell', STT_CHUNK_MINUTES: '1', FILE_STORAGE_MIN_FREE_MB: '0',
    STT_BASE_URL: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port }), root);
  const guest = await browser.newPage({ viewport: { width: 320, height: 720 } });
  try {
    await new Promise<void>(resolve => ctx.server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port;
    const bell = (tab: Page, count: number) => tab.getByRole('button',
      { name: count ? 'Notifications, ' + count + (count > 1 ? ' non lues' : ' non lue') : 'Notifications', exact: true });
    const drawer = (tab: Page) => tab.getByRole('dialog', { name: 'Notifications', exact: true });
    const login = async (tab: Page, name: string) => {
      const session = await tab.request.post(base + '/api/auth/login', { data: { name, password } });
      const { token } = await session.json();
      await tab.addInitScript(token => localStorage.setItem('chat.token', token), token);
      await tab.goto(base);
      await expect(bell(tab, 0)).toBeVisible();
      return { Authorization: 'Bearer ' + token };
    };
    const [headers] = await Promise.all([login(page, 'Anne'), login(guest, 'Paul')]);
    const upload = await page.request.post(base + '/api/files', {
      headers, multipart: { file: { name: 'appel.webm', mimeType: 'audio/webm', buffer: fs.readFileSync(audio) } },
    });
    expect(upload.status()).toBe(201);
    const { file } = await upload.json();
    for (const tab of [guest, page]) await expect(bell(tab, 1)).toBeVisible();
    await guest.reload();
    await bell(guest, 1).click();
    const row = drawer(guest).getByRole('article', { name: 'appel.webm' });
    await expect(row.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '66', { timeout: 15000 });
    await expect(row).toContainText('1/2 parties traitées');
    await expect(drawer(guest).getByRole('button', { name: 'Tout marquer comme lu' })).toBeDisabled();
    await drawer(guest).screenshot({ path: testInfo.outputPath('progression.png') });
    finish();
    await expect(row.getByText('Transcription terminée')).toBeVisible({ timeout: 12000 });
    await expect(row.getByRole('img', { name: 'Succès' })).toBeVisible();
    await expect(page.getByText('Transcription terminée', { exact: true })).toBeVisible();
    await expect(drawer(guest).getByRole('article')).toHaveCount(1);
    await row.getByRole('button', { name: 'Lire la transcription' }).click();
    await expect(guest.getByRole('dialog', { name: 'Transcription' })).toContainText('Passage 2');
    await guest.getByRole('button', { name: 'Fermer', exact: true }).click();
    await expect(bell(guest, 0)).toBeVisible();
    await expect(bell(page, 1)).toBeVisible();
    failure = true;
    const retry = await page.request.post(base + '/api/files/' + file.id + '/transcribe', { headers, data: { force: true } });
    expect(retry.status()).toBe(502);
    await expect(bell(guest, 1)).toBeVisible();
    await expect(guest.getByText('Échec de la transcription', { exact: true })).toBeVisible();
    await guest.getByRole('button', { name: "Appel d'équipe", exact: true }).click();
    await guest.getByRole('dialog').getByRole('button', { name: 'Notifications, 1 non lue' }).click();
    await expect(row.getByRole('img', { name: 'Échec' })).toBeVisible();
    await expect(drawer(guest)).not.toContainText('détail confidentiel');
    expect(await drawer(guest).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    await drawer(guest).screenshot({ path: testInfo.outputPath('erreur.png') });
    await drawer(guest).getByRole('button', { name: 'Tout marquer comme lu' }).click();
    await expect(drawer(guest).getByText('0 non lues')).toBeVisible();
    await guest.reload();
    await expect(bell(guest, 0)).toBeVisible();
    await expect(bell(page, 1)).toBeVisible();
    expect(requests).toBe(3);
  } finally { finish(); await guest.close(); await ctx.close(); provider.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
