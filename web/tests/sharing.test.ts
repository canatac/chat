import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whatsappLink } from '../src/sharing.js';

test('le lien WhatsApp conserve les accents, sauts de ligne et caractères réservés', () => {
  const text = 'Décisions ✔️\nA & B + 20 % #1 ?\nhttps://exemple.test/a?x=3&y=4';
  const url = new URL(whatsappLink(text)!);
  assert.equal(url.origin, 'https://wa.me');
  assert.equal(url.pathname, '/');
  assert.deepEqual([...url.searchParams], [['text', text]]);
  assert.equal(url.hash, '');
});

test('aucun lien prérempli tronqué, vide ou mal encodé', () => {
  const budget = 2000 - 'https://wa.me/?text='.length;
  assert.equal(whatsappLink('x'.repeat(budget))?.length, 2000);
  for (const text of [' ', 'x'.repeat(budget + 1), 'à'.repeat(500), '\ud800', 'ok\n'.repeat(50_000)]) {
    assert.equal(whatsappLink(text), null);
  }
});
