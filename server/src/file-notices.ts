import type { DatabaseSync } from 'node:sqlite';
import type { DB, FileRow, RecordingRow } from './db.js';

export type FileStage = 'added' | 'queued' | 'analysis' | 'upload' | 'assembly' | 'transcription' | 'report' | 'summary';
export type FileState = 'running' | 'done' | 'failed';

interface Notice {
  id: number;
  fileId: number | null;
  callId: number | null;
  name: string | null;
  stage: FileStage;
  state: FileState;
  updatedAt: number;
  readAt: number | null;
  resultId: number | null;
}

// Une seule ligne par destinataire et par fichier source. Un nouvel identifiant à
// chaque étape empêche un accusé de lecture tardif de masquer le résultat suivant.
export class FileNoticeStore {
  constructor(private readonly sql: DatabaseSync) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS file_notices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient_id INTEGER NOT NULL,
        file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
        recording_id TEXT REFERENCES recordings(id) ON DELETE CASCADE,
        result_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
        stage TEXT NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL, read_at INTEGER,
        CHECK(file_id IS NOT NULL OR recording_id IS NOT NULL),
        UNIQUE(recipient_id, file_id), UNIQUE(recipient_id, recording_id)
      );
      CREATE INDEX IF NOT EXISTS idx_notices_recipient ON file_notices(recipient_id,id DESC);
      CREATE INDEX IF NOT EXISTS idx_notices_files ON file_notices(file_id);
    `);
  }

  interrupted() {
    // Les analyses documentaires sont reprises par DocumentQueue au démarrage.
    this.sql.prepare(`UPDATE file_notices SET state='failed', updated_at=?, read_at=NULL
      WHERE state='running' AND stage NOT IN ('analysis','queued')`).run(Date.now());
  }

  attendees(callId: number): number[] {
    return this.sql.prepare('SELECT user_id FROM call_attendance WHERE call_id=?').all(callId).map(row => Number(row.user_id));
  }

  replace(recipients: number[], fileId: number | null, recordingId: string | null, stage: FileStage,
    state: FileState, resultId: number | null) {
    const insert = this.sql.prepare(`INSERT OR REPLACE INTO file_notices
      (recipient_id,file_id,recording_id,stage,state,result_id,updated_at) VALUES (?,?,?,?,?,?,?)`);
    const trim = this.sql.prepare(`DELETE FROM file_notices WHERE id IN (SELECT id FROM file_notices
      WHERE recipient_id=? AND state!='running' ORDER BY id DESC LIMIT -1 OFFSET 100)`);
    const now = Date.now();
    for (const id of recipients) {
      insert.run(id, fileId, recordingId, stage, state, resultId, now);
      if (state !== 'running') trim.run(id);
    }
  }

  list(userId: number) {
    return this.sql.prepare(`SELECT n.id, n.file_id AS fileId, COALESCE(f.call_id,r.call_id) AS callId,
      f.name, n.stage, n.state, n.result_id AS resultId, n.updated_at AS updatedAt, n.read_at AS readAt
      FROM file_notices n LEFT JOIN files f ON f.id=n.file_id LEFT JOIN recordings r ON r.id=n.recording_id
      WHERE n.recipient_id=? ORDER BY (n.state='running') DESC, n.id DESC`).all(userId) as unknown as Notice[];
  }

  markRead(userId: number, ids: number[]) {
    const read = this.sql.prepare("UPDATE file_notices SET read_at=? WHERE recipient_id=? AND id=? AND read_at IS NULL AND state!='running'");
    const now = Date.now();
    for (const id of ids) read.run(now, userId, id);
  }
}

export class FileNotices {
  private uploads = new Map<string, NodeJS.Timeout>();
  constructor(private readonly db: DB, private readonly audience: (callId: number | null) => number[],
    private readonly notify: (userId: number) => void) {
    db.fileNotices.interrupted();
  }

  private send(file: FileRow | undefined, take: RecordingRow | undefined, stage: FileStage, state: FileState, resultId?: number) {
    // Un échec de la cloche ne doit pas faire échouer une sauvegarde déjà effectuée.
    try {
      const recipients = this.audience(file?.call_id ?? take?.call_id ?? null);
      this.db.transaction(() => this.db.fileNotices.replace(recipients, file?.id ?? null, take?.id ?? null, stage, state, resultId ?? null));
      for (const id of recipients) this.notify(id);
    } catch (error) {
      console.warn('Notification de fichier indisponible', stage, state, error instanceof Error ? error.name : 'erreur');
    }
  }

  file(file: FileRow, stage: FileStage, state: FileState, resultId?: number) {
    // La transcription et le compte rendu automatiques restent dans la carte de l’audio.
    const source = file.meeting_artifact === 'transcript' && file.source_file_id
      ? this.db.getFileById(file.source_file_id) : undefined;
    const root = source ?? this.db.getFileById(file.id);
    if (!root) return;
    const take = root.meeting_artifact === 'recording' ? this.db.getRecordingByFile(root.id) : undefined;
    if (take) this.clear(take.id);
    this.send(root, take, stage, state, resultId);
  }

  document(file: FileRow) {
    if (file.meeting_artifact || file.source_file_id || file.document_status === 'media') return;
    const status = file.document_status;
    this.file(file, status === 'pending' ? 'queued' : 'analysis',
      status === 'blocked' ? 'failed' : status === 'ready' ? 'done' : 'running');
  }

  // Le navigateur garde la responsabilité de clôturer. Une alerte d’envoi
  // interrompu laisse la prise ouverte pour les morceaux tardifs.
  wait(id: string) {
    const take = this.db.getRecording(id);
    if (!take || take.file_id) return;
    if (!this.uploads.has(id)) this.send(undefined, take, 'upload', 'running');
    this.clear(id);
    this.uploads.set(id, setTimeout(() => {
      this.uploads.delete(id);
      if (!this.db.getRecording(id)?.file_id) this.send(undefined, take, 'upload', 'failed');
    }, 120_000).unref());
  }

  received(id: string) {
    if (this.uploads.has(id)) this.wait(id);
  }

  assembly(take: RecordingRow, state: 'running' | 'failed') {
    this.clear(take.id);
    this.send(undefined, take, 'assembly', state);
  }

  private clear(id: string) {
    clearTimeout(this.uploads.get(id));
    this.uploads.delete(id);
  }

  close() {
    for (const timer of this.uploads.values()) clearTimeout(timer);
    this.uploads.clear();
  }
}
