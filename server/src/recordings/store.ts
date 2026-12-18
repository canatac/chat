import type { DatabaseSync } from 'node:sqlite';

export interface RecordingSegment {
  recording_id: string;
  idx: number;
  path: string;
  size: number;
  hash: string;
  mime: string;
  transcript: string | null;
  duration: number | null;
  error: string | null;
  created_at: number;
}

interface RecentRecording {
  id: string;
  callId: number;
  createdAt: number;
  ownerId: number;
  owner: string;
  segments: number;
  bytes: number;
  fileId: number | null;
}

export interface CallAssistance {
  call_id: number;
  enabled: number;
  owner_id: number;
  last_run_at: number;
  transcript_chars: number;
  notes: string;
  last_question: string | null;
}

/** Segments audio autonomes, repris après redémarrage, isolés par base de salon. */
export class RecordingStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS recording_segments (
        recording_id TEXT NOT NULL REFERENCES recordings(id),
        idx INTEGER NOT NULL,
        path TEXT NOT NULL,
        size INTEGER NOT NULL,
        hash TEXT NOT NULL,
        mime TEXT NOT NULL,
        transcript TEXT,
        duration REAL,
        error TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (recording_id, idx)
      );
      CREATE TABLE IF NOT EXISTS call_assistance (
        call_id INTEGER PRIMARY KEY REFERENCES calls(id),
        enabled INTEGER NOT NULL DEFAULT 0,
        owner_id INTEGER NOT NULL REFERENCES users(id),
        last_run_at INTEGER NOT NULL DEFAULT 0,
        transcript_chars INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '{}',
        last_question TEXT
      );
      CREATE TABLE IF NOT EXISTS call_messages (
        call_id INTEGER NOT NULL REFERENCES calls(id),
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        PRIMARY KEY (call_id, message_id)
      );
    `);
  }

  list(id: string): RecordingSegment[] {
    return this.db.prepare('SELECT * FROM recording_segments WHERE recording_id = ? ORDER BY idx').all(id) as unknown as RecordingSegment[];
  }

  add(segment: Omit<RecordingSegment, 'transcript' | 'duration' | 'error' | 'created_at'>): void {
    this.db.prepare('INSERT INTO recording_segments (recording_id, idx, path, size, hash, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(segment.recording_id, segment.idx, segment.path, segment.size, segment.hash, segment.mime, Date.now());
  }

  transcribed(id: string, idx: number, text: string, duration: number | null): void {
    this.db.prepare('UPDATE recording_segments SET transcript = ?, duration = ?, error = NULL WHERE recording_id = ? AND idx = ?')
      .run(text, duration, id, idx);
  }

  failed(id: string, idx: number, error: string): void {
    this.db.prepare('UPDATE recording_segments SET error = ? WHERE recording_id = ? AND idx = ?').run(error.slice(0, 300), id, idx);
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM recording_segments WHERE recording_id = ?').run(id);
  }

  forgetText(fileId: number): void {
    this.db.prepare('UPDATE recording_segments SET transcript = NULL, error = NULL WHERE recording_id IN (SELECT id FROM recordings WHERE file_id = ?)').run(fileId);
  }

  removeFile(fileId: number): void {
    this.db.prepare('DELETE FROM recording_segments WHERE recording_id IN (SELECT id FROM recordings WHERE file_id = ?)').run(fileId);
  }

  // Ne pas charger les transcriptions ni ressusciter une prise supprimée.
  recent(): RecentRecording[] {
    return this.db.prepare(`SELECT r.id, r.call_id AS callId, r.created_at AS createdAt,
      r.user_id AS ownerId, u.name AS owner, r.file_id AS fileId,
      (SELECT COUNT(*) FROM recording_segments s WHERE s.recording_id=r.id) AS segments,
      (SELECT COALESCE(SUM(size),0) FROM recording_segments s WHERE s.recording_id=r.id) AS bytes
      FROM recordings r JOIN calls c ON c.id=r.call_id JOIN users u ON u.id=r.user_id
      WHERE c.ended_at IS NOT NULL AND (r.file_id IS NOT NULL OR
        EXISTS (SELECT 1 FROM recording_segments s WHERE s.recording_id=r.id))
      ORDER BY r.created_at DESC, r.rowid DESC LIMIT 20`).all() as unknown as RecentRecording[];
  }

  callTranscript(callId: number): string {
    const rows = this.db.prepare('SELECT s.transcript FROM recording_segments s JOIN recordings r ON r.id = s.recording_id WHERE r.call_id = ? AND s.transcript IS NOT NULL ORDER BY r.created_at, s.idx')
      .all(callId) as { transcript: string }[];
    return rows.map((row) => row.transcript).join('\n\n');
  }

  assistance(callId: number): CallAssistance | undefined {
    return this.db.prepare('SELECT * FROM call_assistance WHERE call_id = ?').get(callId) as unknown as CallAssistance | undefined;
  }

  enable(callId: number, userId: number, enabled: boolean): void {
    this.db.prepare('INSERT INTO call_assistance (call_id, owner_id, enabled) VALUES (?, ?, ?) ON CONFLICT(call_id) DO UPDATE SET enabled = excluded.enabled, owner_id = excluded.owner_id')
      .run(callId, userId, enabled ? 1 : 0);
  }

  checkpoint(callId: number, chars: number, notes: string, question: string | null): void {
    this.db.prepare('UPDATE call_assistance SET last_run_at = ?, transcript_chars = ?, notes = ?, last_question = COALESCE(?, last_question) WHERE call_id = ?')
      .run(Date.now(), chars, notes, question, callId);
  }

  linkMessage(callId: number, messageId: number, kind: 'chat' | 'answer' | 'question'): void {
    this.db.prepare('INSERT OR IGNORE INTO call_messages (call_id, message_id, kind) VALUES (?, ?, ?)').run(callId, messageId, kind);
    if (kind === 'answer') this.db.prepare('UPDATE call_assistance SET last_question = NULL WHERE call_id = ?').run(callId);
  }

  writtenContext(callId: number): string {
    const rows = this.db.prepare('SELECT u.name, m.content, c.kind FROM call_messages c JOIN messages m ON m.id = c.message_id JOIN users u ON u.id = m.user_id WHERE c.call_id = ? ORDER BY m.id DESC LIMIT 100')
      .all(callId) as { name: string; content: string; kind: string }[];
    return rows.reverse().map((r) => `${r.name} [${r.kind}] : ${r.content}`).join('\n').slice(-24000);
  }

  context(callId: number, includeTranscript = true): string {
    const state = this.assistance(callId);
    const transcript = includeTranscript ? this.callTranscript(callId) : '';
    return [transcript ? 'Transcription cumulée de l’appel (fin récente) :\n' + transcript.slice(-28000) : '',
      state?.notes && state.notes !== '{}' ? 'Notes provisoires de l’assistant, à vérifier et à rapprocher des propos des participants :\n' + state.notes : '',
      'Questions et échanges écrits associés à l’appel :\n' + this.writtenContext(callId)].filter(Boolean).join('\n\n');
  }
}
