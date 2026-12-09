import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { MINIAPP_LIMITS as limits, MiniAppError, validateAnswers, type Answers, type Definition } from './schema.js';

export interface MiniAppRow {
  id: string; room_id: number; creator_id: number; kind: Definition['kind']; title: string; description: string;
  definition: string; bytes: number; created_at: number; expires_at: number; closed_at: number | null;
  purged_at: number | null; deleted_at: number | null; selected_slot: string | null; message_id: number | null;
}
interface ResponseRow { user_id: number; name: string; answers: string; bytes: number; updated_at: number }
export interface MiniAppSummary { id: string; kind: Definition['kind']; title: string; description: string; creatorId: number;
  createdAt: number; expiresAt: number; state: 'active' | 'closed' | 'expired' | 'deleted'; responseCount: number }
export interface StagedAsset { path: string; mime: string; file: string; bytes: number }
export const ZIP_SITE_LIMITS = { compressedBytes: 20 * 1024 * 1024, expandedBytes: 50 * 1024 * 1024,
  assetBytes: 10 * 1024 * 1024, entries: 500, ratio: 200, totalBytes: 128 * 1024 * 1024, importTimeoutMs: 15_000 } as const;

/** Catalogue unique pour la VM ; chaque lecture ou mutation exige le salon. */
export class MiniAppStore {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS mini_apps (
        id TEXT PRIMARY KEY, room_id INTEGER NOT NULL, creator_id INTEGER NOT NULL,
        kind TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, definition TEXT NOT NULL, bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, closed_at INTEGER, purged_at INTEGER, deleted_at INTEGER,
        selected_slot TEXT, message_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_miniapps_room ON mini_apps(room_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_miniapps_expiration ON mini_apps(expires_at) WHERE purged_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_miniapps_message ON mini_apps(room_id, message_id);
      CREATE TABLE IF NOT EXISTS mini_app_responses (
        app_id TEXT NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, name TEXT NOT NULL,
        answers TEXT NOT NULL, bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (app_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS mini_app_generations (user_id INTEGER NOT NULL, started_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mini_app_assets (
        app_id TEXT NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE, path TEXT NOT NULL,
        mime TEXT NOT NULL, content BLOB NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(app_id,path)
      );
    `);
  }

  expire(): void {
    const now = this.now();
    this.db.prepare('DELETE FROM mini_app_responses WHERE app_id IN (SELECT id FROM mini_apps WHERE expires_at <= ? OR purged_at IS NOT NULL)').run(now);
    this.db.prepare('DELETE FROM mini_app_assets WHERE app_id IN (SELECT id FROM mini_apps WHERE expires_at <= ? OR purged_at IS NOT NULL)').run(now);
    this.db.prepare("UPDATE mini_apps SET definition = '{}', description = '', bytes = 0, selected_slot = NULL, purged_at = ? WHERE expires_at <= ? AND purged_at IS NULL").run(now, now);
    // Les anciennes cartes restent compréhensibles ; leurs données sont effacées.
    this.db.exec('DELETE FROM mini_apps WHERE id IN (SELECT id FROM mini_apps WHERE purged_at IS NOT NULL ORDER BY purged_at DESC LIMIT -1 OFFSET 1000)');
    this.db.prepare('DELETE FROM mini_app_generations WHERE started_at < ?').run(now - 3_600_000);
  }

  attempt(userId: number): void {
    this.expire();
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM mini_app_generations WHERE user_id = ?').get(userId) as { n: number }).n;
    if (count >= limits.generationsPerHour) throw new MiniAppError(429, 'Six générations par heure et par personne maximum. Réutiliser une app ou réessayer plus tard.');
    this.db.prepare('INSERT INTO mini_app_generations (user_id, started_at) VALUES (?, ?)').run(userId, this.now());
  }

  private usedBytes(): number {
    return (this.db.prepare('SELECT COALESCE((SELECT SUM(bytes) FROM mini_apps),0) + COALESCE((SELECT SUM(bytes) FROM mini_app_responses),0) AS n').get() as { n: number }).n;
  }

  checkCapacity(roomId: number): void {
    this.expire();
    const counts = this.db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN room_id = ? THEN 1 ELSE 0 END),0) AS room FROM mini_apps WHERE purged_at IS NULL').get(roomId) as { total: number; room: number };
    if (counts.total >= limits.global || counts.room >= limits.room) throw new MiniAppError(409, 'Limite atteinte : 8 mini-apps par salon et 32 pour le serveur. Supprimer une app inutilisée.');
  }

  create(roomId: number, userId: number, spec: Definition, ttlHours: number): MiniAppRow {
    this.checkCapacity(roomId);
    if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > limits.maxTtlHours) throw new MiniAppError(400, 'Durée comprise entre 1 heure et 30 jours requise.');
    const definition = JSON.stringify(spec); const bytes = Buffer.byteLength(definition);
    if (bytes > limits.specBytes) throw new MiniAppError(413, 'La définition de la mini-app est limitée à 64 Kio.');
    if (this.usedBytes() + bytes > limits.totalBytes) throw new MiniAppError(507, 'Quota global des mini-apps atteint. Supprimer une app inutilisée.');
    const id = randomUUID(); const now = this.now();
    this.db.prepare('INSERT INTO mini_apps (id,room_id,creator_id,kind,title,description,definition,bytes,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, roomId, userId, spec.kind, spec.title, spec.description, definition, bytes, now, now + ttlHours * 3_600_000);
    return this.get(roomId, id);
  }

  checkAssetCapacity(bytes: number): void {
    this.expire();
    const used = (this.db.prepare('SELECT COALESCE(SUM(bytes),0) AS n FROM mini_app_assets').get() as { n: number }).n;
    if (used + bytes > ZIP_SITE_LIMITS.totalBytes) throw new MiniAppError(507, 'Quota global des sites ZIP atteint (128 Mio). Supprimer un site inutilisé.');
  }

  importSite(roomId: number, userId: number, spec: Definition, ttlHours: number, assets: StagedAsset[]): MiniAppRow {
    this.checkCapacity(roomId); this.checkAssetCapacity(assets.reduce((n, a) => n + a.bytes, 0));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const app = this.create(roomId, userId, spec, ttlHours);
      const insert = this.db.prepare('INSERT INTO mini_app_assets (app_id,path,mime,content,bytes) VALUES (?,?,?,?,?)');
      for (const asset of assets) insert.run(app.id, asset.path, asset.mime, readFileSync(asset.file), asset.bytes);
      this.db.exec('COMMIT'); return app;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  asset(roomId: number, id: string, assetPath: string): { mime: string; content: Uint8Array; bytes: number } | undefined {
    const app = this.available(roomId, id);
    if (app.kind !== 'zip-site') throw new MiniAppError(400, 'Ce site ne provient pas d’un ZIP.');
    return this.db.prepare('SELECT mime,content,bytes FROM mini_app_assets WHERE app_id=? AND path=?').get(id, assetPath) as unknown as { mime: string; content: Uint8Array; bytes: number } | undefined;
  }

  get(roomId: number, id: string): MiniAppRow {
    this.expire();
    const row = this.db.prepare('SELECT * FROM mini_apps WHERE id = ? AND room_id = ?').get(id, roomId) as unknown as MiniAppRow | undefined;
    if (!row) throw new MiniAppError(404, 'Mini-app introuvable dans ce salon.');
    return row;
  }

  available(roomId: number, id: string): MiniAppRow {
    const row = this.get(roomId, id);
    if (row.purged_at !== null) throw new MiniAppError(410, row.deleted_at ? 'Cette mini-app a été supprimée.' : 'Cette mini-app a expiré ; son contenu et ses réponses ont été effacés.');
    return row;
  }

  summary(row: MiniAppRow): MiniAppSummary {
    const responseCount = (this.db.prepare('SELECT COUNT(*) AS n FROM mini_app_responses WHERE app_id = ?').get(row.id) as { n: number }).n;
    return { id: row.id, kind: row.kind, title: row.title, description: row.description, creatorId: row.creator_id,
      createdAt: row.created_at, expiresAt: row.expires_at, state: row.deleted_at !== null ? 'deleted' : row.purged_at !== null ? 'expired' : row.closed_at !== null ? 'closed' : 'active', responseCount };
  }

  list(roomId: number): MiniAppSummary[] {
    this.expire();
    return (this.db.prepare('SELECT * FROM mini_apps WHERE room_id = ? ORDER BY created_at DESC, id LIMIT 80').all(roomId) as unknown as MiniAppRow[]).map((row) => this.summary(row));
  }

  attachMessage(roomId: number, id: string, messageId: number): void {
    this.db.prepare('UPDATE mini_apps SET message_id = ? WHERE id = ? AND room_id = ?').run(messageId, id, roomId);
  }

  forMessage(roomId: number, messageId: number): MiniAppSummary[] {
    this.expire();
    return (this.db.prepare('SELECT * FROM mini_apps WHERE room_id = ? AND message_id = ?').all(roomId, messageId) as unknown as MiniAppRow[]).map((row) => this.summary(row));
  }

  private responses(id: string): ResponseRow[] {
    return this.db.prepare('SELECT * FROM mini_app_responses WHERE app_id = ? ORDER BY updated_at, user_id').all(id) as unknown as ResponseRow[];
  }

  detail(roomId: number, id: string, userId: number, moderator: boolean) {
    const row = this.available(roomId, id); const spec = JSON.parse(row.definition) as Definition;
    const rows = this.responses(id); const canManage = moderator || row.creator_id === userId;
    const mine = rows.find((r) => r.user_id === userId);
    const slots = (spec.slots ?? []).map((slot) => {
      const votes = rows.map((r) => (JSON.parse(r.answers) as Answers)[slot.id]);
      const yes = votes.filter((v) => v === 'yes').length; const maybe = votes.filter((v) => v === 'maybe').length;
      return { ...slot, yes, maybe, no: votes.length - yes - maybe };
    }).sort((a, b) => b.yes - a.yes || a.no - b.no || b.maybe - a.maybe || a.startsAt - b.startsAt);
    return { app: this.summary(row), spec, canManage, ownAnswers: mine ? JSON.parse(mine.answers) as Answers : null,
      results: { slots, selectedSlot: row.selected_slot, responses: canManage || spec.kind === 'availability'
        ? rows.map((r) => ({ userId: r.user_id, name: r.name, answers: JSON.parse(r.answers) as Answers, updatedAt: r.updated_at })) : [] } };
  }

  submit(roomId: number, id: string, userId: number, name: string, value: unknown): void {
    const row = this.available(roomId, id);
    if (row.closed_at !== null) throw new MiniAppError(409, 'Les réponses sont closes.');
    const answers = JSON.stringify(validateAnswers(JSON.parse(row.definition) as Definition, value));
    const old = this.db.prepare('SELECT bytes FROM mini_app_responses WHERE app_id = ? AND user_id = ?').get(id, userId) as { bytes: number } | undefined;
    if (!old && this.responses(id).length >= limits.responses) throw new MiniAppError(409, 'Cette mini-app a atteint 200 réponses.');
    const bytes = Buffer.byteLength(answers) + Buffer.byteLength(name);
    if (this.usedBytes() - (old?.bytes ?? 0) + bytes > limits.totalBytes) throw new MiniAppError(507, 'Quota global des mini-apps atteint.');
    this.db.prepare('INSERT INTO mini_app_responses (app_id,user_id,name,answers,bytes,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(app_id,user_id) DO UPDATE SET name=excluded.name, answers=excluded.answers, bytes=excluded.bytes, updated_at=excluded.updated_at')
      .run(id, userId, name.slice(0, 100), answers, bytes, this.now());
  }

  renew(roomId: number, id: string, ttlHours: number): void {
    this.available(roomId, id);
    if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > limits.maxTtlHours) throw new MiniAppError(400, 'Durée comprise entre 1 heure et 30 jours requise.');
    this.db.prepare('UPDATE mini_apps SET expires_at = ? WHERE id = ? AND room_id = ?').run(this.now() + ttlHours * 3_600_000, id, roomId);
  }

  close(roomId: number, id: string, slotId?: string): void {
    const row = this.available(roomId, id);
    if (row.closed_at !== null) throw new MiniAppError(409, 'Les réponses sont déjà closes.');
    if (slotId && !(JSON.parse(row.definition) as Definition).slots?.some((slot) => slot.id === slotId)) throw new MiniAppError(400, 'Créneau invalide.');
    this.db.prepare('UPDATE mini_apps SET closed_at = ?, selected_slot = ? WHERE id = ? AND room_id = ?').run(this.now(), slotId ?? null, id, roomId);
  }

  delete(roomId: number, id: string): void {
    this.get(roomId, id);
    this.db.prepare('DELETE FROM mini_app_responses WHERE app_id = ?').run(id);
    this.db.prepare('DELETE FROM mini_app_assets WHERE app_id = ?').run(id);
    this.db.prepare("UPDATE mini_apps SET definition='{}', description='', bytes=0, selected_slot=NULL, purged_at=?, deleted_at=? WHERE id=? AND room_id=?")
      .run(this.now(), this.now(), id, roomId);
  }
}

export class MiniAppGeneration {
  private active = false;
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active) throw new MiniAppError(429, 'Une mini-app est déjà en cours de génération sur le serveur. Réessayer dans un instant.');
    this.active = true;
    try { return await task(); } finally { this.active = false; }
  }
}
