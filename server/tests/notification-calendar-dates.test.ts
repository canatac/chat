import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notificationDrafts, looksDated } from '../src/calendar/dates.js';
import { calendarTimes } from '../src/calendar/store.js';
import { notificationEvent } from '../src/calendar/schema.js';
import type { MessageRow } from '../src/db.js';

const zone = 'Europe/Paris';
const row = (content: string, createdAt = '2026-12-10T07:00:00Z', id = 1): MessageRow =>
  ({ id, user_id: 1, content: '🔔 LinkedInPosts\n\nPost LinkedIn à valider\n\n' + content, created_at: Date.parse(createdAt), mentions: '[]' });
const post = "[S2-5] Les données de santé — jeu. 17 déc., 08:00 (dans 6 j), en attente de validation 1/2 votes\nhttps://linkedin.example/#/post/4";

test('notification de la capture : date explicite, titre, lien avec fragment et rappel sans doublon', () => {
  const drafts = notificationDrafts(row('1 post LinkedIn à valider sous 7 jours\n\n' + post), undefined, zone);
  assert.equal(drafts.length, 1);
  const draft = drafts[0];
  assert.equal(draft.title, 'Les données de santé');
  assert.equal(draft.localStart, '2026-12-17T08:00');
  assert.equal(draft.startsAt, Date.parse('2026-12-17T07:00:00Z'));
  assert.equal(draft.kind, 'deadline');
  assert.equal(draft.sourceUrl, 'https://linkedin.example/#/post/4');
  assert.equal(draft.allDay, false);
  assert.match(draft.warnings.join(' '), /Année déduite/);
  const repeated = notificationDrafts(row(post.replace('6 j', '5 j'), '2026-12-11T08:00:00Z', 2), undefined, zone);
  assert.equal(repeated[0].id, draft.id);
  const different = notificationDrafts(row(post.replace('/post/4', '/post/5')), undefined, zone);
  assert.notEqual(different[0].id, draft.id);
});

test('plusieurs dates : une proposition par post et lien associé, maximum six', () => {
  const list = Array.from({ length: 10 }, (_, index) =>
    'Post ' + index + ' — ' + (index + 15) + ' décembre 2026 à 09h30\nhttps://example.test/#/post/' + index).join('\n\n');
  const drafts = notificationDrafts(row(list), undefined, zone);
  assert.equal(drafts.length, 6);
  for (let index = 0; index < drafts.length; index++) {
    assert.equal(drafts[index].title, 'Post ' + index);
    assert.equal(drafts[index].sourceUrl, 'https://example.test/#/post/' + index);
    assert.equal(drafts[index].localStart, '2026-12-' + (index + 15) + 'T09:30');
  }
});

test('dates relatives ancrées à l’envoi dans le fuseau, sans glissement lors des consultations', () => {
  const message = row('Valider demain à 08h', '2026-12-10T23:30:00Z');
  const first = notificationDrafts(message, undefined, zone)[0];
  assert.equal(first.localStart, '2026-12-12T08:00');
  assert.deepEqual(notificationDrafts(message, undefined, zone)[0], first);
  assert.match(first.warnings.join(' '), /2026-12-11/);
  const window = notificationDrafts(row('À valider sous 7 jours'), undefined, zone)[0];
  assert.equal(window.localStart, '2026-12-17T00:00');
  assert.equal(window.allDay, true);
  assert.match(window.warnings.join(' '), /échéance maximale/);
  assert.equal(notificationDrafts(row('À valider dans 6 j'), undefined, zone)[0].localStart, '2026-12-16T00:00');
  assert.deepEqual(notificationDrafts(message, { title: 'Valider', source: 'App', events: [], timeZone: zone }, 'UTC')[0], first);
});

test('année proche, calendrier réel, jour de semaine incohérent et aucune date dans les URL', () => {
  assert.equal(notificationDrafts(row('Publication le 2 janvier', '2026-12-30T12:00:00Z'), undefined, zone)[0].localStart, '2027-01-02T00:00');
  assert.equal(notificationDrafts(row('Publication le 31 décembre', '2027-01-02T12:00:00Z'), undefined, zone)[0].localStart, '2026-12-31T00:00');
  assert.equal(notificationDrafts(row('31 février 2026'), undefined, zone).length, 0);
  assert.match(notificationDrafts(row('lundi 17 décembre 2026'), undefined, zone)[0].warnings.join(' '), /ne correspondent pas/);
  assert.equal(notificationDrafts(row('Voir https://example.test/2026-12-17 et https://example.test/12/12'), undefined, zone).length, 0);
  assert.equal(looksDated('Aucun rendez-vous prévu'), false);
  assert.equal(looksDated('15 décembre 2026 à 08h00'), true);
  assert.equal(looksDated('15 décorations'), false);
  assert.equal(looksDated('Validation 1/2 votes'), false);
  assert.equal(notificationDrafts(row('Le 2026-12-17T08:00:00Z'), undefined, zone)[0].localStart, '2026-12-17T09:00');
});

test('journées complètes respectant les changements d’heure ; heure inexistante refusée', () => {
  const spring = notificationDrafts(row('29 mars 2026'), undefined, zone)[0];
  assert.equal(spring.allDay, true);
  const times = calendarTimes(spring);
  assert.equal(times.endsAt - times.startsAt, 23 * 3_600_000);
  const autumn = calendarTimes(notificationDrafts(row('25 octobre 2026'), undefined, zone)[0]);
  assert.equal(autumn.endsAt - autumn.startsAt, 25 * 3_600_000);
  assert.equal(notificationDrafts(row('29 mars 2026 à 02h30'), undefined, zone).length, 0);
  assert.throws(() => calendarTimes({ ...spring, allDay: false, localStart: '2026-03-29T02:30' }), /invalide/);
});

test('métadonnées explicites prioritaires, offset exact conservé à l’heure répétée', () => {
  const event = notificationEvent.parse({ title: 'Rappel explicite', start: '2026-10-25T02:30:00+01:00',
    timeZone: zone, externalId: 'post-4', url: 'https://example.test/#/post/4' });
  const metadata = { title: 'Valider', source: 'LinkedInPosts', events: [event] };
  const draft = notificationDrafts(row(post), metadata, zone)[0];
  assert.equal(draft.localStart, '2026-10-25T02:30');
  assert.equal(draft.startsAt, Date.parse('2026-10-25T01:30:00Z'));
  assert.equal(calendarTimes(draft, draft).startsAt, draft.startsAt);
  assert.match(draft.warnings.join(' '), /Heure répétée/);
  const moved = notificationDrafts(row(post), { ...metadata, events: [{ ...event, start: '2026-12-20' }] }, zone)[0];
  assert.equal(moved.id, draft.id);
  for (const start of ['2026-02-30', '2026-12-17T08:00', '2026-02-30T08:00:00Z']) {
    assert.equal(notificationEvent.safeParse({ title: 'Invalide', start }).success, false);
  }
});
