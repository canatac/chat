import type { Definition } from './schema.js';

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const PAGE_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'";

/** Seul le moteur de rendu produit du HTML. Les textes de l’IA sont échappés. */
export function renderPage(spec: Definition): string {
  const accent = /^#[0-9a-f]{6}$/i.test(spec.accent) ? spec.accent : '#0f766e';
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}"><meta name="referrer" content="no-referrer"><title>${escape(spec.title)}</title><style>
*{box-sizing:border-box}body{margin:0;color:#182b33;background:#f5f8f8;font:17px/1.65 system-ui,sans-serif}header{padding:clamp(28px,7vw,80px) max(20px,calc((100% - 960px)/2));background:#152e34;color:#fff;border-top:8px solid ${accent}}h1{font-size:clamp(30px,5vw,56px);line-height:1.15;margin:0 0 22px}h2{font-size:25px;line-height:1.3}main{max-width:1000px;margin:auto;padding:28px 20px}section{padding:24px;margin:0 0 22px;background:white;border-radius:14px;border:1px solid #dce7e6}p{white-space:pre-wrap;overflow-wrap:anywhere}a{display:inline-block;background:${accent};color:white;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:700}li{margin-bottom:8px}footer{padding:22px;text-align:center;color:#54676c;font-size:14px}a:focus-visible{outline:3px solid #f59e0b;outline-offset:4px}
</style></head><body><header><h1>${escape(spec.title)}</h1><p>${escape(spec.description)}</p></header><main>${(spec.sections ?? []).map((section) => `<section><h2>${escape(section.heading)}</h2><p>${escape(section.body)}</p>${section.bullets.length ? `<ul>${section.bullets.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>` : ''}${section.link ? `<a href="${escape(section.link.href)}" target="_blank" rel="noopener noreferrer">${escape(section.link.label)}</a>` : ''}</section>`).join('')}</main><footer>Page temporaire du salon · MaelGard</footer></body></html>`;
}
