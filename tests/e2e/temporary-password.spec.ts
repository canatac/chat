import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function login(page: Page, base: string, name: string, password: string) {
  await page.goto(base);
  await page.getByLabel('E-mail ou identifiant').fill(name);
  await page.getByLabel('Mot de passe', { exact: false }).fill(password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
}

test('un administrateur remet un mot de passe temporaire, sans perdre le compte ni ouvrir le chat avant le changement', async ({ browser, page }) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temporary-password-ui-'));
  const originalPassword = 'mot-de-passe-initial-test';
  const personalPassword = 'mot-de-passe-personnel-test';
  const seed = new DB(dir);
  seed.createUser('Alice', hashPassword(originalPassword));
  const bob = seed.createUser('Bob', hashPassword(originalPassword));
  seed.insertMessage(bob.id, 'Message de Bob à conserver'); seed.close();
  const ctx = createServer(loadConfig({ JWT_SECRET: 'temporary-password-ui-tests', ADMIN_NAMES: 'Alice', FILE_STORAGE_MIN_FREE_MB: '0' }), dir);
  const memberContext = await browser.newContext({ viewport: { width: 320, height: 780 }, timezoneId: 'Europe/Paris' });
  const member = await memberContext.newPage();
  try {
    await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + (ctx.server.address() as { port: number }).port;
    await page.setViewportSize({ width: 320, height: 780 });
    await login(page, base, 'Alice', originalPassword);
    await expect(page.getByText('Connecté', { exact: true })).toBeVisible();
    await login(member, base, 'Bob', originalPassword);
    await expect(member.getByText('Connecté', { exact: true })).toBeVisible();
    const oldToken = await member.evaluate(() => localStorage.getItem('chat.token'));
    await page.getByRole('button', { name: 'Compte de Alice', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Administration', exact: true }).click();
    const admin = page.getByRole('dialog', { name: 'Administration' });
    await admin.getByRole('button', { name: 'Réinitialiser le mot de passe de Bob', exact: true }).click();
    const reset = page.getByRole('dialog', { name: 'Réinitialiser le mot de passe', exact: true });
    await expect(reset.getByText(/valable 24 heures/)).toBeVisible();
    await expect(reset.getByText(/sessions actuelles seront fermées/)).toBeVisible();
    await reset.getByRole('button', { name: 'Générer le mot de passe temporaire', exact: true }).click();
    const temporaryPassword = await reset.getByRole('textbox', { name: 'Mot de passe temporaire', exact: true }).inputValue();
    expect(temporaryPassword).toMatch(/^[A-Za-z0-9_-]{24}$/);
    await expect(reset.getByRole('textbox', { name: 'Identifiant de connexion', exact: true })).toHaveValue('Bob');
    expect(await reset.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await reset.getByRole('button', { name: 'Fermer', exact: true }).click();
    await expect(reset).toHaveCount(0);
    await expect(admin.getByText('Changement de mot de passe en attente', { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Mot de passe temporaire', exact: true })).toHaveCount(0);

    await expect(member.getByRole('tab', { name: 'Connexion', exact: true })).toBeVisible();
    expect(await member.evaluate(() => localStorage.getItem('chat.token'))).toBeNull();
    expect((await page.request.get(base + '/api/me', { headers: { Authorization: 'Bearer ' + oldToken } })).status()).toBe(401);
    const challengeResponse = member.waitForResponse((response) => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST');
    await member.getByLabel('E-mail ou identifiant').fill('Bob');
    await member.getByLabel('Mot de passe').fill(temporaryPassword);
    await member.getByRole('button', { name: 'Se connecter', exact: true }).click();
    const challenge = await (await challengeResponse).json();
    expect(challenge.passwordChangeRequired).toBe(true);
    expect(challenge.token).toBeUndefined();
    await expect(member.getByRole('heading', { name: 'Choisissez votre mot de passe', exact: true })).toBeVisible();
    await expect(member.getByRole('log', { name: 'Messages', exact: true })).toHaveCount(0);
    expect(await member.evaluate(() => localStorage.getItem('chat.token'))).toBeNull();
    expect((await member.request.get(base + '/api/messages', { headers: { Authorization: 'Bearer ' + challenge.changeToken } })).status()).toBe(401);
    await member.getByLabel(/^Nouveau mot de passe/).fill(personalPassword);
    await member.getByLabel(/^Confirmer le nouveau mot de passe/).fill('autre-mot-de-passe');
    await expect(member.getByText('Les deux mots de passe doivent correspondre.', { exact: true })).toBeVisible();
    await expect(member.getByRole('button', { name: 'Enregistrer mon mot de passe', exact: true })).toBeDisabled();
    await member.getByLabel(/^Confirmer le nouveau mot de passe/).fill(personalPassword);
    expect(await member.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await member.getByRole('button', { name: 'Enregistrer mon mot de passe', exact: true }).click();
    await expect(member.getByText('Mot de passe enregistré. Connectez-vous avec votre nouveau mot de passe.', { exact: true })).toBeVisible();
    expect(await member.evaluate(() => localStorage.getItem('chat.token'))).toBeNull();
    expect((await member.request.post(base + '/api/auth/login', { data: { name: 'Bob', password: temporaryPassword } })).status()).toBe(401);
    await member.getByLabel('Mot de passe').fill(personalPassword);
    await member.getByRole('button', { name: 'Se connecter', exact: true }).click();
    await expect(member.getByRole('button', { name: 'Compte de Bob', exact: true })).toBeVisible();
    await expect(member.getByRole('log', { name: 'Messages', exact: true }).getByText('Message de Bob à conserver', { exact: true })).toBeVisible();
    const token = await member.evaluate(() => localStorage.getItem('chat.token'));
    const session = await (await member.request.get(base + '/api/me', { headers: { Authorization: 'Bearer ' + token } })).json();
    expect(session.user.id).toBe(bob.id);
    await admin.getByRole('button', { name: 'Actualiser les membres', exact: true }).click();
    await expect(admin.getByText('Changement de mot de passe en attente', { exact: true })).toHaveCount(0);
  } finally {
    await memberContext.close(); await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
