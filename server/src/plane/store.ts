import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { PlaneError, uuid } from './client.js';

export const date = z.string().regex(/^\d{4}-\d\d-\d\d$/).refine(v => {
  const d = new Date(v);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
});
export const actionInput = z.object({
  id: uuid.optional(), title: z.string().trim().min(1).max(400),
  owner: z.number().int().positive().nullable(), due: date.nullable(),
  destination: z.enum(['backlog', 'todo', 'hold', 'skip', 'link']),
  link: z.string().trim().max(80).default(''),
}).strict();
export type Input = z.infer<typeof actionInput>;
export type Source = { kind: 'notes'; ref: string; at: number } |
  { kind: 'report' | 'transcript'; file: number; parent: number | null; offset: number; length: number };
export interface Action extends Input {
  id: string;
  source?: Source;
  original?: string;
  status: 'draft' | 'queued' | 'error' | 'done';
  actor?: number;
  batchId?: string;
  approvedAt?: number;
  assignee?: string | null;
  assignOnPlan?: boolean;
  cycle?: string | null;
  initialState?: string;
  targetState?: string;
  attempted?: boolean;
  ticket?: string;
  code?: string;
  error?: string;
  retryAfter?: number;
  step?: string;
  verifiedAt?: number;
}
export interface Review {
  callId: number;
  revision: number;
  scope: string;
  actions: Action[];
  scanned: number[];
  cycle: string | null;
  batch?: string;
  warning?: string;
}
export const draft = (input: Input, source?: Source): Action =>
  ({ ...input, id: randomUUID(), status: 'draft', source, original: source ? input.title : undefined });
export const busy = (r: Review) => r.actions.some(a => a.status === 'queued');
export const conflict = () => new PlaneError('La revue a changé. Actualisez-la avant de continuer.', 409);

// Une base SQLite par salon. La révision inclut les décisions, la file de
// publication et le dernier point de reprise de chaque UUID d’action.
export class PlaneStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS plane_reviews (
      call_id INTEGER PRIMARY KEY REFERENCES calls(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, queued INTEGER NOT NULL, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plane_accounts (
      scope TEXT PRIMARY KEY, version INTEGER NOT NULL, members TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plane_notices (
      batch TEXT PRIMARY KEY, call_id INTEGER NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
      scope TEXT NOT NULL, revision INTEGER NOT NULL, updated INTEGER NOT NULL,
      done INTEGER NOT NULL, failed INTEGER NOT NULL, waiting INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plane_seen (
      batch TEXT NOT NULL REFERENCES plane_notices(batch) ON DELETE CASCADE,
      viewer INTEGER NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(batch,viewer)
    )`);
  }

  get(callId: number, scope: string): Review {
    const row = this.db.prepare('SELECT body FROM plane_reviews WHERE call_id=?').get(callId);
    if (!row) return { callId, revision: 0, scope, actions: [], scanned: [], cycle: null };
    const r: Review = JSON.parse(String(row.body));
    if (r.scope !== scope) throw new PlaneError('Le projet lié à cet appel a changé. Rétablissez la configuration initiale.', 409);
    return r;
  }

  save(r: Review, batchId?: string) {
    const rev = r.revision + 1;
    const result = this.db.prepare(`INSERT INTO plane_reviews(call_id,revision,queued,body) VALUES (?,?,?,?)
      ON CONFLICT(call_id) DO UPDATE SET revision=excluded.revision,queued=excluded.queued,body=excluded.body
      WHERE plane_reviews.revision=?`)
      .run(r.callId, rev, Number(busy(r)), JSON.stringify({ ...r, revision: rev }), r.revision);
    if (!result.changes) throw conflict();
    r.revision = rev;
    if (batchId) {
      const items = r.actions.filter(a => a.batchId === batchId);
      const count = (status: Action['status']) => items.filter(a => a.status === status).length;
      this.db.prepare(`INSERT INTO plane_notices(batch,call_id,scope,revision,updated,done,failed,waiting)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(batch) DO UPDATE SET revision=excluded.revision,updated=excluded.updated,
        done=excluded.done,failed=excluded.failed,waiting=excluded.waiting`)
        .run(batchId, r.callId, r.scope, rev, Date.now(), count('done'), count('error'), count('queued'));
    }
  }

  notices(scope: string, user: number) {
    return this.db.prepare(`SELECT n.batch,n.call_id AS callId,n.revision,n.updated,n.done,n.failed,n.waiting,
      COALESCE(s.revision=n.revision,0) AS seen FROM plane_notices n
      LEFT JOIN plane_seen s ON s.batch=n.batch AND s.viewer=?
      WHERE n.scope=? ORDER BY n.updated DESC LIMIT 50`).all(user, scope) as unknown as {
      batch: string; callId: number; revision: number; updated: number; done: number; failed: number; waiting: number; seen: number;
    }[];
  }

  markSeen(batch: string, user: number, revision: number) {
    this.db.prepare('INSERT OR REPLACE INTO plane_seen(batch,viewer,revision) VALUES(?,?,?)').run(batch, user, revision);
  }

  pending() {
    return this.db.prepare('SELECT call_id FROM plane_reviews WHERE queued=1 ORDER BY call_id').all().map(row => Number(row.call_id));
  }

  accounts(scope: string): { version: number; links: Record<string, string> } {
    const row = this.db.prepare('SELECT version,members FROM plane_accounts WHERE scope=?').get(scope);
    return row ? { version: Number(row.version), links: JSON.parse(String(row.members)) } : { version: 0, links: {} };
  }

  map(scope: string, version: number, links: Record<string, string>) {
    if (this.accounts(scope).version !== version) throw new PlaneError('Les correspondances ont changé. Actualisez la liste.', 409);
    this.db.prepare('INSERT OR REPLACE INTO plane_accounts(scope,version,members) VALUES(?,?,?)')
      .run(scope, version + 1, JSON.stringify(links));
  }

  reports(callId: number) {
    return this.db.prepare(`SELECT f.id, f.source_file_id AS parent FROM files f
      JOIN files t ON t.id=f.source_file_id AND t.call_id=f.call_id AND t.meeting_artifact='transcript'
      WHERE f.call_id=? AND f.meeting_artifact='report' AND f.document_status='ready'
      GROUP BY f.source_file_id HAVING f.id=max(f.id) ORDER BY f.id DESC LIMIT 50`).all(callId) as unknown as { id: number; parent: number }[];
  }
}
