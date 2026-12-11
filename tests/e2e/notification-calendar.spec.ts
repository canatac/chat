import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('notification datée : confirmation, agenda, doublon, plusieurs propositions et retrait sur mobile', async ({ browser }) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-calendar-ui-'));
  const seed = new DB(dir);
  seed.createUser('Alice', hashPassword('password123')); seed.close();
  const ctx = createServer(loadConfig({ JWT_SECRET: 'notification-calendar-ui', ADMIN_NAMES: 'Alice', FILE_STORAGE_MIN_FREE_MB: '0' }), dir);
  await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (ctx.server.address() as { port: number }).port;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Europe/Paris' });
  try {
    const page = await context.newPage();
    const session = await (await page.request.post(base + '/api/auth/login', { data: { name: 'Alice', password: 'password123' } })).json();
    const headers = { Authorization: 'Bearer ' + session.token };
    const integration = await (await page.request.post(base + '/api/rooms/1/api-tokens', { headers, data: { name: 'LinkedInPosts' } })).json();
    const line = "[S2-5] Les données de santé — jeu. 17 déc. 2026, 08:00 (dans 6 j), en attente de validation 1/2 votes\nhttps://linkedin.example/#/post/4";
    async function notify(message: string, title = 'Post LinkedIn à valider') {
      const response = await page.request.post(base + '/api/v1/rooms/1/notifications', {
        headers: { Authorization: 'Bearer ' + integration.token }, data: { title, message, recipients: 'all' },
      });
      expect(response.status()).toBe(201);
      return (await response.json()).messageId as number;
    }
    async function items() {
      return (await (await page.request.get(base + '/api/calendar/items?from=1796083200000&until=1798761600000', { headers })).json()).items as { id: string; title: string; localStart: string }[];
    }
    await page.addInitScript((token) => localStorage.setItem('chat.token', token), session.token);
    await page.goto(base + '/?room=1');
    await expect(page.getByText('Connecté', { exact: true })).toBeVisible();
    const messageId = await notify(line);
    const button = (id: number) => page.locator('[data-message-id="' + id + '"]').getByRole('button', { name: 'Ajouter au calendrier', exact: true });
    await expect(button(messageId)).toBeVisible();
    expect(await items()).toHaveLength(0);
    await button(messageId).click();
    let dialog = page.getByRole('dialog', { name: 'Ajouter au calendrier', exact: true });
    await expect(dialog.getByRole('textbox', { name: 'Titre', exact: true })).toHaveValue('Les données de santé');
    await expect(dialog.getByLabel(/^Date et heure/)).toHaveValue('2026-12-17T08:00');
    await dialog.getByRole('textbox', { name: 'Titre', exact: true }).fill('Valider le post santé');
    await dialog.getByLabel(/^Date et heure/).fill('2026-12-16T18:00');
    await dialog.getByRole('button', { name: 'Ajouter au calendrier', exact: true }).click();
    await expect(dialog.getByText(/Ajouté à l’agenda du salon/)).toBeVisible();
    expect(await items()).toMatchObject([{ title: 'Valider le post santé', localStart: '2026-12-16T18:00' }]);
    await dialog.getByRole('button', { name: 'Voir dans l’agenda', exact: true }).click();
    let agenda = page.getByRole('dialog', { name: 'Agenda du salon', exact: true });
    await expect(agenda.getByText('Valider le post santé', { exact: true })).toBeVisible();
    await agenda.getByText('Valider le post santé', { exact: true }).click();
    let detail = page.getByRole('dialog', { name: 'Échéance ou événement', exact: true });
    await detail.getByRole('textbox', { name: 'Titre', exact: true }).fill('Relire le post santé');
    await detail.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(agenda.getByText('Relire le post santé', { exact: true })).toBeVisible();
    await agenda.getByRole('button', { name: 'Fermer l’agenda', exact: true }).click();

    await page.setViewportSize({ width: 320, height: 780 });
    const repeatId = await notify(line.replace('6 j', '5 j'), '1 post LinkedIn à valider sous 7 jours');
    await button(repeatId).click();
    dialog = page.getByRole('dialog', { name: 'Ajouter au calendrier', exact: true });
    await expect(dialog.getByText('Relire le post santé', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Ajouter au calendrier', exact: true })).toHaveCount(0);
    expect(await items()).toHaveLength(1);
    await dialog.getByRole('button', { name: 'Fermer', exact: true }).click();

    const multiId = await notify(line + '\n\nUn autre post — 18 décembre 2026 à 09h30\nhttps://linkedin.example/#/post/5', '2 posts à valider sous 7 jours');
    await button(multiId).click();
    dialog = page.getByRole('dialog', { name: 'Ajouter au calendrier', exact: true });
    await dialog.getByRole('combobox', { name: /^Date à ajouter/ }).click();
    await page.getByRole('option', { name: /Un autre post/ }).click();
    await expect(dialog.getByLabel(/^Date et heure/)).toHaveValue('2026-12-18T09:30');
    await dialog.getByRole('button', { name: 'Ajouter au calendrier', exact: true }).click();
    await expect(dialog.getByText(/Ajouté à l’agenda du salon/)).toBeVisible();
    expect(await items()).toHaveLength(2);
    const bounds = await dialog.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.width).toBeLessThanOrEqual(320);
    await page.screenshot({ path: process.env.CALENDAR_SCREENSHOT || '/tmp/chatroom-calendar-mobile.png', fullPage: true });
    await dialog.getByRole('button', { name: 'Voir dans l’agenda', exact: true }).click();
    agenda = page.getByRole('dialog', { name: 'Agenda du salon', exact: true });
    await agenda.getByText('Un autre post', { exact: true }).click();
    detail = page.getByRole('dialog', { name: 'Échéance ou événement', exact: true });
    await detail.getByRole('button', { name: 'Retirer de l’agenda', exact: true }).click();
    await detail.getByRole('button', { name: 'Confirmer le retrait', exact: true }).click();
    await expect(agenda.getByText('Un autre post', { exact: true })).toHaveCount(0);
    expect(await items()).toHaveLength(1);
  } finally {
    await context.close(); await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
