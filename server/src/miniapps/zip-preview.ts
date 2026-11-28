import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { RequestHandler } from 'express';
import { parse, serialize, type DefaultTreeAdapterMap } from 'parse5';
import { MiniAppError, type Definition } from './schema.js';
import type { MiniAppStore } from './store.js';
import { safeSitePath } from './zip-import.js';

const PREFIX = '/_mini-sites/';
export const PREVIEW_TTL_MS = 30 * 60_000;
type Node = DefaultTreeAdapterMap['node'];
interface Preview { ticket: string; appId: string; roomId: number; userId: number; auth: string; origin: string; javascript: boolean; expiresAt: number }

const cssUrls = (text: string, prefix: string) => text.replace(/url\(\s*(['"]?)(\/(?!\/)[^)'"\r\n]*)\1\s*\)/gi, (_all, quote, url: string) => `url(${quote}${prefix}${url.slice(1)}${quote})`)
  .replace(/(@import\s+)(['"])\/(?!\/)([^'"\r\n]*)\2/gi, '$1$2' + prefix + '$3$2');
function previewHtml(content: string, prefix: string, assetPath: string): string {
  const document = parse(content);
  const visit = (node: Node, depth = 0) => {
    if (depth > 256) throw new MiniAppError(400, 'HTML trop profondément imbriqué pour cet aperçu.');
    if ('attrs' in node) for (const attr of node.attrs) {
      if (['href', 'src', 'poster', 'action', 'data', 'xlink:href'].includes(attr.name) && /^\/(?!\/)/.test(attr.value)) attr.value = prefix + attr.value.slice(1);
      if (attr.name === 'style') attr.value = cssUrls(attr.value, prefix);
      if (attr.name === 'srcset') attr.value = attr.value.replace(/(^|,)(\s*)\/(?!\/)/g, '$1$2' + prefix);
    }
    if ('tagName' in node && node.tagName === 'style' && 'childNodes' in node) for (const child of node.childNodes) if ('value' in child) child.value = cssUrls(child.value, prefix);
    if ('content' in node) visit(node.content, depth + 1);
    if ('childNodes' in node) {
      if ('tagName' in node && node.tagName === 'link') node.attrs = node.attrs.filter((attr) => attr.name !== 'integrity');
      node.childNodes = node.childNodes.filter((child) => !('tagName' in child && child.tagName === 'base'));
      for (const child of node.childNodes) visit(child, depth + 1);
      if ('tagName' in node && node.tagName === 'head') node.childNodes.unshift({ nodeName: 'base', tagName: 'base', namespaceURI: node.namespaceURI,
        attrs: [{ name: 'href', value: prefix + assetPath.slice(0, assetPath.lastIndexOf('/') + 1) }], childNodes: [], parentNode: node });
    }
  };
  visit(document); return serialize(document);
}

/** A real HTTP listener, private to this Node process, shared by all temporary sites. */
export class ZipSitePreview {
  private server?: http.Server;
  private starting?: Promise<number>;
  private sessions = new Map<string, Preview>();
  private activeResponses = 0;
  private closed = false;
  private readonly timer: NodeJS.Timeout;
  constructor(private readonly store: MiniAppStore, private readonly authorized: (auth: string, roomId: number, userId: number) => boolean,
    private readonly now: () => number = Date.now) {
    this.timer = setInterval(() => this.expire(), 30_000); this.timer.unref();
  }
  get running(): boolean { return Boolean(this.server?.listening); }
  get port(): number | undefined { const address = this.server?.address(); return address && typeof address !== 'string' ? address.port : undefined; }

  private async listen(): Promise<number> {
    if (this.closed) throw new MiniAppError(503, 'Le serveur s’arrête.');
    if (this.starting) return this.starting;
    if (this.port) return this.port;
    const server = http.createServer((req, res) => this.serve(req, res));
    server.requestTimeout = 15_000; server.headersTimeout = 10_000; server.maxConnections = 16;
    this.server = server;
    this.starting = new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve((server.address() as { port: number }).port); });
    });
    try { return await this.starting; } finally { this.starting = undefined; }
  }
  private idle(): void {
    if (this.sessions.size || !this.server || this.starting) return;
    const server = this.server; this.server = undefined; server.close(); server.closeAllConnections();
  }
  expire(): void {
    for (const [ticket, session] of this.sessions) {
      try { if (session.expiresAt > this.now() && this.authorized(session.auth, session.roomId, session.userId)) { this.store.available(session.roomId, session.appId); continue; } } catch { /* Revocation and expiry remove the preview. */ }
      this.sessions.delete(ticket);
    }
    this.idle();
  }
  async start(roomId: number, appId: string, userId: number, auth: string, origin: string, javascript: boolean) {
    this.expire(); const app = this.store.available(roomId, appId);
    if (app.kind !== 'zip-site') throw new MiniAppError(400, 'Importer un ZIP avant de lancer ce serveur de test.');
    if (!this.authorized(auth, roomId, userId)) throw new MiniAppError(403, 'Session invalide ou accès au salon révoqué.');
    if (this.sessions.size >= 128) throw new MiniAppError(429, '128 aperçus sont déjà ouverts. Fermer un aperçu puis réessayer.');
    const ticket = randomBytes(24).toString('base64url');
    const expiresAt = Math.min(app.expires_at, this.now() + PREVIEW_TTL_MS);
    this.sessions.set(ticket, { ticket, appId, roomId, userId, auth, origin, javascript, expiresAt });
    try {
      await this.listen();
      if (this.closed) throw new MiniAppError(503, 'Le serveur s’arrête.');
      const spec = JSON.parse(app.definition) as Definition;
      return { ticket, url: PREFIX + ticket + '/' + spec.archive!.entryPoint, expiresAt, javascript };
    } catch (error) { this.sessions.delete(ticket); this.idle(); throw error; }
  }
  stop(roomId: number, appId: string, userId: number, ticket: string): void {
    const session = this.sessions.get(ticket);
    if (session && (session.roomId !== roomId || session.appId !== appId || session.userId !== userId)) throw new MiniAppError(403, 'Cet aperçu appartient à un autre participant.');
    this.sessions.delete(ticket); this.idle();
  }

  readonly proxy: RequestHandler = (req, res) => {
    const fail = (status: number, text: string) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.status(status).end(text); };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) { res.setHeader('Allow', 'GET, HEAD, OPTIONS'); fail(405, 'Méthode interdite.'); return; }
    const port = this.port;
    if (!port) { fail(410, 'Serveur de test arrêté. Le redémarrer depuis la mini-app.'); return; }
    if (this.activeResponses >= 8) { res.setHeader('Retry-After', '1'); fail(429, 'Serveur de test occupé. Actualiser dans un instant.'); return; }
    this.activeResponses++;
    const upstream = http.request({ hostname: '127.0.0.1', port, method: req.method, path: req.url, timeout: 15_000 }, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res);
    });
    res.once('close', () => { this.activeResponses--; upstream.destroy(); });
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => { if (!res.headersSent) fail(502, 'Serveur de test indisponible. Redémarrer l’aperçu.'); else res.destroy(); });
    upstream.end();
  };

  private serve(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=(), fullscreen=()');
    try {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? '')) throw new MiniAppError(405, 'Méthode interdite.');
      const match = /^\/([A-Za-z0-9_-]{32})\/(.*)$/.exec((req.url ?? '').split('?')[0]);
      const session = match && this.sessions.get(match[1]);
      if (!session || session.expiresAt <= this.now() || !this.authorized(session.auth, session.roomId, session.userId)) throw new MiniAppError(410, 'Aperçu expiré ou accès révoqué. Redémarrer le serveur depuis la mini-app.');
      this.store.available(session.roomId, session.appId);
      let assetPath: string;
      try { assetPath = decodeURIComponent(match![2]); } catch { throw new MiniAppError(400, 'Chemin invalide.'); }
      if (!assetPath || assetPath.endsWith('/')) assetPath += 'index.html';
      if (!safeSitePath(assetPath)) throw new MiniAppError(400, 'Chemin invalide.');
      const asset = this.store.asset(session.roomId, session.appId, assetPath);
      if (!asset) throw new MiniAppError(404, 'Fichier absent du ZIP. Les services backend ne sont pas exécutés.');
      const prefix = PREFIX + session.ticket + '/'; const source = session.origin + prefix;
      res.setHeader('Content-Security-Policy', `default-src 'none'; script-src ${session.javascript ? "'unsafe-inline' " + source : "'none'"}; style-src 'unsafe-inline' ${source}; img-src data: blob: ${source}; font-src data: ${source}; media-src blob: ${source}; connect-src ${source}; object-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri ${source}; frame-ancestors 'self'; sandbox${session.javascript ? ' allow-scripts' : ''}`);
      if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
      res.setHeader('Content-Type', asset.mime);
      let body = Buffer.from(asset.content);
      if (asset.mime.startsWith('text/html')) body = Buffer.from(previewHtml(body.toString('utf8'), prefix, assetPath));
      else if (asset.mime.startsWith('text/css')) body = Buffer.from(cssUrls(body.toString('utf8'), prefix));
      res.setHeader('Content-Length', body.length); res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      res.statusCode = error instanceof MiniAppError ? error.statusCode : 500;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(error instanceof MiniAppError ? error.message : 'Impossible de servir ce fichier.');
    }
  }

  async close(): Promise<void> {
    this.closed = true; clearInterval(this.timer); this.sessions.clear();
    await this.starting?.catch(() => {}); this.idle();
  }
}
