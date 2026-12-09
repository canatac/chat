import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('API : un administrateur crée un token, une application notifie Bob et la révocation bloque son accès', async ({ browser }) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-token-ui-'));
  const seed = new DB(dir); for (const name of ['Alice', 'Bob']) seed.createUser(name, hashPassword('password123')); seed.close();
  const ctx = createServer(loadConfig({ JWT_SECRET: 'token-ui-tests', ADMIN_NAMES: 'Alice', FILE_STORAGE_MIN_FREE_MB: '0' }), dir);
  await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(ctx.server.address() as { port: number }).port}`;
  const a = await browser.newContext(), b = await browser.newContext();
  try {
    const alice = await a.newPage(), bob = await b.newPage(); let bobId = 0;
    for (const [page, name] of [[alice, 'Alice'], [bob, 'Bob']] as const) {
      const login = await page.request.post(base + '/api/auth/login', { data: { name, password: 'password123' } }); const session = await login.json();
      if (name === 'Bob') bobId = session.user.id;
      await page.addInitScript((token) => localStorage.setItem('chat.token', token), session.token);
      await page.goto(base + '/?room=1'); await expect(page.getByRole('status').filter({ hasText: 'Connecté' })).toBeVisible();
    }
    await alice.getByRole('button', { name: 'Compte de Alice', exact: true }).click(); await alice.getByRole('menuitem', { name: 'Administration', exact: true }).click();
    await alice.getByRole('textbox', { name: 'Nom de l’application cliente', exact: true }).fill('Client de recette');
    await alice.getByRole('button', { name: 'Créer un access token', exact: true }).click();
    const secret = alice.getByRole('textbox', { name: 'Access token créé', exact: true }); await expect(secret).toBeVisible(); const token = await secret.inputValue();
    const response = await alice.request.post(base + '/api/v1/rooms/1/notifications', { headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': 'browser-event-1' }, data: { title: 'Rapport disponible', message: 'Traitement de recette terminé.', recipients: [bobId] } });
    expect(response.status()).toBe(201);
    await expect(bob.getByRole('button', { name: /Notifications.*1/ })).toBeVisible();
    await alice.getByRole('button', { name: 'Révoquer', exact: true }).click(); await alice.getByRole('button', { name: 'Confirmer la révocation', exact: true }).click();
    await expect(alice.getByText('Révoqué', { exact: true })).toBeVisible(); await expect(secret).toHaveCount(0);
    const rejected = await alice.request.get(base + '/api/v1/rooms/1/members', { headers: { Authorization: 'Bearer ' + token } }); expect(rejected.status()).toBe(401);
  } finally { await a.close(); await b.close(); await ctx.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
