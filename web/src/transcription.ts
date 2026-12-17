import type { MessageFile } from './types';

export interface TranscriptionStatus {
  id: string;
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

export function transcriptionNotice(job: TranscriptionStatus): string {
  if (job.source === 'existing') return 'Transcription existante ouverte. Aucun nouvel envoi audio.';
  const duration = Math.round(job.durationSeconds ?? 0);
  const time = duration > 0 ? Math.floor(duration / 60) + ' min ' + String(duration % 60).padStart(2, '0') + ' s' : '';
  const count = job.total ? job.completed + '/' + job.total : String(job.completed);
  const parts = (job.completed || job.total) ? count + (job.completed === 1 && !job.total ? ' partie' : ' parties') : '';
  const running = job.state === 'running';
  const title = job.source === 'audio'
    ? running ? 'Lecture de l’audio en cours…' : 'Nouvelle transcription depuis l’audio'
    : running ? 'Reprise des parties en cours…' : 'Transcription assemblée à partir des parties de l’appel';
  return [title, parts, time].filter(Boolean).join(' · ');
}

export function confirmRetranscription() {
  return window.confirm('Relire tout l’audio avec le service de transcription configuré ? Cette opération peut être facturée. La version précédente sera conservée.');
}
