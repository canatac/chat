export type AudioIssue = 'blocked' | 'interrupted' | 'failed';
export interface PeerAudioIssue { peerId: number; issue: AudioIssue }
interface Entry { el: HTMLAudioElement; stream: MediaStream; generation: number; issue?: AudioIssue; dispose: () => void }

/** One player per peer, independent of the call dialog's visibility. */
export class CallAudioPlayback {
  private entries = new Map<number, Entry>();
  constructor(private readonly changed: (issues: PeerAudioIssue[]) => void) {}
  private report(): void { this.changed([...this.entries].flatMap(([peerId, entry]) => entry.issue ? [{ peerId, issue: entry.issue }] : [])); }
  private current(peerId: number, entry: Entry, generation: number): boolean { return this.entries.get(peerId) === entry && entry.generation === generation; }
  private attempt(peerId: number, entry: Entry): Promise<void> {
    const generation = ++entry.generation;
    // play() must run before any await, while the click/keyboard activation is live.
    let playing: Promise<void> | undefined;
    try { entry.el.muted = false; playing = entry.el.play(); }
    catch (error) { playing = Promise.reject(error); }
    return Promise.resolve(playing).then(() => {
      if (this.current(peerId, entry, generation)) { entry.issue = undefined; this.report(); }
    }, (error: unknown) => {
      if (!this.current(peerId, entry, generation)) return;
      const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
      entry.issue = name === 'NotAllowedError' ? 'blocked' : name === 'AbortError' ? 'interrupted' : 'failed';
      this.report();
    });
  }
  attach(peerId: number, el: HTMLAudioElement, stream: MediaStream): () => void {
    this.detach(peerId);
    const tracks = new Map<MediaStreamTrack, () => void>();
    const entry: Entry = { el, stream, generation: 0, dispose: () => {} };
    this.entries.set(peerId, entry);
    const retry = () => { if (this.entries.get(peerId) === entry) void this.attempt(peerId, entry); };
    const addTrack = (track: MediaStreamTrack) => {
      if (tracks.has(track)) return;
      track.addEventListener('unmute', retry); tracks.set(track, () => track.removeEventListener('unmute', retry));
    };
    const added = (event: MediaStreamTrackEvent) => { addTrack(event.track); retry(); };
    const removed = (event: MediaStreamTrackEvent) => { tracks.get(event.track)?.(); tracks.delete(event.track); };
    const paused = () => { if (stream.getAudioTracks().some((track) => track.readyState === 'live')) { entry.issue ??= 'interrupted'; this.report(); } };
    const started = () => { entry.generation++; entry.issue = undefined; this.report(); };
    stream.getAudioTracks().forEach(addTrack);
    stream.addEventListener('addtrack', added); stream.addEventListener('removetrack', removed);
    el.addEventListener('loadedmetadata', retry); el.addEventListener('canplay', retry); el.addEventListener('playing', started); el.addEventListener('pause', paused);
    entry.dispose = () => {
      stream.removeEventListener('addtrack', added); stream.removeEventListener('removetrack', removed);
      el.removeEventListener('loadedmetadata', retry); el.removeEventListener('canplay', retry); el.removeEventListener('playing', started); el.removeEventListener('pause', paused);
      for (const remove of tracks.values()) remove();
      el.pause(); el.srcObject = null;
    };
    el.autoplay = true; el.setAttribute('playsinline', ''); el.srcObject = stream; retry();
    return () => { if (this.entries.get(peerId) === entry) this.detach(peerId); };
  }
  private detach(peerId: number): void { const entry = this.entries.get(peerId); if (!entry) return; this.entries.delete(peerId); entry.dispose(); this.report(); }
  resumeAll(): Promise<void> { return Promise.all([...this.entries].map(([id, entry]) => this.attempt(id, entry))).then(() => {}); }
  retryInterrupted(): void { for (const [id, entry] of this.entries) if (entry.issue) void this.attempt(id, entry); }
  clear(): void { for (const peerId of [...this.entries.keys()]) this.detach(peerId); }
}
