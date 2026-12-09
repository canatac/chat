import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zip, type File } from './helpers/zip-fixture.js';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DB } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { MiniAppStore, ZIP_SITE_LIMITS } from '../src/miniapps/store.js';
import { ZipSiteImporter } from '../src/miniapps/zip-import.js';
import { ZipSitePreview, PREVIEW_TTL_MS } from '../src/miniapps/zip-preview.js';
import { FileResources } from '../src/documents/resources.js';
import { MiniAppError, normalizeDefinition } from '../src/miniapps/schema.js';

const files: File[] = [
  { name: 'dist/index.html', text: '<!doctype html><html><head><base href="https://bad.test/"><link rel="stylesheet" href="/assets/site.css" integrity="old-hash"></head><body><h1>Site ZIP</h1><img src="/assets/pixel.svg"><script type="module" src="/assets/site.js"></script></body></html>' },
  { name: 'dist/assets/site.css', text: 'body{background:url("/assets/pixel.svg")} @import "/assets/other.css";' },
  { name: 'dist/assets/other.css', text: 'h1{color:green}' },
  { name: 'dist/assets/site.js', text: "import './module.js'; document.querySelector('h1').textContent='Module chargé';" },
  { name: 'dist/assets/module.js', text: 'export const value=1;' },
  { name: 'dist/assets/pixel.svg', text: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>' },
  { name: 'dist/about/index.html', text: '<h1>About</h1><img src="person.svg">' },
  { name: 'dist/about/person.svg', text: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
];
async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-zip-'));
  const seed = new DB(root); for (const name of ['Alice', 'Bob', 'Admin']) seed.createUser(name, hashPassword('password123')); seed.close();
  const ctx = createServer(loadConfig({ JWT_SECRET: 'zip-tests-secret', ADMIN_NAMES: 'Admin', FILE_STORAGE_MIN_FREE_MB: '0' }), root);
  await new Promise<void>((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await ctx.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(ctx.server.address() as { port: number }).port}`;
  const call = (route: string, token = '', body?: unknown, method = body === undefined ? 'GET' : 'POST') => fetch(base + '/api' + route, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = async (name: string) => { const r = await call('/auth/login', '', { name, password: 'password123' }); assert.equal(r.status, 200); return r.json() as Promise<{ token: string; user: { id: number } }>; };
  const alice = await login('Alice'), bob = await login('Bob'), admin = await login('Admin');
  const upload = (content = zip(files), token = alice.token, filename = 'Projet.zip') => {
    const form = new FormData(); form.append('file', new Blob([new Uint8Array(content)]), filename); form.append('ttlHours', '24');
    return fetch(base + '/api/mini-apps/import-zip', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form });
  };
  const imported = async () => { const res = await upload(); assert.equal(res.status, 201, await res.clone().text()); return (await res.json()).app.id as string; };
  return { root, ctx, base, call, alice, bob, admin, upload, imported };
}

test('ZIP : import transactionnel, serveur HTTP réel démarré/arrêté, chemins HTML/CSS et modules servis', async (t) => {
  const f = await fixture(t);
  const id = await f.imported(); const route = '/mini-apps/' + id;
  const data = await (await f.call(route, f.alice.token)).json();
  assert.equal(data.app.kind, 'zip-site'); assert.equal(data.spec.archive.files, files.length); assert.equal(data.spec.archive.entryPoint, 'index.html');
  assert.equal(f.ctx.config.miniApps!.zipPreview!.running, false);
  const start = await f.call(route + '/test/start', f.alice.token, { javascript: true, origin: f.base }); assert.equal(start.status, 201, await start.clone().text());
  const session = await start.json(); const prefix = session.url.slice(0, -'index.html'.length);
  assert.equal(f.ctx.config.miniApps!.zipPreview!.running, true);
  const privatePort = f.ctx.config.miniApps!.zipPreview!.port!;
  const actual = await fetch(`http://127.0.0.1:${privatePort}/${session.ticket}/index.html`); assert.equal(actual.status, 200);
  const page = await fetch(f.base + session.url); assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, new RegExp('<base href="' + prefix + '"')); assert.ok(html.includes('src="' + prefix + 'assets/site.js"')); assert.ok(!html.includes('bad.test')); assert.ok(!html.includes('integrity='));
  const csp = page.headers.get('Content-Security-Policy')!;
  assert.match(csp, /sandbox allow-scripts/); assert.doesNotMatch(csp, /allow-same-origin|unsafe-eval/); assert.ok(csp.includes('connect-src ' + f.base + prefix));
  assert.equal(page.headers.get('Access-Control-Allow-Origin'), '*'); assert.equal(page.headers.get('Referrer-Policy'), 'no-referrer');
  const css = await (await fetch(f.base + prefix + 'assets/site.css')).text(); assert.ok(css.includes('url("' + prefix + 'assets/pixel.svg")')); assert.ok(css.includes('@import "' + prefix));
  const module = await fetch(f.base + prefix + 'assets/site.js'); assert.match(module.headers.get('Content-Type')!, /javascript/); assert.match(await module.text(), /import '\.\/module.js'/);
  const sub = await (await fetch(f.base + prefix + 'about/')).text(); assert.ok(sub.includes('<base href="' + prefix + 'about/"'));
  assert.equal((await fetch(f.base + prefix + 'assets/module.js', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(f.base + prefix + 'assets/module.js', { method: 'OPTIONS' })).status, 204);
  assert.equal((await fetch(f.base + prefix + 'not-in-zip.js')).status, 404);
  assert.equal((await fetch(f.base + prefix + '%2e%2e%2fsecret')).status, 400);
  assert.equal((await fetch(f.base + session.url, { method: 'POST' })).status, 405);
  const stop = await f.call(route + '/test/stop', f.alice.token, { ticket: session.ticket }); assert.equal(stop.status, 204);
  assert.equal(f.ctx.config.miniApps!.zipPreview!.running, false); assert.equal((await fetch(f.base + session.url)).status, 410);
  await assert.rejects(fetch(`http://127.0.0.1:${privatePort}/${session.ticket}/index.html`));
  assert.equal(fs.readdirSync(f.ctx.config.miniApps!.zipImporter!.uploadDir).length, 0);
});

test('ZIP : session, séparation des salons, arrêt par propriétaire et révocation immédiate', async (t) => {
  const f = await fixture(t); const id = await f.imported(); const route = '/mini-apps/' + id;
  assert.equal((await f.call(route + '/test/start', '', {})).status, 401);
  assert.equal((await f.call(route + '/test/start', f.alice.token, { origin: 'https://other.example' })).status, 400);
  const stranger = await (await f.call('/auth/register', '', { name: 'Charlie', email: 'charlie@example.test', password: 'password123', roomName: 'Privé' })).json();
  assert.equal((await f.call(route + '/test/start', stranger.token, {})).status, 404);
  const started = await (await f.call(route + '/test/start', f.bob.token, {})).json();
  const page = await fetch(f.base + started.url); assert.equal(page.status, 200); assert.match(page.headers.get('Content-Security-Policy')!, /script-src 'none'/);
  assert.equal((await f.call(route + '/test/stop', f.alice.token, { ticket: started.ticket })).status, 403);
  const removed = await f.call(`/rooms/1/members/${f.bob.user.id}`, f.admin.token, undefined, 'DELETE'); assert.equal(removed.status, 204, await removed.clone().text());
  assert.equal((await fetch(f.base + started.url)).status, 410);
  f.ctx.config.miniApps!.zipPreview!.expire(); assert.equal(f.ctx.config.miniApps!.zipPreview!.running, false);
  const own = await (await f.call(route + '/test/start', f.alice.token, {})).json();
  assert.equal((await f.call(route, f.alice.token, undefined, 'DELETE')).status, 204);
  assert.equal((await fetch(f.base + own.url)).status, 410);
  assert.throws(() => f.ctx.db.miniApps.asset(1, id, 'index.html'), (e: unknown) => e instanceof MiniAppError && e.statusCode === 410);
});

test('ZIP : refus des archives hostiles, bornes et aucune publication ni fichier temporaire résiduel', async (t) => {
  const f = await fixture(t);
  const bad: { files?: File[]; raw?: Buffer; status: number }[] = [
    { raw: Buffer.from('not-a-zip'), status: 400 },
    ...['../index.html', '/index.html', 'C:/index.html', 'folder\\index.html', 'a/%2e%2e/index.html', '.env', 'node_modules/x.js'].map((name) => ({ files: [{ name }], status: 400 })),
    { files: [{ name: 'index.html', text: 'x', mode: 0o120777 }], status: 400 },
    { files: [{ name: 'index.html', text: 'x', flags: 0x801 }], status: 400 },
    { files: [{ name: 'index.html', text: 'x', crc: 123 }], status: 400 },
    { files: [{ name: 'index.html', text: 'too much content', declaredSize: 1 }], status: 400 },
    { files: [{ name: 'index.html', text: 'x' }, { name: 'index.html', text: 'y' }], status: 400 },
    { files: [{ name: 'index.html', text: 'x' }, { name: 'server.php', text: '<?php' }], status: 400 },
    { files: [{ name: 'index.html', text: 'x' }, { name: 'package.json', text: '{}' }], status: 400 },
    { files: [{ name: 'app.js', text: 'x' }], status: 400 },
    { files: [{ name: 'a/index.html' }, { name: 'b/index.html' }], status: 400 },
    { files: [{ name: 'index.html', text: 'x' }, { name: 'a.txt', text: 'x'.repeat(100_000) }], status: 413 },
    { files: [{ name: 'index.html', declaredSize: ZIP_SITE_LIMITS.assetBytes + 1 }], status: 413 },
    { files: [{ name: 'index.html', declaredSize: 1024 * 1024 + 1 }], status: 413 },
    { files: Array.from({ length: 501 }, (_, n) => ({ name: n + '.js' })), status: 413 },
  ];
  for (const item of bad) {
    const response = await f.upload(item.raw ?? zip(item.files!));
    assert.equal(response.status, item.status, JSON.stringify(item.files?.map((e) => e.name)) + ': ' + await response.text());
    assert.deepEqual(f.ctx.db.miniApps.list(1), []); assert.deepEqual(fs.readdirSync(f.ctx.config.miniApps!.zipImporter!.uploadDir), []);
  }
  assert.equal((await f.upload(zip(files), f.alice.token, 'file.txt')).status, 400);
  assert.throws(() => normalizeDefinition({ kind: 'zip-site', title: 'Forged', archive: { entryPoint: 'index.html' } }), MiniAppError);
  assert.equal((await f.call('/messages', f.alice.token)).status, 200);
});

test('ZIP : quotas globaux, purge durable et arrêt à expiration de la session', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-store-')); const db = new DatabaseSync(':memory:');
  let now = Date.now(); let allowed = true;
  const store = new MiniAppStore(db, () => now); const resources = new FileResources(root, 400 * 1024 * 1024, 0);
  const importer = new ZipSiteImporter(store, resources), preview = new ZipSitePreview(store, () => allowed, () => now);
  t.after(async () => { await preview.close(); db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const file = path.join(root, 'source.zip'); fs.writeFileSync(file, zip(files));
  const app = await importer.import(file, 1, 1, 'ZIP', 1);
  const session = await preview.start(1, app.id, 1, 'session', 'http://localhost', true);
  const privateUrl = `http://127.0.0.1:${preview.port}/${session.ticket}/index.html`;
  assert.equal((await fetch(privateUrl)).status, 200);
  now += PREVIEW_TTL_MS + 1; assert.equal((await fetch(privateUrl)).status, 410); preview.expire(); assert.equal(preview.running, false);
  const another = await preview.start(1, app.id, 1, 'session', 'http://localhost', false); allowed = false;
  assert.equal((await fetch(`http://127.0.0.1:${preview.port}/${another.ticket}/index.html`)).status, 410); preview.expire();
  assert.throws(() => store.checkAssetCapacity(ZIP_SITE_LIMITS.totalBytes), (e: unknown) => e instanceof MiniAppError && e.statusCode === 507);
  now += 3_600_001; store.expire(); assert.equal((db.prepare('SELECT COUNT(*) AS n FROM mini_app_assets').get() as { n: number }).n, 0);
  assert.equal(store.get(1, app.id).definition, '{}'); store.checkAssetCapacity(ZIP_SITE_LIMITS.totalBytes);
});

test('ZIP : import unique sur la VM et libération du verrou après erreur', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-lock-')); const db = new DatabaseSync(':memory:');
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const importer = new ZipSiteImporter(new MiniAppStore(db), new FileResources(root, 400 * 1024 * 1024, 0));
  const file = path.join(root, 'site.zip'); fs.writeFileSync(file, zip(files));
  const first = importer.import(file, 1, 1, 'One', 1);
  await assert.rejects(importer.import(file, 2, 1, 'Two', 1), (e: unknown) => e instanceof MiniAppError && e.statusCode === 429);
  await first;
  fs.writeFileSync(file, Buffer.from('invalid')); await assert.rejects(importer.import(file, 2, 1, 'Bad', 1));
  fs.writeFileSync(file, zip(files)); assert.ok(await importer.import(file, 2, 1, 'Two', 1));
});
