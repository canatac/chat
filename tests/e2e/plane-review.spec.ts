import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const prototype = path.resolve('docs/prototypes/CHAT-PLANE-001.html');

async function loadMembers(page: Page, roomId: number, members: { id: number; name: string }[]) {
  await page.locator('#membersBtn').click();
  await page.locator('#rosterFile').setInputFiles({
    name: 'salon.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ roomId, members })),
  });
  await page.locator('#submitBtn').click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
}

test('Maquette Plane hors ligne — distinguer deux homonymes et isoler les salons', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const calls: string[] = [];
  page.on('request', request => { if (!request.url().startsWith('file:')) calls.push(request.url()); });
  await page.goto(pathToFileURL(prototype).href);
  await loadMembers(page, 3, [{ id: 1, name: 'Lou' }, { id: 8, name: 'Lou' }]);
  await expect(page.locator('#owner0')).toHaveValue('');
  await expect(page.locator('#owner1 option')).toHaveText(['Non attribué', 'Lou · #1', 'Lou · #8']);
  await page.locator('#owner1').selectOption('8');
  await page.locator('#dest1').selectOption('todo');
  await page.getByRole('button', { name: 'Modifier l’action 2' }).click();
  await expect(page.locator('#owner')).toHaveValue('8');
  await page.locator('#submitBtn').click();
  await page.locator('#review').click();
  await expect(page.locator('#modalBody')).toContainText('Lou · #8 · 1 action');
  await page.locator('#dismiss').click();
  await loadMembers(page, 3, [{ id: 8, name: 'Louise' }]);
  await expect(page.locator('#owner1')).toHaveValue('8');
  await expect(page.locator('#owner1 option:checked')).toHaveText('Louise');
  await loadMembers(page, 4, [{ id: 8, name: 'Nina' }]);
  await expect(page.locator('#owner1')).toHaveValue('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(calls).toEqual([]);
});

test('Maquette Plane connectée — un membre hors ligne reste attribuable, une révocation bloque le lot', async ({ page }) => {
  const { createServer } = await import('../../server/dist/app.js');
  const { loadConfig } = await import('../../server/dist/config.js');
  const { DB } = await import('../../server/dist/db.js');
  const { hashPassword } = await import('../../server/dist/auth.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plane-directory-'));
  const password = 'plane-demo-test-password';
  const seed = new DB(dir);
  for (const name of ['Alice', 'Bob']) seed.createUser(name, hashPassword(password));
  seed.close();
  const ctx = createServer(loadConfig({ JWT_SECRET: 'demo-plane-secret', ADMIN_NAMES: 'Alice', FILE_STORAGE_MIN_FREE_MB: '0' }), dir);
  await new Promise<void>(resolve => ctx.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (ctx.server.address() as { port: number }).port;
  try {
    const auth = await page.request.post(origin + '/api/auth/login', { data: { name: 'Alice', password } });
    expect(auth.ok()).toBe(true);
    const { token } = await auth.json();
    const headers = { Authorization: 'Bearer ' + token };
    await page.addInitScript(value => localStorage.setItem('chat.token', value), token);
    // Seule la page statique est fournie au navigateur. /api/users passe par le vrai serveur de test.
    await page.route('**/reunion-plane.html?*', route => route.fulfill({ path: prototype, contentType: 'text/html; charset=utf-8' }));
    await page.goto(origin + '/reunion-plane.html?room=1');
    await expect(page.locator('#owner1 option')).toHaveText(['Non attribué', 'Alice', 'Bob']);
    const bob = await page.locator('#owner1 option', { hasText: 'Bob' }).getAttribute('value');
    await page.locator('#owner1').selectOption(bob!);
    await page.locator('#dest1').selectOption('todo');
    await page.locator('#review').click();
    await expect(page.locator('#modalBody')).toContainText('Bob · 1 action');
    await page.locator('#accepted').check();
    const removed = await page.request.delete(origin + '/api/rooms/1/members/' + bob, { headers });
    expect(removed.ok()).toBe(true);
    await page.locator('#submitBtn').click();
    await expect(page.locator('#rosterNote')).toContainText('retiré');
    await expect(page.locator('#owner1')).toHaveValue('missing');
    await expect(page.locator('#owner1 option')).toHaveText(['À réattribuer', 'Non attribué', 'Alice']);
    await page.locator('#owner1').selectOption({ label: 'Alice' });
    await page.locator('#review').click();
    await expect(page.locator('#modalBody')).toContainText('Alice · 1 action');
    await page.locator('#accepted').check();
    await page.locator('#submitBtn').click();
    await expect(page.locator('.receipt').nth(1)).toContainText('Alice');
    await page.goto(origin + '/reunion-plane.html?room=999');
    await expect(page.locator('#rosterNote')).toContainText('Impossible');
    await expect(page.locator('#owner1')).toHaveCount(0);
    await expect(page.locator('#example')).toHaveCount(0);
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Maquette Plane — retenir les humains du salon et fermer la revue si la session expire', async ({ page }) => {
  const origin = 'http://chatroom.test';
  await page.addInitScript(() => localStorage.setItem('chat.token', 'demo-session'));
  await page.route(origin + '/reunion-plane.html?*', route => route.fulfill({ path: prototype, contentType: 'text/html; charset=utf-8' }));
  let expired = false;
  await page.route(origin + '/api/users', async route => {
    const req = route.request();
    expect(req.method()).toBe('GET');
    expect(req.headers()['x-chat-room']).toBe('3');
    if (expired) return route.fulfill({ status: 401 });
    await route.fulfill({ json: { users: [
      { id: 21, name: 'Sacha', isBot: false, online: false, mentionable: true },
      { id: 22, name: 'Visiteur', isBot: false, online: true, mentionable: false, role: 'superadmin' },
      { id: 23, name: 'Assistant', isBot: true, online: true, mentionable: true },
      { id: 24, name: 'Retiré', isBot: false, mentionable: true, removed_at: 4000 },
    ] } });
  });
  await page.goto(origin + '/reunion-plane.html?room=3');
  await expect(page.locator('#owner0 option')).toHaveText(['Non attribué', 'Sacha']);
  await page.locator('#owner0').selectOption('21');
  await page.locator('#review').click();
  await expect(page.getByRole('dialog')).toContainText('Sacha');
  await page.locator('#accepted').check();
  expired = true;
  await page.locator('#submitBtn').click();
  await expect(page.locator('#rosterNote')).toContainText('Impossible');
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.locator('#content')).toBeEmpty();
  await expect(page.locator('#modalBody')).toBeEmpty();
});
