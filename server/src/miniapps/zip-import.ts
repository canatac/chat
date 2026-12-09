import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import type { FileResources } from '../documents/resources.js';
import { MiniAppError } from './schema.js';
import { MiniAppStore, ZIP_SITE_LIMITS as limits, type StagedAsset } from './store.js';

const mimeTypes: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm' };

export function safeSitePath(name: string, directory = false): boolean {
  const value = directory && name.endsWith('/') ? name.slice(0, -1) : name;
  return value.length > 0 && Buffer.byteLength(value) <= 512 && !/[\\%?#:\x00-\x1f\x7f]/.test(value)
    && value.split('/').every((part) => part.length > 0 && !part.startsWith('.') && !['node_modules', '__macosx'].includes(part.toLowerCase()));
}

function openZip(file: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true },
    (error, zip) => error || !zip ? reject(error ?? Error('ZIP invalide')) : resolve(zip)));
}

/** One import for the entire VM. Archive names are never used as filesystem paths. */
export class ZipSiteImporter {
  private active = false;
  readonly uploadDir: string;
  constructor(private readonly store: MiniAppStore, private readonly resources: FileResources) {
    this.uploadDir = path.join(resources.root, 'mini-app-zip-staging');
    fs.mkdirSync(this.uploadDir, { recursive: true, mode: 0o700 });
    // Only transient, application-owned names live here; no site data is stored here.
    for (const name of fs.readdirSync(this.uploadDir)) fs.rmSync(path.join(this.uploadDir, name), { recursive: true, force: true });
  }

  async import(file: string, roomId: number, userId: number, title: string, ttlHours: number) {
    if (this.active) throw new MiniAppError(429, 'Un site ZIP est déjà en cours d’import sur le serveur. Réessayer dans un instant.');
    this.active = true;
    let zip: ZipFile | undefined; let stage: string | undefined; let release: (() => void) | undefined;
    const abort = new AbortController();
    const timer = setTimeout(() => { abort.abort(); zip?.close(); }, limits.importTimeoutMs); timer.unref();
    try {
      this.store.checkCapacity(roomId);
      if (fs.statSync(file).size > limits.compressedBytes) throw new MiniAppError(413, 'ZIP limité à 20 Mio.');
      zip = await openZip(file);
      if (abort.signal.aborted) throw Error('Import timeout');
      const archive = zip;
      if (archive.entryCount > limits.entries) throw new MiniAppError(413, 'ZIP limité à 500 entrées, dossiers compris.');
      const entries = await new Promise<Entry[]>((resolve, reject) => {
        const values: Entry[] = []; let bytes = 0; const seen = new Set<string>();
        const onAbort = () => reject(Error('Import timeout'));
        abort.signal.addEventListener('abort', onAbort, { once: true });
        const finish = () => { abort.signal.removeEventListener('abort', onAbort); };
        archive.once('error', (error) => { finish(); reject(error); });
        archive.once('end', () => { finish(); resolve(values); });
        archive.on('entry', (entry: Entry) => {
          try {
            if (values.length >= limits.entries) throw new MiniAppError(413, 'ZIP limité à 500 entrées.');
            const directory = entry.fileName.endsWith('/');
            if (!safeSitePath(entry.fileName, directory)) throw new MiniAppError(400, 'Chemin de fichier interdit dans le ZIP. Fournir uniquement les fichiers du site compilé.');
            if (['package.json', 'package-lock.json', 'npm-shrinkwrap.json'].includes(path.posix.basename(entry.fileName).toLowerCase())) throw new MiniAppError(400, 'Projet source détecté : compiler le site puis importer uniquement les fichiers produits dans dist/build.');
            const key = (directory ? entry.fileName.slice(0, -1) : entry.fileName).normalize('NFC').toLowerCase();
            if (seen.has(key)) throw new MiniAppError(400, 'Le ZIP contient des chemins en double.');
            seen.add(key);
            const type = (entry.externalFileAttributes >>> 16) & 0o170000;
            if ((type && type !== (directory ? 0o040000 : 0o100000)) || (entry.generalPurposeBitFlag & 65)) throw new MiniAppError(400, 'Liens symboliques, fichiers spéciaux et ZIP chiffrés interdits.');
            if (![0, 8].includes(entry.compressionMethod)) throw new MiniAppError(400, 'Compression ZIP non prise en charge. Utiliser ZIP standard ou Deflate.');
            if (!directory && !mimeTypes[path.posix.extname(entry.fileName).toLowerCase()]) throw new MiniAppError(400, 'Fichier non statique dans le ZIP. Importer le contenu de dist/build, avec HTML, CSS, JavaScript et médias.');
            bytes += entry.uncompressedSize;
            if (/\.(html?|css)$/i.test(entry.fileName) && entry.uncompressedSize > 1024 * 1024) throw new MiniAppError(413, 'HTML et CSS limités à 1 Mio par fichier pour préserver la mémoire du serveur.');
            if (entry.uncompressedSize > limits.assetBytes || bytes > limits.expandedBytes || entry.uncompressedSize > Math.max(1, entry.compressedSize) * limits.ratio)
              throw new MiniAppError(413, 'ZIP trop volumineux : 50 Mio décompressés, 10 Mio par fichier et ratio de compression 200 maximum.');
            values.push(entry); archive.readEntry();
          } catch (error) { finish(); reject(error); }
        });
        archive.readEntry();
      });
      const indexes = entries.filter((e) => !e.fileName.endsWith('/') && /(^|\/)index\.html?$/i.test(e.fileName));
      const depth = Math.min(...indexes.map((e) => e.fileName.split('/').length));
      const roots = indexes.filter((e) => e.fileName.split('/').length === depth);
      if (roots.length !== 1) throw new MiniAppError(400, 'Un point d’entrée index.html unique est requis à la racine du site, éventuellement dans un dossier englobant.');
      const entryPoint = roots[0].fileName; const root = entryPoint.slice(0, entryPoint.lastIndexOf('/') + 1);
      const selected = entries.filter((e) => !e.fileName.endsWith('/') && e.fileName.startsWith(root));
      const bytes = selected.reduce((n, e) => n + e.uncompressedSize, 0);
      this.store.checkAssetCapacity(bytes);
      release = this.resources.writer(bytes * 4 + 65536);
      stage = fs.mkdtempSync(path.join(this.uploadDir, 'assets-'));
      const assets: StagedAsset[] = [];
      for (const entry of selected) {
        abort.signal.throwIfAborted();
        const source = await new Promise<NodeJS.ReadableStream>((resolve, reject) => archive.openReadStream(entry, (error, stream) => error || !stream ? reject(error) : resolve(stream)));
        let actual = 0; let crc = 0;
        const counter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
          actual += chunk.length; crc = crc32(chunk, crc);
          callback(actual > entry.uncompressedSize || actual > limits.assetBytes ? new MiniAppError(413, 'Taille décompressée incohérente ou excessive.') : null, chunk);
        } });
        const target = path.join(stage, String(assets.length));
        await pipeline(source, counter, fs.createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal: abort.signal });
        if (actual !== entry.uncompressedSize || crc !== entry.crc32) throw new MiniAppError(400, 'ZIP endommagé : taille ou contrôle CRC incorrect.');
        assets.push({ path: entry.fileName.slice(root.length), mime: mimeTypes[path.posix.extname(entry.fileName).toLowerCase()], file: target, bytes: actual });
      }
      abort.signal.throwIfAborted();
      return this.store.importSite(roomId, userId, { kind: 'zip-site', title, description: 'Site importé depuis une archive ZIP', accent: '#0f766e',
        archive: { entryPoint: entryPoint.slice(root.length), files: assets.length, bytes } }, ttlHours, assets);
    } catch (error) {
      if (error instanceof MiniAppError || (error instanceof Error && 'statusCode' in error)) throw error;
      throw new MiniAppError(abort.signal.aborted ? 408 : 400, abort.signal.aborted ? 'Import interrompu après 15 secondes. Réduire le ZIP puis réessayer.' : 'ZIP invalide ou endommagé. Recréer une archive ZIP standard contenant le site compilé.');
    } finally {
      clearTimeout(timer);
      try { zip?.close(); if (stage) fs.rmSync(stage, { recursive: true, force: true }); }
      finally { release?.(); this.active = false; }
    }
  }
}
