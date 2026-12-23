import { readNotes, type Passage } from './live.js';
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

export interface MicrophoneTrack {
  user_id: number;
  name: string;
  path: string;
  offset_ms: number;
  transcript: string | null;
}

// Un nom de secours fournit un candidat, jamais une preuve de rattachement.
export interface ImportedCopy {
  id: number;
  callId: number;
  recordingId: string;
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
      CREATE INDEX IF NOT EXISTS idx_recordings_call ON recordings(call_id);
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
      CREATE TABLE IF NOT EXISTS server_recordings (
        recording_id TEXT PRIMARY KEY REFERENCES recordings(id),
        warning TEXT
      );
      CREATE TABLE IF NOT EXISTS recording_tracks (
        recording_id TEXT NOT NULL,
        idx INTEGER NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id),
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        offset_ms INTEGER NOT NULL,
        transcript TEXT,
        PRIMARY KEY (recording_id, idx, user_id),
        FOREIGN KEY (recording_id, idx) REFERENCES recording_segments(recording_id, idx) ON DELETE CASCADE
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

  startServer(id: string) {
    this.db.prepare('INSERT INTO server_recordings(recording_id) VALUES (?)').run(id);
  }

  serverTake(id: string) {
    return this.db.prepare('SELECT warning FROM server_recordings WHERE recording_id=?').get(id) as { warning: string | null } | undefined;
  }

  warn(id: string, warning: string) {
    this.db.prepare('UPDATE server_recordings SET warning=? WHERE recording_id=?').run(warning, id);
  }

  // La suppression du WebM supprime aussi les segments, donc exclut la reprise.
  interrupted() {
    return this.db.prepare(`SELECT r.id FROM recordings r JOIN server_recordings t ON t.recording_id=r.id
      WHERE r.file_id IS NULL AND EXISTS (SELECT 1 FROM recording_segments s WHERE s.recording_id=r.id)`)
      .all() as { id: string }[];
  }

  addTrack(id: string, idx: number, track: Omit<MicrophoneTrack, 'transcript'>) {
    this.db.prepare(`INSERT INTO recording_tracks(recording_id, idx, user_id, name, path, offset_ms)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, idx, track.user_id, track.name, track.path, track.offset_ms);
  }

  tracks(id: string, idx: number) {
    return this.db.prepare(`SELECT user_id, name, path, offset_ms, transcript FROM recording_tracks
      WHERE recording_id=? AND idx=? ORDER BY offset_ms, user_id`).all(id, idx) as unknown as MicrophoneTrack[];
  }

  trackPaths(id: string) {
    return (this.db.prepare('SELECT path FROM recording_tracks WHERE recording_id=?').all(id) as { path: string }[]).map(t => t.path);
  }

  saveTrackText(id: string, idx: number, userId: number, text: string) {
    this.db.prepare('UPDATE recording_tracks SET transcript=? WHERE recording_id=? AND idx=? AND user_id=?')
      .run(text, id, idx, userId);
  }

  resetTranscripts(id: string) {
    this.db.prepare('UPDATE recording_tracks SET transcript=NULL WHERE recording_id=?').run(id);
    this.db.prepare('UPDATE recording_segments SET transcript=NULL, error=NULL WHERE recording_id=?').run(id);
  }

  list(id: string): RecordingSegment[] {
    return this.db.prepare('SELECT * FROM recording_segments WHERE recording_id = ? ORDER BY idx').all(id) as unknown as RecordingSegment[];
  }

  // Le chemin fréquent (dépôt et progression) ne recharge pas le texte de toute la réunion.
  status(id: string) {
    return this.db.prepare(`SELECT COUNT(*) AS segments, COALESCE(SUM(size),0) AS bytes,
      COUNT(transcript) AS transcribed, COUNT(error) AS failed
      FROM recording_segments WHERE recording_id=?`).get(id) as unknown as {
      segments: number; bytes: number; transcribed: number; failed: number;
    };
  }

  matches(id: string, index: number, hash: string, size: number) {
    return !!this.db.prepare('SELECT 1 FROM recording_segments WHERE recording_id=? AND idx=? AND hash=? AND size=?')
      .get(id, index, hash, size);
  }

  nextPending(id: string, last: number, retry: boolean) {
    return this.db.prepare(`SELECT idx, path, mime, size FROM recording_segments
      WHERE recording_id=? AND idx>? AND transcript IS NULL AND (? OR error IS NULL)
      ORDER BY idx LIMIT 1`).get(id, last, Number(retry)) as Pick<RecordingSegment, 'idx' | 'path' | 'mime' | 'size'> | undefined;
  }

  // La vérification d’une copie ne charge jamais le texte des segments.
  manifest(id: string) {
    return this.db.prepare('SELECT idx,path,size,mime,hash FROM recording_segments WHERE recording_id=? ORDER BY idx')
      .all(id) as unknown as Pick<RecordingSegment, 'idx' | 'path' | 'size' | 'mime' | 'hash'>[];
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

  private forgetDraft(fileId: number) {
    this.db.prepare(`UPDATE call_assistance SET notes='{}', transcript_chars=0, last_question=NULL
      WHERE call_id IN (SELECT call_id FROM recordings WHERE file_id=?)`).run(fileId);
  }

  forgetText(fileId: number): void {
    this.forgetDraft(fileId);
    for (const take of this.db.prepare('SELECT id FROM recordings WHERE file_id=?').all(fileId)) this.resetTranscripts(String(take.id));
  }

  removeFile(fileId: number): void {
    this.forgetDraft(fileId);
    this.db.prepare('DELETE FROM recording_segments WHERE recording_id IN (SELECT id FROM recordings WHERE file_id = ?)').run(fileId);
  }

  importedCopies(callId: number): ImportedCopy[] {
    // Exports de secours de la VM et copies privées téléchargées depuis l’appel.
    // Un import peut appartenir à un autre participant que l’auteur de REC.
    return this.db.prepare(`SELECT a.id, r.call_id AS callId, r.id AS recordingId
      FROM recordings r JOIN files a ON a.name COLLATE NOCASE IN (
        'appel-' || r.call_id || '.webm',
        'appel-' || r.call_id || '-copie-' || r.created_at || '.webm')
      WHERE r.call_id=? AND r.file_id IS NULL AND a.created_at >= r.created_at
        AND a.call_id IS NULL AND a.meeting_artifact IS NULL AND a.document_status='media'
        AND EXISTS (SELECT 1 FROM recording_segments s WHERE s.recording_id=r.id)
        AND EXISTS (SELECT 1 FROM files t JOIN users u ON u.id=t.user_id
          WHERE t.source_file_id=a.id AND t.meeting_artifact='transcript' AND t.call_id IS NULL AND u.is_bot=1)
      GROUP BY a.id HAVING count(*)=1 ORDER BY a.id DESC`).all(callId) as unknown as ImportedCopy[];
  }

  linkVerifiedCopy(copy: ImportedCopy) {
    // Ne jamais renseigner recordings.file_id : la prise peut encore recevoir sa fin.
    this.db.prepare("UPDATE files SET call_id=?, meeting_artifact='recording' WHERE id=? AND call_id IS NULL")
      .run(copy.callId, copy.id);
    this.db.prepare(`UPDATE files SET call_id=? WHERE source_file_id=? AND call_id IS NULL
      AND meeting_artifact='transcript' AND user_id IN (SELECT id FROM users WHERE is_bot=1)`).run(copy.callId, copy.id);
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

  // Fenêtre bornée, complétée par les passages plus anciens encore cités.
  // Les identifiants n'ont de sens qu'au sein de cet appel actif.
  livePassages(callId: number, sources: string[], count = 120): Passage[] {
    const refs = JSON.stringify(sources);
    const audio = this.db.prepare(`WITH recent AS (
      SELECT s.rowid AS id FROM recordings r JOIN recording_segments s ON s.recording_id=r.id
      WHERE r.call_id=? ORDER BY s.rowid DESC LIMIT ?
    )
    SELECT 's'||s.rowid AS id, COALESCE(prev.created_at, r.created_at) AS at,
      EXISTS (SELECT 1 FROM server_recordings t WHERE t.recording_id=r.id) AS microphones,
      NULL AS author, substr(s.transcript,1,2400) AS text, s.error IS NOT NULL AS failed
    FROM recording_segments s JOIN recordings r ON r.id=s.recording_id
    LEFT JOIN recording_segments prev ON prev.recording_id=s.recording_id AND prev.idx=s.idx-1
    WHERE r.call_id=? AND s.rowid IN (SELECT id FROM recent UNION ALL
      SELECT CAST(substr(value,2) AS INTEGER) FROM json_each(?) WHERE value LIKE 's%')`)
      .all(callId, count, callId, refs) as unknown as Passage[];
    const answers = this.db.prepare(`SELECT 'm'||m.id AS id, m.created_at AS at, COALESCE(u.display_name,u.name) AS author,
      substr(m.content,1,1600) AS text, 0 AS failed
      FROM call_messages c JOIN messages m ON m.id=c.message_id JOIN users u ON u.id=m.user_id
      WHERE c.call_id=? AND c.kind='answer' AND m.id IN (
        SELECT message_id FROM (SELECT message_id FROM call_messages WHERE call_id=? AND kind='answer' ORDER BY message_id DESC LIMIT 20)
        UNION ALL SELECT CAST(substr(value,2) AS INTEGER) FROM json_each(?) WHERE value LIKE 'm%')`)
      .all(callId, callId, refs) as unknown as Passage[];
    return [...audio, ...answers].sort((a, b) => a.at - b.at);
  }

  // Après STOP, ne jamais afficher le résultat d'une ancienne prise en
  // attendant les derniers envois. Rester sur la même chaîne audio → TXT → CR.
  liveDocuments(callId: number) {
    return this.db.prepare(`WITH latest AS (
      SELECT file_id FROM recordings WHERE call_id=? ORDER BY rowid DESC LIMIT 1
    ), transcript AS (
      SELECT id FROM files WHERE source_file_id=(SELECT file_id FROM latest)
        AND call_id=? AND meeting_artifact='transcript' ORDER BY id DESC LIMIT 1
    )
    SELECT id, name, mime, size, call_id AS callId, source_file_id AS sourceFileId, meeting_artifact AS kind
      FROM files WHERE call_id=? AND (id=(SELECT id FROM transcript) OR
        id=(SELECT id FROM files WHERE source_file_id=(SELECT id FROM transcript)
          AND meeting_artifact='report' ORDER BY id DESC LIMIT 1))`).all(callId, callId, callId);
  }

  liveStats(callId: number) {
    return this.db.prepare(`SELECT COUNT(*) AS segments, COUNT(s.transcript) AS transcribed,
      COUNT(s.error) AS failed, COALESCE(SUM(length(s.transcript)),0) AS chars,
      COALESCE((SELECT MAX(message_id) FROM call_messages WHERE call_id=? AND kind='answer'),0) AS lastAnswer
      FROM recordings r JOIN recording_segments s ON s.recording_id=r.id WHERE r.call_id=?`)
      .get(callId, callId) as unknown as {segments: number; transcribed: number; failed: number; chars: number; lastAnswer: number};
  }

  saveEdit(callId: number, notes: string) {
    this.db.prepare('UPDATE call_assistance SET notes=? WHERE call_id=?').run(notes, callId);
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

  startAnalysis(callId: number) {
    this.db.prepare('UPDATE call_assistance SET last_run_at=? WHERE call_id=?').run(Date.now(), callId);
  }

  checkpoint(callId: number, chars: number, notes: string, question: string | null): void {
    this.db.prepare('UPDATE call_assistance SET transcript_chars = ?, notes = ?, last_question = COALESCE(?, last_question) WHERE call_id = ?')
      .run(chars, notes, question, callId);
  }

  linkMessage(callId: number, messageId: number, kind: 'chat' | 'answer' | 'question'): void {
    this.db.prepare('INSERT OR IGNORE INTO call_messages (call_id, message_id, kind) VALUES (?, ?, ?)').run(callId, messageId, kind);
    if (kind === 'answer') this.db.prepare('UPDATE call_assistance SET last_question = NULL WHERE call_id = ?').run(callId);
  }

  writtenContext(callId: number): string {
    const rows = this.db.prepare('SELECT COALESCE(u.display_name,u.name) AS name, m.content, c.kind FROM call_messages c JOIN messages m ON m.id = c.message_id JOIN users u ON u.id = m.user_id WHERE c.call_id = ? ORDER BY m.id DESC LIMIT 100')
      .all(callId) as { name: string; content: string; kind: string }[];
    return rows.reverse().map((r) => `${r.name} [${r.kind}] : ${r.content}`).join('\n').slice(-24000);
  }

  context(callId: number, includeTranscript = true): string {
    const state = this.assistance(callId);
    const transcript = includeTranscript ? this.callTranscript(callId) : '';
    return [transcript ? 'Transcription cumulée de l’appel (fin récente) :\n' + transcript.slice(-28000) : '',
      state?.notes && state.notes !== '{}' ? 'Notes provisoires de l’assistant, à vérifier et à rapprocher des propos des participants :\n' +
        JSON.stringify(readNotes(state.notes), (key, value) => key === 'claimedBy' ? undefined : value) : '',
      'Questions et échanges écrits associés à l’appel :\n' + this.writtenContext(callId)].filter(Boolean).join('\n\n');
  }
}
