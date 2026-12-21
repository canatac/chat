import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportMarkdown } from '../src/reportMarkdown.ts';

const body = '# Réunion\n\n**Décisions**\n\n- Activer le pipeline\n  - Vérifier les logs';

test('déballe seulement le bloc de code qui entoure le rapport complet', () => {
  for (const language of ['markdown', 'Markdown', 'md', 'text', 'plaintext', '']) {
    assert.equal(reportMarkdown('```' + language + '\n' + body + '\n```'), body);
  }
  assert.equal(reportMarkdown('\uFEFF\n  ~~~md\r\n' + body.replaceAll('\n', '\r\n') + '\r\n~~~~\n'), body);
  assert.equal(reportMarkdown(body), body);
});

test('conserve les extraits de code, les blocs séparés et les séquences littérales', () => {
  const block = '```ts\nconst lines = text.split("\\n");\n```';
  const example = body + '\n\n' + block;
  assert.equal(reportMarkdown('````markdown\n' + example + '\n````'), example);
  for (const raw of [block, example, '```sh\n# Commentaire\nmake\n```', '```\nconsole.log(42)\n```',
    '```md\n' + body, '```md\n' + body + '\n```\n\nSuite\n\n' + block]) {
    assert.equal(reportMarkdown(raw), raw);
  }
});

test('restaure les lignes d’un rapport indenté ou livré sur une seule ligne échappée', () => {
  for (const padding of ['    ', '\t']) {
    const indented = body.split('\n').map((line) => line && padding + line).join('\n');
    assert.equal(reportMarkdown(indented), body);
  }
  assert.equal(reportMarkdown(body.replaceAll('\n', '\\n')), body);
  assert.equal(reportMarkdown('```markdown\\r\\n' + body.replaceAll('\n', '\\r\\n') + '\\r\\n```'), body);
  assert.equal(reportMarkdown('Journal C:\\notes\\nouvelles'), 'Journal C:\\notes\\nouvelles');
  assert.equal(reportMarkdown('# Dossier C:\\notes\\nouvelles'), '# Dossier C:\\notes\\nouvelles');
  assert.equal(reportMarkdown('    const name = "Test"'), '    const name = "Test"');
});

test('le bilan STT reste hors du bloc Markdown du modèle', () => {
  const footer = '\n\n---\n\n### Transcription vocale (STT)\n\n**Coût STT estimé de la prise** · 0,003 USD\n';
  assert.equal(reportMarkdown('```markdown\n' + body + '\n```' + footer), body + footer);
  assert.equal(reportMarkdown(body.replaceAll('\n', '\\n') + footer), body + footer);
  assert.equal(reportMarkdown(body + footer), body + footer);
});
