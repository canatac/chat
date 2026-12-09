import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildUserPrompt, parseCommand } from '../src/llm/commands.js';

test('seule une vraie mention assistant déclenche une réponse', () => {
  assert.deepEqual(parseCommand('@assistant Quel budget ?'), { name: 'reply', arg: 'Quel budget ?' });
  assert.deepEqual(parseCommand('Dis-moi @ASSISTANT le budget'), { name: 'reply', arg: 'Dis-moi  le budget' });
  for (const value of ['bonjour', '@Alice salut', 'user@assistant.test', '`@assistant`', 'https://example.test/@assistant', '/ask test', '/resume', '/solve test', '/reply test', '/agenda demain', '/lien https://example.test/a.mp3']) assert.equal(parseCommand(value), null, value);
});
test('le prompt conserve la question, le contexte et les sources', () => {
  const prompt = buildUserPrompt({ name: 'reply', arg: 'Résume le budget' }, 'Alice confirme 5000 €', 'Budget.pdf : 5000 €');
  assert.match(prompt, /Résume le budget/); assert.match(prompt, /Alice confirme/); assert.match(prompt, /Budget.pdf/);
});
