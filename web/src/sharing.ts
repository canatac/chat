import { whatsappText } from './whatsapp';

export interface TextContent {
  text: string;
  html?: string;
  whatsapp?: string;
}

// Le lecteur et le chat utilisent le même rendu Markdown. Lire seulement son corps,
// au clic, sans inclure les boutons, les pièces jointes ni les URL masquées.
export function renderedContent(element: HTMLElement | null): TextContent {
  if (!element) return { text: '' };
  const root = element.cloneNode(true) as HTMLElement;
  root.querySelectorAll('[data-copy-ignore],button').forEach((el) => el.remove());
  root.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((box) => box.replaceWith(box.checked ? '☑ ' : '☐ '));
  for (const el of root.querySelectorAll('*')) {
    for (const name of el.getAttributeNames()) {
      if (el.tagName !== 'OL' || name !== 'start') el.removeAttribute(name);
    }
  }
  const html = root.innerHTML;
  const whatsapp = whatsappText(root);

  // Pour les destinations en texte brut, préserver la structure des listes et tableaux.
  for (const list of root.querySelectorAll('ol,ul')) {
    let n = list instanceof HTMLOListElement ? list.start : 0;
    const indent = list.parentElement?.closest('li') ? '  ' : '';
    for (const li of list.children) {
      if (li.tagName === 'LI') li.prepend(indent + (list.tagName === 'OL' ? n++ + '. ' : '• '));
    }
  }
  root.querySelectorAll('br,hr').forEach((el) => el.replaceWith('\n'));
  // React Markdown sépare les paragraphes par un saut de ligne et en ajoute un au début des listes.
  root.querySelectorAll('p,h1,h2,h3,h4,h5,h6,blockquote').forEach((el) => {
    if (!el.closest('li') && el.nextElementSibling && !el.nextElementSibling.matches('ol,ul')) el.after('\n');
  });
  root.querySelectorAll('table').forEach((table) => {
    const rows = Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.textContent?.trim()).join(' | '));
    table.replaceWith(rows.join('\n') + '\n');
  });
  return { text: root.textContent?.trim() ?? '', html, whatsapp };
}

export async function writeClipboard({ text, html }: TextContent) {
  const clipboard = navigator.clipboard;
  if (html && clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      await clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]);
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotAllowedError') throw error;
      // Certains navigateurs n’acceptent que le texte brut.
    }
  }
  await clipboard.writeText(text);
}

const whatsappPrefix = 'https://wa.me/?text=';
// Seuil de compatibilité pour le lien complet, pas une limite sur le texte copié.
const linkBudget = 2_000;

export function whatsappLink(text: string): string | null {
  if (text.length > linkBudget || !text.trim()) return null;
  try {
    const link = whatsappPrefix + encodeURIComponent(text);
    return link.length <= linkBudget ? link : null;
  } catch {
    return null; // Une paire UTF-16 incomplète ne peut pas être encodée.
  }
}

export function canShareText(text: string) {
  try {
    return typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ text }));
  } catch {
    return false;
  }
}
