import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { DB, type FileRow } from '../src/db.js';
import { parseCommand } from '../src/llm/commands.js';
import { callRequest, resolveTarget } from '../src/recordings/call-target.js';
import { callSource } from '../src/recordings/requests.js';

const zone = 'Europe/Paris';
const timestamp = Date.parse('2026-12-16T23:15:00Z'); // déjà le 17 à Paris
const prompt = "**@assistant** Fais le compte-rendu du call d'hier 16/12/2026, rien d'autre";

function request(text: string) {
  const command = parseCommand(text);
  assert.ok(command);
  const parsed = callRequest(command.arg, false);
  assert.ok(parsed);
  return parsed;
}

test('date du message en heure locale, date explicite, typographie et formats français', () => {
  const expected = { from: Date.parse('2026-12-15T23:00Z'), until: Date.parse('2026-12-16T23:00Z'), day: '16/12/2026', clock: '' };
  for (const text of [prompt, '@assistant CR d’hier', '@assistant CR de l’appel du 16 décembre 2026',
    '@assistant fais-moi le compte rendu du 2026-12-16', '@assistant CR du 16/12', '@assistant CR du call du 16.12.2026']) {
    assert.deepEqual(resolveTarget(request(text).target, timestamp, zone), expected, text);
  }
  assert.deepEqual(resolveTarget(request(prompt).target, Date.parse('2027-01-08T10:00Z'), zone), expected);
  assert.deepEqual(resolveTarget(request('@assistant CR du call du 16/12/2026 à 14:30').target, timestamp, zone), { ...expected, clock: '14:30' });
  assert.equal(resolveTarget('hier', timestamp, 'America/Montreal').from, Date.parse('2026-12-15T05:00Z'));
  for (const date of ['31/02/2026', '01/13/2026', 'hier a 27h', 'hier a 12h75', 'hier ou aujourd hui', 'lundi']) {
    assert.throws(() => resolveTarget(date, timestamp, zone), /invalide|Précisez/);
  }
});

test('la date civile couvre les deux changements d’heure et le passage au nouvel an', () => {
  for (const [day, hours] of [['29/03/2026', 23], ['25/10/2026', 25]] as const) {
    const target = resolveTarget(day, timestamp, zone);
    assert.ok('from' in target);
    assert.equal(target.until - target.from, hours * 3_600_000);
  }
  const january = Date.parse('2026-12-31T23:30Z');
  assert.deepEqual(resolveTarget('hier', january, zone), resolveTarget('31/12', january, zone));
});

test('« du jour » suit le jour du message dans le salon, même sans numéro', () => {
  const today = resolveTarget('17/12/2026', timestamp, zone);
  assert.deepEqual(resolveTarget(request('@assistant Compte-rendu du jour').target, timestamp, zone), today);
  assert.equal(callRequest('Compte rendu du journal de bord', false), null);
});

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'call-target-'));
  const db = new DB(root);
  const sql = new DatabaseSync(path.join(root, 'chat.db'));
  t.after(() => { sql.close(); db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const user = db.createUser('Anne', 'test');
  const start = (utc: string) => {
    const call = db.startCall(user.id, 'Appel');
    const when = Date.parse(utc);
    sql.prepare('UPDATE calls SET started_at = ?, ended_at = ? WHERE id = ?').run(when, when + 600_000, call.id);
    return call.id;
  };
  const audio = (id: number) => db.insertFile(user.id, null, 'appel.webm', 'audio/webm', 10, 'a.webm', id, null, 'recording');
  const txt = (id: number, source?: FileRow) => db.insertFile(db.getBot().id, null, 'Transcription — appel.webm.txt',
    'text/plain', 300, 't.txt', id, null, 'transcript', source?.id);
  const hidden = new Set<number>();
  const running = new Set<number>();
  const lookup = (text = prompt, attached: FileRow[] = []) => callSource(db, attached, {
    request: request(text), zone, timestamp, allowed: (call) => !hidden.has(call.id), running,
  });
  return { start, audio, txt, hidden, running, lookup };
}

test('recherche sur la date de début, dernière version liée, appel suivant, accès et pièces jointes', (t) => {
  const { start, audio, txt, hidden, running, lookup } = fixture(t);
  txt(start('2026-12-15T22:59:59Z'));
  const id = start('2026-12-15T23:00:00Z');
  const rec = audio(id);
  txt(id, rec);
  const current = txt(id, rec);
  start('2026-12-16T09:00:00Z');
  const other = start('2026-12-16T22:59:59Z');
  txt(other);
  hidden.add(other);
  const later = txt(start('2026-12-16T23:00:00Z'));
  assert.equal(lookup().id, current.id);
  assert.equal(lookup('@assistant CR du dernier appel').id, later.id);
  assert.equal(lookup(prompt, [later]).id, later.id);
  assert.throws(() => lookup('@assistant CR appel #' + other), /Aucun appel accessible/);
  assert.throws(() => lookup('@assistant CR du call du 18/12/2026'), /Aucun appel accessible/);
  running.add(rec.id);
  assert.equal(lookup().id, rec.id);
  running.clear();
  hidden.clear();
  assert.throws(() => lookup(), /00:00.*appel #2[\s\S]*23:59.*appel #4/);
  assert.equal(lookup('@assistant CR appel #' + id).id, current.id);
  assert.equal(lookup('@assistant CR du call d’hier à 00h00').id, current.id);
});

test('plusieurs prises, ancien TXT sans lien, absence de STT et reprise explicite dans le chat', (t) => {
  const { start, audio, txt, lookup } = fixture(t);
  const id = start('2026-12-16T10:00Z');
  const first = audio(id);
  assert.throws(() => lookup(), /@assistant transcris appel #1/);
  assert.equal(lookup('@assistant transcris appel #1').id, first.id);
  const legacy = txt(id);
  assert.equal(lookup().id, legacy.id);
  const second = audio(id);
  const current = txt(id, second);
  assert.throws(() => lookup(), /Plusieurs prises/);
  assert.equal(lookup('@assistant CR appel #1 prise #' + second.id).id, current.id);
  assert.throws(() => lookup('@assistant CR appel #1 prise #999'), /introuvable/);
});

test('le numéro et le jour doivent désigner le même appel, sans repli sur le plus récent', (t) => {
  const { start, txt, audio, lookup, hidden } = fixture(t);
  for (let i = 1; i < 14; i++) start('2026-12-15T10:00Z');
  const id = start('2026-12-16T23:02Z');
  const rec = audio(id);
  const text = txt(id, rec);
  txt(start('2026-12-16T23:12Z'));
  for (const prompt of ['@assistant Compte-rendu du jour #14', '@assistant CR de l’appel du jour #14',
    '@assistant CR d’aujourd’hui #14', '@assistant CR du 17/12/2026 #14 prise #' + rec.id]) {
    assert.equal(lookup(prompt).id, text.id, prompt);
  }
  assert.throws(() => lookup('@assistant CR d’hier #14'), /@assistant CR appel #14/);
  assert.throws(() => lookup('@assistant CR du jour #1234'), /Aucun appel accessible/);
  hidden.add(id);
  assert.throws(() => lookup('@assistant CR du jour #14'), /Aucun appel accessible/);
});
