import { DocumentError } from '../documents/limits.js';

/** Un seul ffmpeg/STT actif pour la VM ; les tâches ne portent aucun tampon audio. */
export class MediaTasks {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  run<T>(task: () => Promise<T>): Promise<T> {
    if (this.pending >= 32) return Promise.reject(new DocumentError(429, 'Traitements audio occupés. Les segments sont conservés ; réessayer plus tard.'));
    this.pending++;
    const job = this.tail.then(task);
    this.tail = job.catch(() => {}).finally(() => { this.pending--; });
    return job;
  }
}
