import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/app.js';
import { DB } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { FileNotices } from '../src/file-notices.js';

test('dépôt dans les documents, lecture personnelle, échec, reprise, redémarrage et suppression', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-notices-'));
  const password = 'password1234';
  const seed = new DB(root);
  for (const name of ['Anne', 'Paul']) seed.createUser(name, hashPassword(password));
  seed.close();
  const config = loadConfig({ JWT_SECRET: 'secret-file-notices', FILE_STORAGE_MIN_FREE_MB: '0' });
  let ctx = createServer(config, root);
  t.after(async () => { await ctx.close(); fs.rmSync(root, { force: true, recursive: true }); });
  const start = () => new Promise<void>(resolve => ctx.server.listen(0, '127.0.0.1', resolve));
  await start();
  const base = () => 'http://127.0.0.1:' + (ctx.server.address() as AddressInfo).port + '/api';
  async function login(name: string) {
    const { token } = await (await fetch(base() + '/auth/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, password }) })).json();
    return { Authorization: 'Bearer ' + token };
  }
  const [a, b] = await Promise.all(['Anne', 'Paul'].map(login));
  const inbox = async (headers: typeof a) => (await (await fetch(base() + '/file-notifications', { headers })).json()).items;
  const read = (headers: typeof a, ids: number[]) => fetch(base() + '/file-notifications/read', {
    method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
  });
  const add = async (name: string, type: string) => {
    const body = new FormData();
    body.append('file', new Blob(['Texte de contrôle pour extraction.'], { type }), name);
    body.append('post', 'false');
    const result = await fetch(base() + '/files', { method: 'POST', headers: a, body });
    assert.equal(result.status, 201);
    return (await result.json()).file.id;
  };
  const wait = async (fileId: number) => {
    for (let n = 0; n < 100; n++) {
      const row = (await inbox(b)).find((r: { fileId: number }) => r.fileId === fileId);
      if (row && row.state !== 'running') return row;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('Le traitement devrait être terminé');
  };
  const file = await add('réunion.txt', 'text/plain');
  const done = await wait(file);
  assert.equal(done.state, 'done');
  assert.equal(done.stage, 'analysis');
  assert.equal((await inbox(a)).length, 1);
  assert.equal((await read(a, [done.id])).status, 200);
  assert.equal((await inbox(b))[0].readAt, null);
  await read(b, [done.id]);
  assert.ok((await inbox(b))[0].readAt);
  assert.equal((await inbox(a))[0].readAt, null);
  const bad = await add('illisible.xyz', 'application/octet-stream');
  const error = await wait(bad);
  assert.equal(error.state, 'failed');
  assert.equal((await inbox(b)).length, 2);
  assert.equal((await fetch(base() + '/files/' + bad + '/analyze', { method: 'POST', headers: a })).status, 202);
  const next = await wait(bad);
  assert.notEqual(error.id, next.id);
  await read(b, [error.id]);
  assert.equal((await inbox(b))[0].readAt, null);
  await ctx.close();
  ctx = createServer(config, root);
  await start();
  const persisted = await inbox(b);
  assert.equal(persisted.length, 2);
  assert.equal(persisted[0].state, 'failed');
  assert.ok(persisted[1].readAt);
  await fetch(base() + '/files/' + bad, { method: 'DELETE', headers: a });
  assert.equal((await inbox(b)).length, 1);
  assert.equal((await inbox(a)).length, 1);
});

test('la fin de prise en attente reste visible et devient une erreur après interruption du serveur', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-notices-'));
  const db = new DB(root);
  const user = db.createUser('Anne', 'unused');
  const call = db.startCall(user.id, 'Revue');
  db.insertRecording({ id: 'take', callId: call.id, userId: user.id, fileId: null });
  const feed = new FileNotices(db, () => [user.id], () => {});
  t.after(() => { feed.close(); db.close(); fs.rmSync(root, { force: true, recursive: true }); });
  feed.wait('take');
  feed.received('take');
  const rows = () => db.fileNotices.list(user.id);
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].state, 'running');
  db.fileNotices.markRead(user.id, [rows()[0].id]);
  assert.equal(rows()[0].readAt, null);
  feed.close();
  db.fileNotices.interrupted();
  assert.equal(rows()[0].state, 'failed');
});
