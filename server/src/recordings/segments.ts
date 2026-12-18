import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import type { Request } from 'express';
import type { Config } from '../config.js';
import type { DB, RecordingRow } from '../db.js';
import { DocumentError, MiB } from '../documents/limits.js';
import { sttConfigured, transcribeFile } from '../llm/stt.js';

export const RECORDING_SEGMENT_BYTES = 64 * MiB;
const allowedAudio = /^audio\/(?:webm|mp4|ogg|mpeg|wav|x-wav|aac|flac)(?:;[^\r\n]{0,80})?$/i;

function audioExtension(mime: string) {
  const format = mime.split(';')[0].trim().toLowerCase().slice('audio/'.length);
  return format === 'mp4' ? 'm4a' : format === 'mpeg' ? 'mp3' : format === 'x-wav' ? 'wav' : format;
}

export class RecordingSegments {
  private locks = new Set<string>();
  private jobs = new Map<string, Promise<void>>();
  private closed = false;
  constructor(private readonly config: Config, private readonly db: DB, private readonly uploadsDir: string,
    private readonly onTranscript: (recording: RecordingRow) => Promise<void>) {}

  status(id: string) {
    const segments = this.db.recordingSegments.list(id);
    return { segments: segments.length, bytes: segments.reduce((n, s) => n + s.size, 0),
      transcribed: segments.filter((s) => s.transcript !== null).length,
      failed: segments.filter((s) => s.error !== null).length };
  }

  async append(req: Request, recording: RecordingRow, index: number) {
    const id = recording.id;
    if (this.locks.has(id)) throw new DocumentError(409, 'Un segment de cette prise est déjà en cours d’envoi.');
    const mime = req.get('Content-Type') ?? '';
    if (!allowedAudio.test(mime)) throw new DocumentError(415, 'Un segment audio WebM, MP4, Ogg, MP3, WAV, AAC ou FLAC est requis.');
    const existing = this.db.recordingSegments.list(id);
    if (index > existing.length || index < 0 || !Number.isSafeInteger(index)) throw new DocumentError(409, 'Ordre des segments incorrect. Réessayer le segment attendu.');
    const size = Number(req.get('Content-Length'));
    if (!Number.isSafeInteger(size) || size <= 0) throw new DocumentError(411, 'La taille du segment audio est requise.');
    if (size > RECORDING_SEGMENT_BYTES) throw new DocumentError(413, 'Un segment audio est limité à 64 Mio ; l’enregistrement complet peut atteindre le plafond configuré.');
    if (index === existing.length && existing.reduce((n, s) => n + s.size, 0) + size > this.config.RECORDING_MAX_MB * MiB) {
      throw new DocumentError(413, `Enregistrement limité à ${this.config.RECORDING_MAX_MB} Mio. Les segments déjà reçus sont conservés.`);
    }
    this.locks.add(id);
    let release: (() => void) | undefined;
    const target = path.join(this.uploadsDir, `segment-${randomUUID()}.media`);
    let saved = false;
    try {
      release = this.config.fileResources!.writer(size);
      const hash = createHash('sha256');
      let bytes = 0;
      const counter = new Transform({ transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        if (bytes > size || bytes > RECORDING_SEGMENT_BYTES) return done(new DocumentError(413, 'Segment audio trop volumineux.'));
        hash.update(chunk); done(null, chunk);
      } });
      await pipeline(req, counter, fs.createWriteStream(target, { flags: 'wx' }), { signal: AbortSignal.timeout(120_000) });
      if (bytes !== size) throw new DocumentError(400, 'Segment audio incomplet. Réessayer l’envoi.');
      const checksum = hash.digest('hex');
      if (index < existing.length) {
        if (existing[index].hash !== checksum || existing[index].size !== bytes) throw new DocumentError(409, 'Ce numéro de segment existe avec un contenu différent.');
        return { ...this.status(id), duplicate: true };
      }
      this.db.recordingSegments.add({ recording_id: id, idx: index, path: path.basename(target), size: bytes, hash: checksum, mime });
      saved = true;
      return { ...this.status(id), duplicate: false };
    } finally {
      if (!saved) fs.rmSync(target, { force: true });
      release?.(); this.locks.delete(id);
    }
  }

  transcribe(recording: RecordingRow, retry = false): Promise<void> {
    const current = this.jobs.get(recording.id);
    if (current) return current.then(() => retry ? this.transcribe(recording, true) : undefined);
    if (!sttConfigured(this.config) || this.closed) return Promise.resolve();
    const task = this.transcribePending(recording, retry).finally(() => this.jobs.delete(recording.id));
    this.jobs.set(recording.id, task);
    return task;
  }

  private async transcribePending(recording: RecordingRow, retry: boolean) {
    const attempted = new Set<number>();
    for (;;) {
      const segment = this.db.recordingSegments.list(recording.id)
        .find((s) => s.transcript === null && (retry || s.error === null) && !attempted.has(s.idx));
      if (!segment || this.closed) return;
      // Une erreur n'est réessayée qu'une fois par demande explicite.
      attempted.add(segment.idx);
      try {
        const mime = segment.mime.split(';')[0].trim().toLowerCase();
        const result = await transcribeFile(this.config, path.join(this.uploadsDir, segment.path), 'segment-' + segment.idx + '.' + audioExtension(mime), mime);
        this.db.recordingSegments.transcribed(recording.id, segment.idx, result.text, result.durationSeconds);
        this.db.insertUsage({ userId: recording.user_id, messageId: null, command: 'stt-segment', provider: this.config.STT_PROVIDER,
          model: this.config.STT_MODEL, promptTokens: 0, completionTokens: 0, totalTokens: 0,
          costUsd: (result.durationSeconds ?? 0) / 60 * (this.config.STT_COST_PER_AUDIO_MIN ?? 0), error: null });
      } catch (error) {
        const code = error instanceof Error ? /HTTP \d{3}/.exec(error.message)?.[0] : null;
        this.db.recordingSegments.failed(recording.id, segment.idx, code ?? 'Transcription impossible.');
      }
      await this.onTranscript(recording);
    }
  }

  async assemble(recording: RecordingRow, count: number, mode: 'final' | 'copy' = 'final') {
    if (this.locks.has(recording.id)) throw new DocumentError(409, 'Un envoi est encore en cours pour cette prise.');
    const segments = this.db.recordingSegments.list(recording.id);
    if (!count || segments.length !== count || segments.some((s, i) => s.idx !== i)) throw new DocumentError(409, 'Des segments audio manquent ; relancer l’envoi avant de finaliser.');
    const firstMime = segments[0].mime;
    if (segments.some((s) => s.mime.split(';')[0] !== firstMime.split(';')[0])) throw new DocumentError(422, 'Les segments audio doivent conserver le même format.');
    const size = segments.reduce((n, s) => n + s.size, 0);
    const ext = audioExtension(firstMime);
    for (const segment of segments) {
      const info = fs.lstatSync(path.join(this.uploadsDir, segment.path), { throwIfNoEntry: false });
      if (!info?.isFile() || info.size !== segment.size) {
        throw new DocumentError(422, 'Segment audio ' + (segment.idx + 1) + ' absent ou incomplet. Les autres segments sont conservés.');
      }
    }
    if (segments.length === 1) return { path: segments[0].path, size, mime: firstMime, ext, temporary: false };
    // Une copie provisoire ne doit jamais bloquer l’arrivée de la fin de l’appel.
    if (mode === 'final') this.locks.add(recording.id);
    const filename = `recording-${randomUUID()}.${ext}`;
    const output = path.join(this.uploadsDir, filename);
    const list = path.join(this.uploadsDir, `concat-${randomUUID()}.txt`);
    const limit = size + 2 * MiB;
    let release: (() => void) | undefined;
    try {
      await this.config.mediaTasks!.run(async () => {
        release = this.config.fileResources!.writer(limit);
        // Tous les noms sont générés par le serveur et restent dans uploadsDir.
        fs.writeFileSync(list, segments.map((s) => `file '${s.path}'`).join('\n') + '\n', { flag: 'wx' });
        // Un flux WAV sans taille finale dans l’en-tête est accepté par FFmpeg sauf avec -xerror.
        await new Promise<void>((resolve, reject) => execFile('ffmpeg', ['-nostdin', '-v', 'error', ...(ext === 'wav' ? [] : ['-xerror']), '-threads', '1',
          '-protocol_whitelist', 'file', '-format_whitelist', 'concat,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav,flac,aac',
          '-f', 'concat', '-safe', '1', '-i', list,
          '-map', '0:a:0', '-vn', '-c:a', 'copy', '-fs', String(limit), '-y', output], { timeout: 900_000, maxBuffer: 64 * 1024 }, (error) => error ? reject(new DocumentError(422, 'Assemblage audio impossible. Les segments sont conservés ; réessayer l’envoi.')) : resolve()));
        if (fs.statSync(output).size >= limit) throw new DocumentError(413, 'Assemblage audio trop volumineux. Les segments sont conservés.');
      });
      return { path: filename, size: fs.statSync(output).size, mime: firstMime, ext, temporary: mode === 'copy' };
    } catch (error) { fs.rmSync(output, { force: true }); throw error; }
    finally { fs.rmSync(list, { force: true }); release?.(); if (mode === 'final') this.locks.delete(recording.id); }
  }

  removeSources(id: string, keep: string): void {
    for (const segment of this.db.recordingSegments.list(id)) if (segment.path !== keep) fs.rmSync(path.join(this.uploadsDir, segment.path), { force: true });
  }

  async close(): Promise<void> { await Promise.allSettled([...this.jobs.values()]); this.closed = true; }
}
