import { meetingLocalTime } from '../agenda-time.js';
import type { CallRow, DB, FileRow } from '../db.js';
import { HttpError } from '../llm/derive.js';
import { isAudioMime } from '../llm/stt.js';
import { resolveTarget, type CallRequest } from './call-target.js';
import type { ImportedCopy } from './store.js';

export { callRequest, type CallRequest } from './call-target.js';

interface Lookup {
  request: CallRequest;
  timestamp: number;
  zone: string;
  allowed: (call: CallRow) => boolean;
  running: ReadonlySet<number>;
}

type Take = { id: number; file: FileRow | ImportedCopy; transcribed: boolean };

// callFiles trie les versions par id décroissant. Garder la plus récente pour chaque prise,
// y compris lorsqu’il ne reste que le texte après suppression de l’audio.
function takes(db: DB, call: CallRow, running: ReadonlySet<number>): Take[] {
  const files = db.callFiles(call.id);
  if (!files.length && call.ended_at) {
    return db.recordingSegments.importedCopies(call.id).map((copy) => ({ id: copy.id, file: copy, transcribed: true }));
  }
  const recordings = files.filter((f) => f.meeting_artifact === 'recording');
  const bySource = new Map<number, FileRow>();
  const legacy = new Map<number, number>();
  if (files.some((f) => f.meeting_artifact === 'transcript' && !f.source_file_id)) {
    for (const audio of recordings) {
      const transcript = db.transcriptFor(audio);
      if (transcript && !transcript.source_file_id) legacy.set(transcript.id, audio.id);
    }
  }
  for (const file of files) {
    if (file.meeting_artifact !== 'transcript') continue;
    const source = file.source_file_id ?? legacy.get(file.id) ?? file.id;
    if (!bySource.has(source)) bySource.set(source, file);
  }
  for (const audio of recordings) {
    // Si une retranscription est en cours, le processeur attendra son résultat.
    if (!bySource.has(audio.id) || running.has(audio.id)) bySource.set(audio.id, audio);
  }
  return [...bySource.entries()].map(([id, file]) => ({
    id, file, transcribed: file.meeting_artifact === 'transcript' || running.has(id),
  }));
}

export function callSource(db: DB, attached: FileRow[], lookup: Lookup): FileRow | ImportedCopy {
  if (attached.length === 1) return attached[0];
  if (attached.length > 1) throw new HttpError(409, 'Sélectionnez une seule transcription ou un seul enregistrement.');
  const { request, timestamp, zone, allowed, running } = lookup;
  const target = request.target ? resolveTarget(request.target, timestamp, zone) : null;
  const action = request.kind === 'cr' ? 'CR' : 'transcris';
  const date = target && 'day' in target ? target : null;
  const take = target?.take;
  let calls: CallRow[];
  if (target?.id !== undefined) {
    const call = db.getCallById(target.id);
    if (date && call && allowed(call) && (call.started_at < date.from || call.started_at >= date.until)) {
      throw new HttpError(409, 'L’appel #' + call.id + ' n’a pas débuté le ' + date.day
        + '. Pour le sélectionner sans date, envoyez « @assistant ' + action + ' appel #' + call.id + ' ».');
    }
    calls = call ? [call] : [];
  } else if (date) {
    calls = db.callsBetween(date.from, date.until);
  } else {
    const call = db.lastCall();
    calls = call ? [call] : [];
  }
  const matches = calls.filter(allowed)
    .filter((call) => !date?.clock || meetingLocalTime(call.started_at, zone).slice(11).startsWith(date.clock))
    .map((call) => ({ call, sources: takes(db, call, running) }));
  if (!matches.length) {
    const when = date ? ' le ' + date.day + (date.clock ? ' à ' + date.clock.replace(':', 'h') : '') : '';
    throw new HttpError(404, 'Aucun appel accessible dans ce salon' + when + '. Vérifiez le jour ou le numéro de l’appel.');
  }
  const recorded = matches.filter(({ call, sources }) => call.ended_at && sources.length);
  if (date && !recorded.length && matches.length > 1) {
    throw new HttpError(404, 'Aucun appel terminé avec enregistrement ou transcription disponible le ' + date.day + '.');
  }
  const ready = recorded.filter(({ sources }) => sources.some((s) => s.transcribed));
  let candidates = recorded.length ? recorded : matches;
  if (request.kind === 'cr' && ready.length) candidates = ready;
  if (date && candidates.length > 1) {
    const choices = candidates.slice(0, 10).map(({ call }) =>
      '- ' + meetingLocalTime(call.started_at, zone).slice(11) + ' · `@assistant ' + action + ' appel #' + call.id + '`');
    throw new HttpError(409, 'Plusieurs appels correspondent le ' + date.day + '. Lequel souhaitez-vous utiliser ?\n\n'
      + choices.join('\n') + (candidates.length > 10 ? '\n\nPrécisez l’heure pour affiner la recherche.' : ''));
  }
  const { call, sources } = candidates[0];
  if (!call.ended_at) throw new HttpError(409, 'L’appel est en cours. Attendez la fin de l’enregistrement ou sélectionnez une prise déjà terminée.');
  if (!sources.length) throw new HttpError(404, (target ? 'Cet appel' : 'Le dernier appel')
    + ' n’a pas d’enregistrement ou de transcription rattaché. Si le texte existe déjà, ouvrez son menu dans l’espace documentaire puis « Demander le CR dans le chat ».');
  const options = take === undefined ? sources : sources.filter((s) => s.id === take);
  if (!options.length) throw new HttpError(404, 'Cette prise est introuvable pour cet appel.');
  if (options.length > 1) {
    const choices = options.slice(0, 10).map(({ id, transcribed }) =>
      '- ' + (transcribed ? 'Transcription' : 'Audio') + ' · `@assistant ' + (transcribed ? action : 'transcris')
      + ' appel #' + call.id + ' prise #' + id + '`');
    throw new HttpError(409, 'Plusieurs prises existent pour ce même appel. Précisez la prise dans le chat.\n\n' + choices.join('\n'));
  }
  const source = options[0];
  if (target && request.kind === 'cr' && !source.transcribed) {
    throw new HttpError(409, 'La transcription de cet appel est absente. Pour la lancer, envoyez `@assistant transcris appel #'
      + call.id + (take !== undefined ? ' prise #' + take : '') + '`.');
  }
  return source.file;
}

export function canTranscribe(file: FileRow) {
  return file.meeting_artifact === 'transcript' || isAudioMime(file.mime, file.name);
}
