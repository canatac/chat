import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Config } from '../config.js';
import type { DB, FileRow } from '../db.js';
import { DocumentError } from '../documents/limits.js';
import { HttpError } from '../llm/derive.js';
import type { ImportedCopy } from './store.js';

const run = promisify(execFile);

// Le conteneur WebM et ses horodatages changent au remuxage. Comparer les
// paquets audio dans l’ordre, sans décoder, réencoder ni écrire un second WebM.
async function audioHash(directory: string, input: string[]) {
  const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-threads', '1',
    '-abort_on', 'empty_output', '-protocol_whitelist', 'file', '-format_whitelist', 'concat,matroska,webm',
    ...input, '-map', '0:a:0', '-c:a', 'copy', '-f', 'hash', '-hash', 'sha256', 'pipe:1'],
  { cwd: directory, timeout: 120_000, maxBuffer: 64 * 1024 });
  return /^SHA256=([a-f0-9]{64})$/.exec(stdout.trim())?.[1];
}

function present(directory: string, file: { path: string; size: number }) {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(file.path)) return false;
  const stat = fs.lstatSync(path.join(directory, file.path), { throwIfNoEntry: false });
  return stat?.isFile() && file.size > 0 && stat.size === file.size;
}

interface Recovery {
  db: DB;
  config: Config;
  uploadsDir: string;
  userId: number;
  allowed: () => boolean;
  running: () => boolean;
}

export async function recoverTranscript(copy: ImportedCopy, options: Recovery): Promise<FileRow> {
  const { db, config, uploadsDir, userId } = options;
  const failed = () => new HttpError(409, 'Impossible de confirmer que la copie WebM correspond à cet appel. '
    + 'Dans l’espace documentaire, ouvrez le menu de la bonne transcription puis « Demander le CR dans le chat ».');
  if (!options.allowed()) throw new HttpError(403, 'Cette réunion est réservée aux participants invités.');
  const audio = db.getFileById(copy.id);
  if (!audio) throw failed();
  const parts = db.recordingSegments.manifest(copy.recordingId);
  const verified = await config.mediaTasks!.run(async () => {
    if (!parts.length || !present(uploadsDir, audio) || parts.some((s, i) =>
      s.idx !== i || !/^(?:audio|video)\/webm(?:;|$)/i.test(s.mime) || !present(uploadsDir, s))) return false;
    const list = 'verify-' + randomUUID() + '.txt';
    const target = path.join(uploadsDir, list);
    config.fileResources!.writeText(target, parts.map((s) => "file '" + s.path + "'\n").join(''));
    try {
      const original = await audioHash(uploadsDir, ['-f', 'concat', '-safe', '1', '-i', list]);
      return !!original && original === await audioHash(uploadsDir, ['-f', 'matroska', '-i', audio.path]);
    } finally { fs.rmSync(target, { force: true }); }
  }).catch((error) => {
    if (error instanceof DocumentError) throw error;
    return false;
  });
  if (!verified) throw failed();

  // Aucun verrou SQLite pendant FFmpeg. Revalider les droits, la version du
  // texte et la prise avant de rattacher les documents en une seule transaction.
  return db.transaction(() => {
    if (!options.allowed()) throw new HttpError(403, 'Cette réunion est réservée aux participants invités.');
    if (options.running()) throw new HttpError(409, 'Une retranscription est en cours. Attendez la fin dans la cloche puis réessayez.');
    const transcript = db.transcriptFor(audio);
    if (!transcript || transcript.user_id !== db.getBot().id || !present(uploadsDir, transcript)) throw failed();
    // Deux participants peuvent avoir demandé le même rapport en parallèle.
    if (transcript.call_id === copy.callId && db.getFileById(copy.id)?.call_id === copy.callId) return transcript;
    const current = db.recordingSegments.importedCopies(copy.callId);
    const latest = db.recordingSegments.manifest(copy.recordingId);
    if (transcript.call_id !== null || db.callFiles(copy.callId).length
      || !current.some((item) => item.id === copy.id && item.recordingId === copy.recordingId)
      || latest.length !== parts.length || latest.some((s, i) => s.idx !== i || s.hash !== parts[i].hash)) throw failed();
    db.recordingSegments.linkVerifiedCopy(copy);
    db.insertFileEvent({ userId, fileId: audio.id, folderId: audio.folder_id, action: 'file_linked',
      detail: 'Copie audio vérifiée et transcription rattachées à l’appel #' + copy.callId });
    return db.getFileById(transcript.id)!;
  });
}
