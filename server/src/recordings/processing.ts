import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Config } from '../config.js';
import type { DB, FileRow } from '../db.js';
import { DocumentError, MiB } from '../documents/limits.js';
import { deriveDocument, HttpError, type DeriveKind } from '../llm/derive.js';
import { IncompleteReport } from '../llm/meeting-text.js';
import { isAudioMime, sttConfigured, transcribeFile } from '../llm/stt.js';
import { SecurityBlocked } from '../security/ai-guard.js';
import type { RecordingSegments } from './segments.js';

export function processingError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof DocumentError) return new HttpError(err.statusCode, err.message);
  if (err instanceof SecurityBlocked) return new HttpError(403, err.message);
  if (err instanceof IncompleteReport) return new HttpError(502, err.message);
  const code = err instanceof Error ? /HTTP \d{3}/.exec(err.message)?.[0] : null;
  const detail = code ? ' (' + code + ')' : '';
  return new HttpError(502, 'Génération interrompue' + detail + '. Vérifiez le service IA puis relancez depuis la transcription.');
}

interface ProcessingOptions {
  db: DB;
  config: Config;
  uploadsDir: string;
  segments: RecordingSegments;
  progress: (text: string) => void;
  saved: (userId: number, source: FileRow, result: FileRow) => void;
}

// Une instance par salon. Les demandes concurrentes partagent le travail, y compris
// quand l'interface demande le compte rendu pendant la finalisation automatique.
export class RecordingProcessor {
  private readonly transcripts = new Map<number, Promise<FileRow>>();
  private readonly documents = new Map<string, Promise<FileRow>>();

  constructor(private readonly options: ProcessingOptions) {}

  transcribe(file: FileRow, userId: number): Promise<FileRow> {
    const current = this.transcripts.get(file.id);
    if (current) return current;
    const existing = this.options.db.transcriptFor(file);
    if (existing && existing.size > 0) return Promise.resolve(existing);
    const task = this.transcribeSource(file, userId).finally(() => this.transcripts.delete(file.id));
    this.transcripts.set(file.id, task);
    return task;
  }

  private async transcribeSource(file: FileRow, userId: number) {
    const { db, config, segments, uploadsDir, progress, saved } = this.options;
    if (!sttConfigured(config)) throw new HttpError(503, 'Le service de transcription n’est pas configuré.');
    const take = db.getRecordingByFile(file.id);
    const parts = take && db.recordingSegments.list(take.id);
    let text: string;
    if (take && parts?.length && parts.every((s) => s.transcript !== null || fs.existsSync(path.join(uploadsDir, s.path)))) {
      await segments.transcribe(take, true);
      const result = db.recordingSegments.list(take.id);
      const missing = result.filter((s) => s.transcript === null);
      if (missing.length || result.length !== parts.length) {
        const failed = missing.map((s) => s.idx + 1).slice(0, 10).join(', ');
        const code = missing.find((s) => s.error && /^HTTP \d{3}$/.test(s.error))?.error;
        throw new HttpError(502, 'Transcription incomplète' + (code ? ' (' + code + ')' : '') + '. Parties à reprendre sur '
          + parts.length + ' — ' + (failed || 'fichiers absents') + '. Audio sauvegardé. Cliquez sur « Transcrire » pour reprendre les parties manquantes.');
      }
      text = result.some((s) => s.transcript?.trim())
        ? result.map((s) => s.transcript?.trim() || '[Partie ' + (s.idx + 1) + ' sans parole reconnue]').join('\n\n')
        : '';
    } else {
      // Ancien enregistrement, média importé ou STT activé après le nettoyage des morceaux.
      try {
        const result = await transcribeFile(config, path.join(uploadsDir, file.path), file.name, file.mime,
          file.size > config.STT_MAX_FILE_MB * MiB ? (p) => {
            if (p.phase === 'prepare') progress('Préparation de l’audio « ' + file.name + ' » en cours.');
            if (p.phase === 'segment') progress('Transcription de « ' + file.name + ' » en cours. Partie ' + p.segment + (p.totalSegments ? '/' + p.totalSegments : '') + ' terminée.');
          } : undefined);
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
    if (!db.getFileById(file.id)) throw new HttpError(404, 'L’enregistrement a été supprimé.');
    const filename = 'transcript-' + randomUUID() + '.txt';
    const target = path.join(uploadsDir, filename);
    config.fileResources!.writeText(target, text);
    let transcript: FileRow;
    try {
      transcript = db.insertFile(db.getBot().id, null, 'Transcription — ' + file.name + '.txt', 'text/plain',
        Buffer.byteLength(text), filename, file.call_id, file.folder_id, 'transcript', file.id);
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
    if (take) segments.removeSources(take.id, file.path);
    config.documents!.enqueue(db, transcript.id);
    saved(userId, file, transcript);
    return transcript;
  }

  async derive(file: FileRow, kind: DeriveKind, userId: number): Promise<FileRow> {
    const { config, db, uploadsDir, saved } = this.options;
    const source = isAudioMime(file.mime, file.name) ? await this.transcribe(file, userId) : file;
    const key = [source.id, kind, userId].join('-');
    const current = this.documents.get(key);
    if (current) return current;
    const task = (async () => {
      await config.documents!.waitReady(db, source.id);
      const result = await deriveDocument({ db, config, userId, uploadsDir }, source, kind);
      saved(userId, source, result);
      return result;
    })().finally(() => this.documents.delete(key));
    this.documents.set(key, task);
    return task;
  }
}
