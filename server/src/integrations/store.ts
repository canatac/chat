import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export class IntegrationError extends Error { constructor(readonly statusCode: number, message: string, readonly retryAfter?: number) { super(message); } }
export interface TokenRow { id: string; room_id: number; created_by: number; name: string; prefix: string; token_hash: string; created_at: number; expires_at: number; revoked_at: number | null; last_used_at: number | null }
export const INTEGRATION_LIMITS = { roomTokens: 10, globalTokens: 100, tokenPerMinute: 30, roomPerMinute: 60, globalPerMinute: 120, recipients: 100, bodyBytes: 16 * 1024 } as const;
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export class IntegrationTokens {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS integration_tokens (
      id TEXT PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id), created_by INTEGER NOT NULL REFERENCES accounts(id),
      name TEXT NOT NULL, prefix TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, revoked_at INTEGER, last_used_at INTEGER
    ); CREATE INDEX IF NOT EXISTS idx_integration_room ON integration_tokens(room_id, created_at);
    CREATE TABLE IF NOT EXISTS integration_rate (bucket TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL);`);
  }
  public(row: TokenRow) { return { id: row.id, name: row.name, prefix: row.prefix, roomId: row.room_id, createdBy: row.created_by,
    createdAt: row.created_at, expiresAt: row.expires_at, revokedAt: row.revoked_at, lastUsedAt: row.last_used_at,
    scopes: ['notifications:write', 'members:read'] }; }
  list(roomId: number) { return (this.db.prepare('SELECT * FROM integration_tokens WHERE room_id=? ORDER BY created_at DESC,id LIMIT 80').all(roomId) as unknown as TokenRow[]).map((row) => this.public(row)); }
  create(roomId: number, creator: number, name: string, days: number) {
    const now = this.now();
    const count = this.db.prepare('SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN room_id=? THEN 1 ELSE 0 END),0) AS room FROM integration_tokens WHERE revoked_at IS NULL AND expires_at>?').get(roomId, now) as { total: number; room: number };
    if (count.total >= INTEGRATION_LIMITS.globalTokens || count.room >= INTEGRATION_LIMITS.roomTokens) throw new IntegrationError(409, 'Limite de tokens actifs atteinte : 10 par salon et 100 pour le serveur. Révoquer un token inutilisé.');
    this.db.prepare('DELETE FROM integration_tokens WHERE id IN (SELECT id FROM integration_tokens WHERE revoked_at IS NOT NULL OR expires_at<=? ORDER BY created_at DESC LIMIT -1 OFFSET 500)').run(now);
    const token = 'chrn_' + randomBytes(32).toString('base64url'), id = randomUUID();
    this.db.prepare('INSERT INTO integration_tokens (id,room_id,created_by,name,prefix,token_hash,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, roomId, creator, name, token.slice(0, 12), digest(token), now, now + days * 86_400_000);
    const row = this.db.prepare('SELECT * FROM integration_tokens WHERE id=?').get(id) as unknown as TokenRow;
    return { token, integration: this.public(row) };
  }
  revoke(roomId: number, id: string): void {
    const row = this.db.prepare('SELECT id FROM integration_tokens WHERE id=? AND room_id=?').get(id, roomId);
    if (!row) throw new IntegrationError(404, 'Token introuvable dans ce salon.');
    this.db.prepare('UPDATE integration_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE id=?').run(this.now(), id);
  }
  authenticate(token: string): TokenRow {
    if (!/^chrn_[A-Za-z0-9_-]{43}$/.test(token)) throw new IntegrationError(401, 'Access token invalide, expiré ou révoqué.');
    const row = this.db.prepare('SELECT * FROM integration_tokens WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?').get(digest(token), this.now()) as unknown as TokenRow | undefined;
    if (!row) throw new IntegrationError(401, 'Access token invalide, expiré ou révoqué.');
    return row;
  }
  consume(token: TokenRow): void {
    const now = this.now(), windowStart = Math.floor(now / 60_000) * 60_000;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const buckets: [string, number][] = [['token:' + token.id, INTEGRATION_LIMITS.tokenPerMinute], ['room:' + token.room_id, INTEGRATION_LIMITS.roomPerMinute], ['server', INTEGRATION_LIMITS.globalPerMinute]];
      for (const [bucket, limit] of buckets) {
        const row = this.db.prepare('SELECT window_start,count FROM integration_rate WHERE bucket=?').get(bucket) as { window_start: number; count: number } | undefined;
        const count = row?.window_start === windowStart ? row.count : 0;
        if (count >= limit) throw new IntegrationError(429, 'Limite de requêtes de notification atteinte. Réessayer après le délai indiqué.', Math.max(1, Math.ceil((windowStart + 60_000 - now) / 1000)));
        this.db.prepare('INSERT INTO integration_rate (bucket,window_start,count) VALUES (?,?,?) ON CONFLICT(bucket) DO UPDATE SET window_start=excluded.window_start,count=excluded.count').run(bucket, windowStart, count + 1);
      }
      this.db.prepare('UPDATE integration_tokens SET last_used_at=? WHERE id=?').run(now, token.id);
      this.db.prepare('DELETE FROM integration_rate WHERE window_start<?').run(windowStart - 120_000);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
