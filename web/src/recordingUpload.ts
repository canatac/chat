import { api, ApiError } from './api';

export interface RecordingProgress { saved: number; queuedBytes: number; transcribed: number; failed?: number }
type Result = Awaited<ReturnType<typeof api.calls.recordingComplete>>;

// Les segments et la clôture sont idempotents. Réessayer aussi quand leur réponse se perd.
async function retryTransient<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await send(); }
    catch (error) {
      const transient = !(error instanceof ApiError) || error.status === 429 || error.status >= 500 || error.status === 408;
      if (!transient || attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 1000));
    }
  }
}

/** File séquentielle : seuls les segments non acquittés restent côté navigateur. */
export class RecordingUpload {
  private queue: Blob[] = [];
  private saved = 0;
  private transcribed = 0;
  private failedSegments = 0;
  private active: Promise<void> | null = null;
  private failed = false;
  private finishing = false;
  private completion: Promise<Result> | null = null;
  private initialized = false;
  constructor(readonly callId: number, readonly recordingId: string,
    private readonly progress: (value: RecordingProgress) => void, private readonly error: (message: string) => void) {}

  push(blob: Blob): void {
    if (!blob.size) return;
    this.queue.push(blob); this.report();
    if (this.queue.reduce((n, part) => n + part.size, 0) > 32 * 1048576) {
      this.error('L’envoi audio prend du retard. L’enregistrement va être arrêté pour préserver la mémoire ; les segments en attente restent disponibles pour réessayer.');
    }
    if (!this.failed) void this.drain().catch(() => {});
  }

  updateTranscript(transcribed: number, failed: number) {
    this.transcribed = Math.max(this.transcribed, transcribed);
    this.failedSegments = failed;
    this.report();
  }

  private report() { this.progress({ saved: this.saved, queuedBytes: this.queue.reduce((n, b) => n + b.size, 0), transcribed: this.transcribed, failed: this.failedSegments }); }

  private drain(): Promise<void> {
    if (this.active) return this.active;
    this.active = (async () => {
      if (!this.initialized) {
        const status = await retryTransient(() => api.calls.recordingStatus(this.callId, this.recordingId));
        this.saved = status.segments; this.transcribed = status.transcribed; this.initialized = true;
      }
      while (this.queue.length) {
        const blob = this.queue[0];
        const result = await retryTransient(() => api.calls.recordingSegment(this.callId, this.recordingId, this.saved, blob));
        this.transcribed = Math.max(this.transcribed, result.transcribed);
        this.queue.shift(); this.saved++; this.report();
      }
    })().catch((error) => {
      this.failed = true;
      this.error((error instanceof Error ? error.message : 'Envoi audio interrompu.') + ' Les segments reçus sont sauvegardés. Garder cet onglet ouvert pour réessayer l’envoi.');
      throw error;
    }).finally(() => { this.active = null; });
    return this.active;
  }

  finish(): Promise<Result> {
    if (!this.completion) {
      this.completion = this.complete().catch((error) => { this.completion = null; throw error; });
    }
    return this.completion;
  }

  private async complete(): Promise<Result> {
    this.finishing = true; this.failed = false;
    await this.drain();
    if (!this.saved) throw new Error('Aucun audio capturé ; l’enregistrement est vide.');
    return retryTransient(() => api.calls.recordingComplete(this.callId, this.recordingId, this.saved));
  }

  async retry(): Promise<Result | null> {
    this.failed = false;
    return this.finishing ? this.finish() : (await this.drain(), null);
  }
}
