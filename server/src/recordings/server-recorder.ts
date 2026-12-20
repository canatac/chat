import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from '../config.js';
import type { DB, RecordingRow } from '../db.js';
import { DocumentError, MiB } from '../documents/limits.js';
import type { MicrophoneTrack } from './store.js';

const RATE = 16_000;
const FRAME_MS = 200;
const SAMPLES = RATE * FRAME_MS / 1000;
const HEADER = 40; // UUID ASCII (36), numéro de trame uint32 LE, puis PCM mono s16le
const GAP = 'Un micro a cessé de transmettre. Certains propos peuvent manquer.';
const MISSING = 'Le serveur n’a pas reçu tous les micros.';

// Opus CBR à 48 kbit/s, avec marge pour le conteneur WebM et la liste de concaténation.
export function serverOutputLimit(waveBytes: number) {
  return Math.ceil(waveBytes / 4) + 2 * MiB;
}
const storageError = (error: unknown) => error instanceof DocumentError ? error.message : 'Écriture audio interrompue.';
type Source = { socket: object; seq: number; slot: number; last: number };
type Window = { name: string; frames: Map<number, Buffer> };

function wave(pcm: Buffer) {
  const b = Buffer.alloc(44);
  b.write('RIFF'); b.writeUInt32LE(36 + pcm.length, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([b, pcm]);
}

// Une horloge monotone commune, sans horodatage ni identité fournis par les clients.
// Aucun appel réseau, modèle ou FFmpeg dans le chemin de réception des trames.
export class ServerRecorder {
  private readonly start = performance.now();
  private readonly sources = new Map<number, Source>();
  private readonly waiting = new Map<number, number>();
  private readonly window = new Map<number, Window>();
  private readonly timer: NodeJS.Timeout;
  private first = 0;
  private last = -1;
  private lastPacket = this.start;
  private index = 0;
  private bytes = 0;
  private closed = false;
  private warning?: string;

  constructor(readonly take: RecordingRow, private config: Config, private db: DB, private directory: string,
    private callbacks: { changed(): void; saved(): void; interrupted(reason: string): void }) {
    this.timer = setInterval(() => this.tick(), FRAME_MS).unref();
  }

  get microphones() { return [...this.sources.keys()]; }
  get limit() { return this.config.CALL_RECORDING_MICS; }
  get segmentSeconds() { return this.config.CALL_SEGMENT_SECONDS; }

  expectMicrophone(userId: number) {
    if (!this.sources.has(userId) && !this.waiting.has(userId)) this.waiting.set(userId, performance.now());
  }

  detach(userId: number, socket?: object) {
    if (!socket) this.waiting.delete(userId);
    const source = this.sources.get(userId);
    if (source && (!socket || socket === source.socket)) {
      this.sources.delete(userId);
      this.callbacks.changed();
      return true;
    }
    return false;
  }

  receive(userId: number, socket: object, packet: Buffer) {
    if (this.closed || packet.length !== HEADER + SAMPLES * 2 || packet.toString('latin1', 0, 36) !== this.take.id) return;
    const source = this.sources.get(userId);
    const seq = packet.readUInt32LE(36);
    if (source && (socket !== source.socket || seq <= source.seq)) return;
    if (!source && this.sources.size >= this.limit) { this.warning = MISSING; return; }
    const now = performance.now();
    const clock = Math.max(this.first, Math.round((now - this.start) / FRAME_MS) - 1);
    let slot = clock;
    if (source) {
      // La séquence absorbe la gigue. Ne jamais accélérer l'horloge par une rafale.
      const next = source.slot + seq - source.seq;
      if (next > clock + 2 && seq === source.seq + 1) return;
      if (seq !== source.seq + 1 || next < clock - 2) this.warning = GAP;
      if (Math.abs(next - clock) <= 2) slot = Math.max(this.first, next);
      if (slot <= source.slot) return;
    }
    // Les fenêtres silencieuses ne sont complétées que si une piste revient.
    // Un délai global de 20 s borne aussi le retard du premier micro.
    if (now - this.lastPacket > 20_000) return;
    let track = this.window.get(userId);
    if (!track) {
      if (this.window.size >= this.limit) { this.warning = GAP; return; }
      const user = this.db.getUserById(userId);
      if (!user) return;
      const name = (user.display_name || user.name).replace(/[\[\]\r\n]/g, ' ').slice(0, 80);
      track = { name, frames: new Map() };
      this.window.set(userId, track);
    }
    if (!source && seq > 0) this.warning = GAP;
    this.waiting.delete(userId);
    this.lastPacket = now;
    this.last = Math.max(this.last, slot);
    track.frames.set(slot, packet.subarray(HEADER));
    this.sources.set(userId, { socket, seq, slot, last: now });
    if (!source) this.callbacks.changed();
  }

  private tick() {
    if (this.closed) return;
    const now = performance.now();
    for (const since of this.waiting.values()) if (now - since > 3000) this.warning = MISSING;
    for (const [id, source] of this.sources) {
      if (now - source.last > 3000) { this.warning = GAP; this.detach(id); }
    }
    if (now - this.lastPacket > 20_000) {
      this.callbacks.interrupted('Aucun flux de microphone reçu depuis 20 secondes.');
      return;
    }
    const end = this.first + this.segmentSeconds * 5;
    const full = this.last >= end - 1 && now - this.start >= end * FRAME_MS + 400;
    // Libérer la place d'un participant parti pendant la fenêtre si un autre arrive à la limite.
    const turnover = this.waiting.size > 0 && this.sources.size < this.limit && this.window.size === this.limit;
    if (full || turnover) {
      try { this.flush(Math.min(end, this.last + 1)); }
      catch (error) { this.callbacks.interrupted(storageError(error)); }
    }
  }

  stop(reason?: string) {
    clearInterval(this.timer);
    this.closed = true;
    if (!reason || !this.sources.size) {
      try {
        while (this.last >= this.first) this.flush(Math.min(this.last + 1, this.first + this.segmentSeconds * 5));
      } catch (error) { reason = storageError(error); }
    }
    this.window.clear();
    this.sources.clear();
    return reason ?? this.warning ?? (this.waiting.size ? MISSING : undefined);
  }

  private flush(end: number) {
    const mix = new Int32Array((end - this.first) * SAMPLES);
    const tracks: Omit<MicrophoneTrack, 'transcript'>[] = [];
    const files = new Map<string, Buffer>();
    for (const [user_id, { name, frames }] of this.window) {
      const pcm = Buffer.alloc(mix.length * 2);
      let begin = end, finish = this.first;
      for (const [slot, frame] of frames) {
        if (slot >= end) continue;
        const offset = (slot - this.first) * SAMPLES;
        frame.copy(pcm, offset * 2);
        let peak = 0;
        for (let i = 0; i < SAMPLES; i++) {
          const value = frame.readInt16LE(i * 2);
          peak = Math.max(peak, Math.abs(value));
          mix[offset + i] += value;
        }
        // Écarter les plages quasi nulles du fournisseur, jamais du mixage.
        if (peak >= 32) { begin = Math.min(begin, slot); finish = Math.max(finish, slot + 1); }
      }
      if (begin < finish) {
        const file = 'mic-' + randomUUID() + '.wav';
        const start = Math.max(0, begin - this.first - 1);
        files.set(file, wave(pcm.subarray(start * SAMPLES * 2, (finish - this.first + 1) * SAMPLES * 2)));
        tracks.push({ user_id, name, path: file, offset_ms: (begin - this.first) * FRAME_MS });
      }
    }
    const output = Buffer.alloc(mix.length * 2);
    for (let i = 0; i < mix.length; i++) output.writeInt16LE(Math.max(-32768, Math.min(32767, mix[i])), i * 2);
    const audio = wave(output);
    const file = 'segment-' + randomUUID() + '.wav';
    files.set(file, audio);
    const size = [...files.values()].reduce((sum, b) => sum + b.length, 0);
    if (this.bytes + size > this.config.RECORDING_MAX_MB * MiB) {
      throw new DocumentError(413, 'Plafond de stockage de la prise atteint.');
    }
    // Garder de quoi encoder le WebM même si ce lot approche le quota.
    const mixedBytes = end * SAMPLES * 2 + (this.index + 1) * 44;
    const release = this.config.fileResources!.reserve(size + serverOutputLimit(mixedBytes));
    const paths: string[] = [];
    try {
      for (const [key, data] of files) {
        const target = path.join(this.directory, key);
        const fd = fs.openSync(target, 'wx', 0o600);
        paths.push(target);
        try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
      }
      this.db.transaction(() => {
        this.db.recordingSegments.add({ recording_id: this.take.id, idx: this.index, path: file, size: audio.length,
          hash: createHash('sha256').update(audio).digest('hex'), mime: 'audio/wav' });
        for (const track of tracks) this.db.recordingSegments.addTrack(this.take.id, this.index, track);
      });
    } catch (error) {
      for (const target of paths) fs.rmSync(target, { force: true });
      throw error;
    } finally { release(); }
    for (const [id, track] of this.window) {
      for (const key of track.frames.keys()) if (key < end) track.frames.delete(key);
      if (!track.frames.size) this.window.delete(id);
    }
    this.index++;
    this.bytes += size;
    this.first = end;
    this.callbacks.saved();
  }
}
