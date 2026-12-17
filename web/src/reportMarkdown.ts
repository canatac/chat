// Le modèle peut renvoyer le rapport entier comme exemple de code Markdown.
// Limiter la correction à la présentation des rapports et garder le fichier original.
const markup = /^(?:#{1,6}[ \t]+|\*\*[^*\n]+\*\*|[-+*][ \t]+|\d+[.)][ \t]+|\|.+\|)/m;

function withoutCommonIndent(text: string): string {
  const lines = text.split('\n');
  const indent = lines.find((line) => line.trim())?.match(/^(?: {4}|\t)/)?.[0];
  if (!indent || lines.some((line) => line.trim() && !line.startsWith(indent))) return text;
  const body = lines.map((line) => line.slice(indent.length)).join('\n');
  return markup.test(body) ? body : text;
}

export function reportMarkdown(source: string): string {
  let text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // Ne pas modifier les séquences d’échappement d’un extrait de code dans un rapport normal.
  if (!text.trim().includes('\n') && text.includes('\\n')) {
    const expanded = text.replace(/(?:\\r)?\\n/g, '\n');
    if (markup.test(expanded.slice(expanded.indexOf('\n') + 1))) text = expanded;
  }
  const lines = text.trim().split('\n');
  const opening = /^(`{3,}|~{3,})[ \t]*(markdown|md|text|plaintext)?[ \t]*$/i.exec(lines[0]);
  if (!opening) return withoutCommonIndent(text);

  const fence = opening[1];
  const end = lines.findIndex((line, i) => {
    if (!i) return false;
    const marker = line.trim();
    return marker.startsWith(fence) && /^(?:`+|~+)$/.test(marker);
  });
  // Plusieurs blocs séparés ou une clôture manquante ne forment pas une enveloppe.
  if (end < 2 || end !== lines.length - 1) return text;
  const body = withoutCommonIndent(lines.slice(1, end).join('\n'));
  const markdown = /^(?:markdown|md)$/i.test(opening[2] ?? '');
  return body.trim() && (markdown || markup.test(body)) ? body : text;
}
