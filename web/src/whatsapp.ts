// Parcourir le rendu de MarkdownContent, y compris les rapports désencapsulés.
// Ne jamais reprendre les href, les attributs ou le Markdown brut du document.
const markers: Record<string, string> = { STRONG: '*', EM: '_', DEL: '~' };

function marked(text: string, marker: string): string {
  // WhatsApp attend les marqueurs au contact du texte, sur chaque ligne.
  return text.split('\n').map((line) => {
    const body = line.trim();
    return body ? line.replace(body, () => marker + body + marker) : line;
  }).join('\n');
}

function inline(node: Node, active = ''): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? '';
    // Après un saut forcé, React Markdown ajoute aussi un retour à la ligne.
    return node.previousSibling instanceof HTMLBRElement ? text.replace(/^\n/, '') : text;
  }
  if (!(node instanceof HTMLElement)) return '';
  if (node.tagName === 'BR') return '\n';
  if (node.tagName === 'CODE') {
    const text = node.textContent ?? '';
    const fence = text.includes('```') ? '' : text.includes('`') ? '```' : '`';
    return fence + text + fence;
  }
  const marker = markers[node.tagName] ?? '';
  // Exemple fréquent dans les comptes rendus : un titre déjà en gras.
  const wrap = marker && !active.includes(marker);
  const body = Array.from(node.childNodes, (child) => inline(child, wrap ? active + marker : active)).join('');
  return wrap ? marked(body, marker) : body;
}

function tableText(table: HTMLTableElement): string {
  // Chaque ligne devient un groupe de champs lisibles sur un écran étroit.
  const [header, ...rows] = Array.from(table.rows);
  if (!header) return '';
  const labels = Array.from(header.cells, (cell) => marked(inline(cell, '*').trim(), '*'));
  if (!rows.length) return labels.join(' · ');
  return rows.map((row) => Array.from(row.cells, (cell, index) => {
    const value = inline(cell).trim() || '—';
    return labels[index] ? labels[index] + ' : ' + value : value;
  }).join('\n')).join('\n\n');
}

function block(node: HTMLElement): string | undefined {
  if (node instanceof HTMLHeadingElement) return marked(inline(node, '*'), '*');
  if (node instanceof HTMLTableElement) return tableText(node);
  if (node instanceof HTMLOListElement || node instanceof HTMLUListElement) {
    const start = node instanceof HTMLOListElement ? node.start : undefined;
    return Array.from(node.children, (item, index) => {
      const prefix = start === undefined ? '- ' : (start + index) + '. ';
      const body = blocks(item, '\n').replace(/^(☑|☐) +/, '$1 ');
      return prefix + body.replace(/\n(?=.)/g, '\n' + ' '.repeat(prefix.length));
    }).join('\n');
  }
  switch (node.tagName) {
    case 'P': return inline(node);
    case 'BLOCKQUOTE': return blocks(node).split('\n').map((line) => '> ' + line).join('\n');
    case 'HR': return '────────';
    case 'PRE': {
      const code = (node.textContent ?? '').replace(/\n$/, '');
      return code.includes('```') ? code : '```' + code + '```';
    }
    case 'DIV':
    case 'SECTION': return blocks(node);
  }
}

// Un élément de liste peut mélanger texte, emphase, paragraphes et sous-listes.
function blocks(root: Element, separator = '\n\n'): string {
  const parts: string[] = [];
  let pending = '';
  for (const child of root.childNodes) {
    const text = child instanceof HTMLElement ? block(child) : undefined;
    if (text === undefined) {
      pending += inline(child);
      continue;
    }
    if (pending.trim()) parts.push(pending.trim());
    pending = '';
    if (text.trim()) parts.push(text.trim());
  }
  if (pending.trim()) parts.push(pending.trim());
  return parts.join(separator);
}

export function whatsappText(root: HTMLElement): string {
  return blocks(root);
}
