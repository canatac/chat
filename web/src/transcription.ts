import type { MessageFile } from './types';

export interface TranscriptionStatus {
  id: string;
  sourceId: number;
  phase: 'queued' | 'prepare' | 'processing' | 'saving';
  totalSeconds?: number | null;
  otherRecordings?: number;
  gapSeconds?: number;
  source: 'existing' | 'segments' | 'audio';
  state: 'running' | 'done';
  completed: number;
  total?: number;
  durationSeconds?: number | null;
}

export function isAudioFile(file: MessageFile) {
  return file.artifact === 'recording' || file.analysis?.status === 'media'
    || /^(audio\/|video\/webm(?:;|$))/i.test(file.mime) || /\.(webm|mp3|wav|m4a|ogg|oga|mp4|flac)$/i.test(file.name);
}

function clock(value: number) {
  const seconds = Math.round(value);
  return Math.floor(seconds / 60) + ' min ' + String(seconds % 60).padStart(2, '0') + ' s';
}

export function transcriptionNotice(job: TranscriptionStatus): string {
  if (job.source === 'existing') return 'Transcription existante ouverte. Aucun nouvel envoi audio.';
  const duration = Math.round(job.durationSeconds ?? 0);
  const time = duration > 0 ? clock(duration) : '';
  const count = job.total ? job.completed + '/' + job.total : String(job.completed);
  const parts = (job.completed || job.total) ? count + (job.completed === 1 && (job.total ?? 1) === 1 ? ' partie' : ' parties') : '';
  const running = job.state === 'running';
  const title = job.source === 'audio'
    ? running ? 'Lecture de l’audio en cours…' : 'Nouvelle transcription depuis l’audio'
    : running ? 'Reprise des parties en cours…' : 'Transcription assemblée à partir des parties de l’appel';
  const progress = [title, running ? '' : '100 % de l’audio traité', parts, time].filter(Boolean).join(' · ');
  const gap = job.gapSeconds ? ' La prise semble s’être arrêtée environ ' + clock(job.gapSeconds) + ' avant la fin de l’appel.' : '';
  const other = job.otherRecordings ? ' Vérifiez aussi les autres enregistrements de cet appel.' : '';
  return progress + gap + other;
}

export function confirmRetranscription() {
  return window.confirm('Relire tout l’audio avec le service de transcription configuré ? Cette opération peut être facturée. La version précédente sera conservée.');
}

export function transcriptionProgress(job: TranscriptionStatus) {
  const estimate = job.totalSeconds && job.totalSeconds > 0 ? job.totalSeconds : null;
  const measured = job.durationSeconds ?? 0;
  const ratio = estimate && measured ? measured / estimate : job.total ? job.completed / job.total : null;
  // Seule la sauvegarde réussie permet d’afficher 100 %. Pas de progression simulée
  // quand le fournisseur traite un envoi unique sans information intermédiaire.
  const percent = job.state === 'done' ? 100 : ratio !== null && ratio > 0 ? Math.min(99, Math.floor(100 * ratio)) : null;
  const stage = job.state === 'done' ? 'Transcription enregistrée'
    : job.phase === 'queued' ? 'Transcription en attente'
    : job.phase === 'prepare' ? 'Préparation de l’audio'
    : job.phase === 'saving' ? 'Enregistrement du texte'
    : job.source === 'segments' ? 'Reprise de la transcription' : 'Transcription depuis l’audio';
  const count = job.total ? job.completed + '/' + job.total : String(job.completed);
  const parts = job.total || job.completed ? count + ((job.total ?? job.completed) === 1 ? ' partie traitée' : ' parties traitées') : '';
  const time = estimate ? clock(measured) + ' / ' + clock(estimate) : measured ? clock(measured) + ' traitées' : '';
  return { percent, stage, details: [parts, time].filter(Boolean).join(' · ') };
}
