import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Config } from '../config.js';
import type { DB, FileRow } from '../db.js';
import { DocumentError } from '../documents/limits.js';
import { deriveDocument, HttpError, type DeriveKind } from '../llm/derive.js';
import { IncompleteReport } from '../llm/meeting-text.js';
import { isAudioMime, sttConfigured, transcribeFile } from '../llm/stt.js';
import { SecurityBlocked } from '../security/ai-guard.js';
import type { RecordingSegments } from './segments.js';
import type { FileNotices } from '../file-notices.js';

export function processingError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof DocumentError) return new HttpError(err.statusCode, err.message);
  if (err instanceof SecurityBlocked) return new HttpError(403, err.message);
  if (err instanceof IncompleteReport) return new HttpError(502, err.message);
  const code = err instanceof Error ? /HTTP \d{3}/.exec(err.message)?.[0] : null;
  const detail = code ? ' (' + code + ')' : '';
  return new HttpError(502, 'Génération interrompue' + detail + '. Vérifiez le service IA puis relancez depuis la transcription.');
}

export interface TranscriptionStatus {
  id: string;
  sourceId: number;
  source: 'existing' | 'segments' | 'audio';
  state: 'running' | 'done' | 'failed';
  phase: 'queued' | 'prepare' | 'processing' | 'saving';
  completed: number;
  totalSeconds?: number | null;
  total?: number;
  durationSeconds?: number | null;
  transcriptId?: number;
  otherRecordings?: number;
  gapSeconds?: number;
  error?: string;
  statusCode?: number;
}

type Mode = 'normal' | 'automatic' | 'fresh';
interface Job { info: TranscriptionStatus; result: Promise<FileRow> }

interface ProcessingOptions {
  db: DB;
  config: Config;
  uploadsDir: string;
  segments: RecordingSegments;
  changed: () => void;
  notices: FileNotices;
  saved: (userId: number, source: FileRow, result: FileRow, status?: TranscriptionStatus) => void;
}

// Une instance par salon. Les demandes concurrentes partagent le travail, y compris
// quand l'interface demande le compte rendu pendant la finalisation automatique.
export class RecordingProcessor {
  private readonly transcripts = new Map<number, Job>();
  private readonly history = new Map<string, TranscriptionStatus>();
  private readonly documents = new Map<string, Promise<FileRow>>();

  constructor(private readonly options: ProcessingOptions) {}

  transcribe(file: FileRow, userId: number, mode: Mode = 'normal'): Promise<FileRow> {
    return this.start(file, userId, mode).result;
  }

  active() {
    return Array.from(this.transcripts.values(), (job) => job.info).filter((info) => info.state === 'running');
  }

  updateSegments(sourceId: number, transcribed: number) {
    const info = this.transcripts.get(sourceId)?.info;
    if (info?.source === 'segments' && info.completed !== transcribed) {
      info.completed = transcribed;
      this.options.changed();
    }
  }

  status(sourceId: number, id: string) {
    const info = this.history.get(id);
    return info?.sourceId === sourceId ? info : undefined;
  }

  start(file: FileRow, userId: number, mode: Mode = 'normal'): Job {
    const current = this.transcripts.get(file.id);
    if (current) {
      if (mode === 'fresh' && current.info.source !== 'audio') {
        throw new HttpError(409, 'Finalisation des parties en cours. Attendez la fin avant de relire tout l’audio.');
      }
      return current;
    }
    const { db, uploadsDir } = this.options;
    const existing = db.transcriptFor(file);
    const info: TranscriptionStatus = { id: randomUUID(), sourceId: file.id, source: 'audio', state: 'running', phase: 'queued', completed: 0 };
    if (mode !== 'fresh' && existing && existing.size > 0 && fs.existsSync(path.join(uploadsDir, existing.path))) {
      return { info: { ...info, source: 'existing', state: 'done', transcriptId: existing.id }, result: Promise.resolve(existing) };
    }
    this.options.notices.file(file, 'transcription', 'running');
    const result = this.transcribeSource(file, userId, mode, info).then((row) => {
      info.state = 'done';
      info.transcriptId = row.id;
      this.options.notices.file(file, 'transcription', 'done', row.id);
      return row;
    }, (cause) => {
      const error = processingError(cause);
      info.state = 'failed';
      info.statusCode = error.statusCode;
      info.error = error.message;
      this.options.notices.file(file, 'transcription', 'failed');
      throw error;
    }).finally(() => {
      this.transcripts.delete(file.id);
      this.options.changed();
      // Seuls les compteurs restent consultables après traitement, sans le texte.
      setTimeout(() => this.history.delete(info.id), 15 * 60_000).unref();
    });
    this.history.set(info.id, info);
    const job = { info, result };
    this.transcripts.set(file.id, job);
    this.options.changed();
    return job;
  }

  private async transcribeSource(file: FileRow, userId: number, mode: Mode, info: TranscriptionStatus) {
    const { db, config, segments, uploadsDir, saved } = this.options;
    if (!sttConfigured(config)) throw new HttpError(503, 'Le service de transcription n’est pas configuré.');
    const take = db.getRecordingByFile(file.id);
    const server = take && db.recordingSegments.serverTake(take.id);
    if (server && take && mode === 'fresh') db.recordingSegments.resetTranscripts(take.id);
    const parts = take && db.recordingSegments.list(take.id);
    let text: string;
    // Seule la clôture automatique assemble un jeu de textes déjà complet.
    // Un ancien TXT supprimé avant la migration ne doit jamais réapparaître depuis ce cache.
    const resume = parts?.some((part) => part.transcript === null && part.error !== null);
    const legacy = mode !== 'fresh' && (mode === 'automatic' || resume)
      && parts?.every(s => s.transcript !== null || fs.existsSync(path.join(uploadsDir, s.path)));
    if (take && parts?.length && (server || legacy)) {
      info.source = 'segments';
      info.phase = 'processing';
      info.total = parts.length;
      info.completed = parts.filter((s) => s.transcript !== null).length;
      await segments.transcribe(take, true);
      const result = db.recordingSegments.list(take.id);
      const missing = result.filter((s) => s.transcript === null);
      if (missing.length || result.length !== parts.length) {
        const failed = missing.map((s) => s.idx + 1).slice(0, 10).join(', ');
        const code = missing.find((s) => s.error && /^HTTP \d{3}$/.test(s.error))?.error;
        throw new HttpError(502, 'Transcription incomplète' + (code ? ' (' + code + ')' : '') + '. Parties à reprendre sur '
          + parts.length + ' — ' + (failed || 'fichiers absents') + '. Audio sauvegardé. Cliquez sur « Transcrire » pour reprendre les parties manquantes.');
      }
      info.completed = result.length;
      info.durationSeconds = result.every((s) => s.duration !== null) ? result.reduce((sum, s) => sum + s.duration!, 0) : null;
      text = result.some((s) => s.transcript?.trim())
        ? result.map((s) => s.transcript?.trim() || '[Partie ' + (s.idx + 1) + ' sans parole reconnue]').join('\n\n')
        : '';
    } else {
      // Ancien enregistrement, média importé ou STT activé après le nettoyage des morceaux.
      try {
        const result = await transcribeFile(config, path.join(uploadsDir, file.path), file.name, file.mime,
          (p) => {
            info.phase = p.phase === 'done' ? 'saving' : p.phase === 'prepare' ? 'prepare' : 'processing';
            if (p.totalSeconds) info.totalSeconds = p.totalSeconds;
            if (p.segment) info.completed = p.segment;
            if (p.totalSegments) info.total = p.totalSegments;
            if (p.phase === 'done' && !info.completed) info.total = info.completed = 1;
            if (p.durationSeconds !== undefined) info.durationSeconds = p.durationSeconds;
            if (p.phase !== 'done') this.options.changed();
          }, 'file', take ? segments.observeStt(take) : undefined);
        text = result.text.trim();
        db.insertUsage({ userId, messageId: file.message_id, command: 'stt', provider: config.STT_PROVIDER, model: config.STT_MODEL,
          promptTokens: 0, completionTokens: 0, totalTokens: 0,
          costUsd: (result.durationSeconds ?? 0) / 60 * (config.STT_COST_PER_AUDIO_MIN ?? 0), error: null });
      } catch (error) {
        if (error instanceof DocumentError) throw error;
        const code = error instanceof Error ? /HTTP \d{3}/.exec(error.message)?.[0] : null;
        const message = 'Échec de transcription' + (code ? ' (' + code + ')' : '') + '. Vérifiez le service STT et le fichier audio puis réessayez.';
        db.insertUsage({ userId, messageId: file.message_id, command: 'stt', provider: config.STT_PROVIDER, model: config.STT_MODEL,
          promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, error: message });
        throw new HttpError(502, message);
      }
    }
    if (!text) throw new HttpError(422, 'Aucune parole détectée. Vérifiez le son de l’enregistrement.');
    if (server?.warning) text = '[Enregistrement partiel] ' + server.warning + '\n\n' + text;
    if (!db.getFileById(file.id)) throw new HttpError(404, 'L’enregistrement a été supprimé.');
    if (take) {
      const end = db.getCallById(take.call_id)?.ended_at;
      info.otherRecordings = db.callFiles(take.call_id).filter((f) => f.meeting_artifact === 'recording' && f.id !== file.id).length;
      // L’appel peut continuer après l’arrêt volontaire d’une prise. Un écart
      // d’horloge ne prouve donc pas à lui seul une perte de paroles.
      if (end && info.durationSeconds) {
        const gap = Math.round((end - take.created_at) / 1000 - info.durationSeconds);
        if (gap >= 30) info.gapSeconds = gap;
      }
    }
    const filename = 'transcript-' + randomUUID() + '.txt';
    const target = path.join(uploadsDir, filename);
    config.fileResources!.writeText(target, text);
    let transcript: FileRow;
    try {
      const suffix = mode === 'fresh' || (info.source === 'audio' && mode !== 'automatic')
        ? ' (relecture ' + new Date().toISOString().replaceAll(':', '-') + ')' : '';
      transcript = db.insertFile(db.getBot().id, null, 'Transcription — ' + file.name + suffix + '.txt', 'text/plain',
        Buffer.byteLength(text), filename, file.call_id, file.folder_id, 'transcript', file.id);
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
    if (take) segments.removeSources(take.id, file.path);
    config.documents!.enqueue(db, transcript.id);
    saved(userId, file, transcript, info);
    return transcript;
  }

  async derive(file: FileRow, kind: DeriveKind, userId: number): Promise<FileRow> {
    const { config, db, uploadsDir, saved } = this.options;
    const source = isAudioMime(file.mime, file.name) ? await this.transcribe(file, userId) : file;
    const key = [source.id, kind, userId].join('-');
    const current = this.documents.get(key);
    if (current) return current;
    const stage = kind === 'cr' ? 'report' : 'summary';
    this.options.notices.file(source, stage, 'running');
    const task = (async () => {
      await config.documents!.waitReady(db, source.id);
      const result = await deriveDocument({ db, config, userId, uploadsDir }, source, kind);
      saved(userId, source, result);
      this.options.notices.file(source, stage, 'done', result.id);
      return result;
    })().catch((error) => {
      this.options.notices.file(source, stage, 'failed');
      throw error;
    }).finally(() => this.documents.delete(key));
    this.documents.set(key, task);
    return task;
  }
}
