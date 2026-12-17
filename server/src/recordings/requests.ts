import type { DB, FileRow } from '../db.js';
import { HttpError } from '../llm/derive.js';
import { isAudioMime } from '../llm/stt.js';

type RequestKind = 'cr' | 'transcript';

export function callRequest(prompt: string, attached: boolean): RequestKind | 'choose' | null {
  const value = prompt.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[’'.,:?!–-]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:bonjour |merci de )/, '').replace(/^(?:(?:peux|pourrais) tu (?:me )?|j aimerais |je (?:souhaite|veux) )/, '')
    .replace(/^(?:(?:faire|fais|refais|refaire|generer|genere|regenerer|regenere|redige|rediger|prepare|preparer|donne|donner|produis|produire|obtenir|avoir) (?:moi )?)/, '')
    .replace(/^(?:le |la |un |une )/, '').replace(/ (?:merci|stp|s il te plait)$/, '');
  const match = /^(compte ?rendu|cr|transcris|transcrire|transcription)(?: (.*))?$/.exec(value);
  if (!match) return null;
  const target = match[2] ?? '';
  const kind = match[1].startsWith('trans') ? 'transcript' : 'cr';
  if (!target || attached) return kind;
  if (/^(?:(?:de |du |d |pour |sur )?(?:la |le |l |notre |ma |mon |cette |cet |ce )?(?:derniere? )?(?:reunion|appel|call|visio|enregistrement|conference))$/.test(target)) return kind;
  if (/\b(?:reunion|appel|call|visio|enregistrement|conference|hier)\b/.test(target)) return 'choose';
  return null;
}

export function callSource(db: DB, attached: FileRow[]): FileRow {
  if (attached.length === 1) return attached[0];
  if (attached.length > 1) throw new HttpError(409, 'Sélectionnez une seule transcription ou un seul enregistrement.');
  const call = db.lastCall();
  if (!call) throw new HttpError(404, 'Aucun appel enregistré dans ce salon. Joignez une transcription ou un enregistrement.');
  if (!call.ended_at) throw new HttpError(409, 'L’appel est en cours. Attendez la fin de l’enregistrement ou sélectionnez une prise déjà terminée.');
  const files = db.callFiles(call.id);
  const recordings = files.filter((f) => f.meeting_artifact === 'recording');
  if (recordings.length === 1) return recordings[0];
  if (!recordings.length && files.length === 1) return files[0];
  if (!files.length) throw new HttpError(404, 'Le dernier appel n’a pas encore d’enregistrement disponible. Vérifiez la fin de l’envoi ou joignez la transcription.');
  throw new HttpError(409, 'Plusieurs prises existent pour ce même appel. Sélectionnez la prise voulue dans l’agenda ou joignez sa transcription.');
}

export function canTranscribe(file: FileRow) {
  return file.meeting_artifact === 'transcript' || isAudioMime(file.mime, file.name);
}
