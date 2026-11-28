import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { zip } from '../../server/tests/helpers/zip-fixture';

const password = 'miniapps-e2e-password';

async function fixture() {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'miniapps-e2e-'));
  const seed = new DB(root); for (const name of ['Alice', 'Bob']) seed.createUser(name, hashPassword(password)); seed.close();
  const ctx = createServer(loadConfig({ JWT_SECRET: 'miniapps-e2e-test-secret', ADMIN_NAMES: 'Alice', FILE_STORAGE_MIN_FREE_MB: '0' }), root, () => ({
    health: async () => ({ status: 'ok', agent: 'linguard', version: 'test', api: 'v1' }),
    analyze: async (texts) => ({ texts: texts.map(() => []), model_errors: [] }),
  }));
  await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(ctx.server.address() as AddressInfo).port}`;
  const login = async (name: string) => {
    const response = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, password }) });
    expect(response.status).toBe(200); return (await response.json()).token as string;
  };
  const alice = await login('Alice'), bob = await login('Bob');
  return { base, alice, bob, create: async (definition: unknown) => {
    const response = await fetch(base + '/api/mini-apps', { method: 'POST', headers: { Authorization: 'Bearer ' + alice, 'Content-Type': 'application/json' }, body: JSON.stringify({ definition, ttlHours: 24 }) });
    expect(response.status).toBe(201); return (await response.json()).app.id as string;
  }, close: async () => { await ctx.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}
async function open(page: Page, base: string, token: string, id: string) {
  await page.addInitScript((value) => localStorage.setItem('chat.token', value), token);
  await page.goto(`${base}/?room=1&miniapp=${id}`);
  await expect(page.getByRole('dialog')).toBeVisible();
}

for (const width of [360, 1440]) test(`site temporaire isolé, lien et suppression à ${width}px`, async ({ browser }) => {
  const f = await fixture(); const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    const id = await f.create({ kind: 'site', title: 'Projet Atlas', description: 'Page provisoire', sections: [{ heading: 'Notre objectif', body: '<script>window.pwn = true</script>' }] });
    const page = await context.newPage(); await open(page, f.base, f.alice, id);
    const frame = page.locator('iframe[title="Site temporaire : Projet Atlas"]');
    await expect(frame).toBeVisible(); await expect(frame).not.toHaveAttribute('sandbox', /allow-scripts|allow-same-origin/);
    await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Notre objectif' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await expect(page.getByRole('textbox', { name: 'Lien réservé aux membres du salon' })).toHaveValue(new RegExp('miniapp=' + id));
    await page.getByRole('button', { name: 'Supprimer l’app', exact: true }).click();
    await page.getByRole('button', { name: 'Confirmer la suppression' }).click();
    await expect(page.getByText('Contenu et réponses effacés.', { exact: true })).toBeVisible();
  } finally { await context.close(); await f.close(); }
});

test('deux membres répondent puis le créateur retient un créneau', async ({ browser }) => {
  const f = await fixture(); const a = await browser.newContext(), b = await browser.newContext();
  try {
    const id = await f.create({ kind: 'availability', title: 'Notre appel', timeZone: 'Europe/Paris', slots: [{ localStart: '2026-12-07T10:00', durationMinutes: 30 }, { localStart: '2026-12-08T14:00', durationMinutes: 30 }] });
    const alice = await a.newPage(), bob = await b.newPage(); await open(alice, f.base, f.alice, id); await open(bob, f.base, f.bob, id);
    for (const page of [alice, bob]) {
      const groups = page.getByRole('radiogroup'); await expect(groups).toHaveCount(2);
      await groups.nth(0).getByRole('radio', { name: 'Oui', exact: true }).check();
      await groups.nth(1).getByRole('radio', { name: 'Peut-être', exact: true }).check();
      await page.getByRole('button', { name: 'Enregistrer mes disponibilités', exact: true }).click();
      await expect(page.getByText('Disponibilités enregistrées.', { exact: true })).toBeVisible();
    }
    await expect(alice.getByText(/2 oui sur 2 réponse/)).toBeVisible();
    await alice.getByRole('button', { name: 'Retenir ce créneau', exact: true }).first().click();
    await expect(alice.getByRole('button', { name: 'Préparer l’appel dans l’agenda', exact: true })).toBeVisible();
    await expect(bob.getByRole('button', { name: 'Mettre à jour mes disponibilités', exact: true })).toBeDisabled();
  } finally { await a.close(); await b.close(); await f.close(); }
});

for (const width of [360, 1440]) test(`site ZIP : import, modules, isolation du chat et arrêt du serveur à ${width}px`, async ({ browser }) => {
  const f = await fixture(); const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    const page = await context.newPage(); await page.addInitScript((value) => localStorage.setItem('chat.token', value), f.alice);
    await page.goto(f.base + '/?room=1');
    await expect(page.getByRole('button', { name: 'Compte de Alice', exact: true })).toBeVisible();
    // The header button is desktop-only; its mobile equivalent is in the account menu.
    const launcher = page.getByRole('button', { name: 'Mini-apps temporaires', exact: true });
    if (await launcher.isVisible()) await launcher.click();
    else { await page.getByRole('button', { name: 'Compte de Alice', exact: true }).click(); await page.getByRole('menuitem', { name: /Mini-apps/ }).click(); }
    await page.getByLabel('Site web ZIP').setInputFiles({ name: 'demo.zip', mimeType: 'application/zip', buffer: zip([
      { name: 'dist/index.html', text: '<!doctype html><link rel="stylesheet" href="/assets/app.css"><h1>Chargement</h1><button id="count">0</button><script type="module" src="/assets/app.js"></script>' },
      { name: 'dist/assets/app.css', text: 'body { background: #eee; } h1 { color: rgb(0,128,0); }' },
      { name: 'dist/assets/app.js', text: "import { title } from './chunk.js';document.querySelector('h1').textContent=title;let n=0;document.querySelector('#count').onclick=e=>e.target.textContent=String(++n);try{localStorage.getItem('chat.token');document.body.dataset.storage='accessible'}catch{document.body.dataset.storage='isolated'}try{parent.document.body;document.body.dataset.parent='accessible'}catch{document.body.dataset.parent='isolated'}" },
      { name: 'dist/assets/chunk.js', text: "export const title='Modules prêts';" },
    ]) });
    await page.getByRole('button', { name: 'Importer le site', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Démarrer le serveur de test', exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: /Activer le JavaScript/ }).check();
    await page.getByRole('button', { name: 'Démarrer le serveur de test', exact: true }).click();
    const preview = page.frameLocator('iframe[title="Site ZIP : demo"]');
    await expect(preview.getByRole('heading', { name: 'Modules prêts' })).toBeVisible();
    await expect(preview.getByRole('heading')).toHaveCSS('color', 'rgb(0, 128, 0)');
    await preview.getByRole('button', { name: '0', exact: true }).click(); await expect(preview.getByRole('button', { name: '1', exact: true })).toBeVisible();
    await expect(preview.locator('body')).toHaveAttribute('data-storage', 'isolated'); await expect(preview.locator('body')).toHaveAttribute('data-parent', 'isolated');
    await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const temporary = await page.getByRole('textbox', { name: 'URL temporaire de test', exact: true }).inputValue();
    await page.getByRole('button', { name: 'Arrêter le serveur de test', exact: true }).click();
    await expect(page.locator('iframe')).toHaveCount(0); expect((await page.request.get(temporary)).status()).toBe(410);
    await page.getByRole('button', { name: 'Démarrer le serveur de test', exact: true }).click();
    await page.getByRole('button', { name: 'Fermer les mini-apps', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally { await context.close(); await f.close(); }
});
