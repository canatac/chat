import { relayMicrophone } from './microphone';
import { api } from './api';
import type { ChatSocket } from './ws';

export type VideoSource = 'camera' | 'screen';
interface VideoDescription { mid: string; source: VideoSource }

export interface CallSessionHandlers {
  onAudioTrack: (peerId: number, track: MediaStreamTrack, stream: MediaStream) => void;
  onVideoTrack: (peerId: number, track: MediaStreamTrack, stream: MediaStream, source?: VideoSource) => void;
  onVideoRemoved: (peerId: number, track: MediaStreamTrack) => void;
  onLocalVideo: (source: VideoSource, stream: MediaStream | null) => void;
  onPeerRemoved: (peerId: number) => void;
  onPeerState: (peerId: number, state: string) => void;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
let iceServersCache: RTCIceServer[] | null = null;

export async function loadIceServers(): Promise<RTCIceServer[]> {
  if (iceServersCache) return iceServersCache;
  try {
    const cfg = await api.rtcConfig();
    iceServersCache = cfg.iceServers?.length ? cfg.iceServers : DEFAULT_ICE_SERVERS;
  } catch {
    iceServersCache = DEFAULT_ICE_SERVERS;
  }
  return iceServersCache;
}

interface Peer {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  remoteReady: boolean;
  ignoreOffer: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  remoteSet: boolean;
  audioStream: MediaStream;
  settingAnswer: boolean;
  videos: Map<MediaStreamTrack, { stream: MediaStream; mid: string | null; detach: () => void }>;
  remoteSources: Map<string, VideoSource>;
  iceRestarted: boolean;
  disconnectTimer: number | null;
}

export class CallSession {
  private peers = new Map<number, Peer>();
  private localStream: MediaStream | null = null;
  private videoStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private readonly ws: ChatSocket;
  private readonly userId: number;
  readonly callId: number;
  private closed = false;
  private readonly handlers: CallSessionHandlers;
  private unlockCtx: AudioContext | null = null;
  private recorder: MediaRecorder | null = null;
  private recorders = new Set<MediaRecorder>();
  private recordingTimer: number | null = null;
  private recordingFinishing = false;
  private onSegmentCallback: ((blob: Blob) => void) | null = null;
  private recordCtx: AudioContext | null = null;
  private recordDest: MediaStreamAudioDestinationNode | null = null;
  private mixSources = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
  private lastMimeType = '';
  private onStopCallback: (() => void) | null = null;

  constructor(ws: ChatSocket, userId: number, callId: number, handlers: CallSessionHandlers) {
    this.ws = ws;
    this.userId = userId;
    this.callId = callId;
    this.handlers = handlers;
  }

  private unlockAudio(): void {
    try {
      if (!this.unlockCtx) this.unlockCtx = new AudioContext();
      void this.unlockCtx.resume().catch(() => {});
      const ctx = this.unlockCtx;
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore
    }
  }

  async acquireLocalMedia(): Promise<MediaStream> {
    this.unlockAudio();
    this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    return this.localStream;
  }

  attachLocalStream(stream: MediaStream): void {
    this.unlockAudio();
    this.localStream = stream;
  }

  getLocalStream(): MediaStream | null {
    return this.localStream;
  }

  private microphoneSequence = { id: '', next: 0 };

  relay(id: string, issue: (message: string | null) => void) {
    const track = this.localStream?.getAudioTracks()[0];
    if (!track || !this.unlockCtx) {
      issue('Micro indisponible. Vérifiez les permissions du navigateur.');
      return;
    }
    if (this.microphoneSequence.id !== id) this.microphoneSequence = { id, next: 0 };
    return relayMicrophone(this.unlockCtx, track, this.ws, this.microphoneSequence, issue);
  }

  resumeMicrophone() {
    this.unlockAudio();
  }

  hasPeer(peerId: number): boolean {
    return this.peers.has(peerId);
  }

  async audioDiagnostics() {
    let receivedBytes = 0; let measured = false;
    await Promise.all([...this.peers.values()].map(async ({ pc }) => {
      try {
        const stats = await pc.getStats(); measured = true;
        stats.forEach((s) => { if (s.type === 'inbound-rtp' && (s.kind === 'audio' || s.mediaType === 'audio')) receivedBytes += Number(s.bytesReceived ?? 0); });
      } catch { /* Some engines do not expose every RTC statistic. */ }
    }));
    return { peers: this.peers.size, connected: [...this.peers.values()].filter(({ pc }) => pc.connectionState === 'connected').length, receivedBytes, measured };
  }

  private sendSignal(peerId: number, data: unknown): void {
    this.ws.sendRaw({ type: 'signal', to: peerId, callId: this.callId, data });
  }

  private createPeer(peerId: number): Peer {
    const pc = new RTCPeerConnection({ iceServers: iceServersCache ?? DEFAULT_ICE_SERVERS });
    const peer: Peer = {
      pc,
      polite: this.userId < peerId,
      makingOffer: false,
      remoteReady: false,
      ignoreOffer: false,
      pendingCandidates: [],
      remoteSet: false,
      audioStream: new MediaStream(),
      settingAnswer: false,
      videos: new Map(),
      remoteSources: new Map(),
      iceRestarted: false,
      disconnectTimer: null,
    };
    this.peers.set(peerId, peer);
    if (this.localStream) for (const t of this.localStream.getTracks()) pc.addTrack(t, this.localStream);
    if (this.videoStream) for (const t of this.videoStream.getTracks()) pc.addTrack(t, this.videoStream);
    if (this.screenStream) for (const t of this.screenStream.getTracks()) pc.addTrack(t, this.screenStream);

    // L'événement WebRTC regroupe les ajouts et retraits, y compris pendant une autre offre.
    pc.onnegotiationneeded = () => void this.negotiate(peerId, peer);
    pc.onicecandidate = (ev) => {
      if (this.peers.get(peerId) === peer && ev.candidate) this.sendSignal(peerId, { candidate: ev.candidate.toJSON() });
    };
    pc.ontrack = (event) => {
      if (this.peers.get(peerId) === peer) this.onTrack(peerId, event);
    };
    pc.onconnectionstatechange = () => {
      if (this.peers.get(peerId) === peer) this.onConnState(peerId);
    };
    // La présence HTTP peut précéder la création de la session média. Les deux
    // extrémités se signalent dès que leur gestionnaire WebSocket est prêt.
    this.sendSignal(peerId, { media: peer.polite ? 'hello' : 'ready' });
    return peer;
  }

  private async negotiate(peerId: number, peer: Peer) {
    const { pc } = peer;
    // Un seul émetteur initie la connexion. Firefox peut conserver les paramètres
    // ICE d’une offre initiale annulée quand les deux côtés négocient à la fois.
    if (!pc.remoteDescription && (!peer.polite || !peer.remoteReady)) return;
    if (this.peers.get(peerId) !== peer || peer.makingOffer || pc.signalingState !== 'stable') return;
    try {
      peer.makingOffer = true;
      await pc.setLocalDescription();
      this.sendDescription(peerId, peer);
    } catch (err) {
      if (this.peers.get(peerId) === peer) console.error('negotiationneeded', err);
    } finally { peer.makingOffer = false; }
  }

  private sendDescription(peerId: number, peer: Peer): void {
    if (this.peers.get(peerId) !== peer || !peer.pc.localDescription) return;
    const videos: VideoDescription[] = [];
    for (const { sender, mid } of peer.pc.getTransceivers()) {
      if (mid === null || sender.track?.kind !== 'video') continue;
      videos.push({ mid, source: this.screenStream?.getTracks().includes(sender.track) ? 'screen' : 'camera' });
    }
    this.sendSignal(peerId, { sdp: peer.pc.localDescription, videos });
  }

  private onTrack(peerId: number, ev: RTCTrackEvent): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    const track = ev.track;
    if (track.kind === 'audio') {
      this.unlockAudio();
      track.onended = () => { peer.audioStream.removeTrack(track); this.detachFromMix(track); };
      if (!peer.audioStream.getTracks().includes(track)) peer.audioStream.addTrack(track);
      if (this.isRecording()) this.attachToMix(track);
      this.handlers.onAudioTrack(peerId, track, peer.audioStream);
      return;
    }
    if (track.kind !== 'video') return;
    // removeTrack côté émetteur peut ne déclencher que removetrack sur le flux distant.
    // Un simple mute, notamment pendant une perte de paquets, ne termine pas le partage.
    peer.videos.get(track)?.detach();
    const remote = ev.streams[0];
    const mid = ev.transceiver.mid;
    const stream = new MediaStream([track]);
    const remove = (event: MediaStreamTrackEvent) => { if (event.track === track) detach(); };
    const detach = () => {
      track.removeEventListener('ended', detach);
      remote?.removeEventListener('removetrack', remove);
      if (peer.videos.get(track)?.stream !== stream) return;
      peer.videos.delete(track);
      if (this.peers.get(peerId) === peer) this.handlers.onVideoRemoved(peerId, track);
    };
    peer.videos.set(track, { stream, mid, detach });
    track.addEventListener('ended', detach);
    remote?.addEventListener('removetrack', remove);
    this.handlers.onVideoTrack(peerId, track, stream, mid === null ? undefined : peer.remoteSources.get(mid));
  }

  private onConnState(peerId: number): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    const st = peer.pc.connectionState;
    this.handlers.onPeerState(peerId, st);
    if (st === 'disconnected') {
      if (peer.disconnectTimer) clearTimeout(peer.disconnectTimer);
      peer.disconnectTimer = window.setTimeout(() => {
        if (peer.pc.connectionState === 'disconnected' && !peer.iceRestarted) {
          peer.iceRestarted = true;
          try {
            peer.pc.restartIce();
          } catch {
            // ignore
          }
        }
      }, 8000);
      return;
    }
    if (peer.disconnectTimer) {
      clearTimeout(peer.disconnectTimer);
      peer.disconnectTimer = null;
    }
    if (st === 'connected') peer.iceRestarted = false;
    if (st === 'failed') {
      if (!peer.iceRestarted) {
        peer.iceRestarted = true;
        try {
          peer.pc.restartIce();
        } catch {
          // ignore
        }
      } else {
        this.removePeer(peerId);
      }
    }
    if (st === 'closed') this.removePeer(peerId);
  }

  private removePeer(peerId: number): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId);
    if (peer.disconnectTimer) clearTimeout(peer.disconnectTimer);
    for (const t of peer.audioStream.getTracks()) this.detachFromMix(t);
    for (const video of peer.videos.values()) video.detach();
    try {
      peer.pc.close();
    } catch {
      // ignore
    }
    this.handlers.onPeerRemoved(peerId);
  }

  syncPeers(participants: { id: number }[]): void {
    const present = new Set(participants.map(({ id }) => id));
    for (const id of this.peers.keys()) {
      if (!present.has(id)) this.removePeer(id);
    }
    if (!this.closed) for (const id of present) {
      if (id !== this.userId && !this.peers.has(id)) this.createPeer(id);
    }
  }

  async handleSignal(from: number, data: unknown): Promise<void> {
    if (this.closed || from === this.userId || !data || typeof data !== 'object') return;
    const peer = this.peers.get(from) ?? this.createPeer(from);
    const pc = peer.pc;
    const d = data as { media?: string; sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit; videos?: VideoDescription[] };
    if (d.media === 'hello' && !peer.polite) {
      this.sendSignal(from, { media: 'ready' });
      return;
    }
    if (d.media === 'ready' && peer.polite && !peer.remoteReady && !pc.remoteDescription) {
      peer.remoteReady = true;
      await this.negotiate(from, peer);
      return;
    }
    try {
      if (d.sdp) {
        const readyForOffer = !peer.makingOffer && (pc.signalingState === 'stable' || peer.settingAnswer);
        const offerCollision = d.sdp.type === 'offer' && !readyForOffer;
        peer.ignoreOffer = !peer.polite && offerCollision;
        if (peer.ignoreOffer) return;
        peer.settingAnswer = d.sdp.type === 'answer';
        try { await pc.setRemoteDescription(d.sdp); }
        finally { peer.settingAnswer = false; }
        if (this.peers.get(from) !== peer) return;
        if (Array.isArray(d.videos)) {
          const sources = new Map<string, VideoSource>();
          for (const video of d.videos) {
            if (typeof video?.mid === 'string' && (video.source === 'screen' || video.source === 'camera')) {
              sources.set(video.mid, video.source);
            }
          }
          peer.remoteSources = sources;
          for (const [track, video] of peer.videos) {
            if (video.mid === null) continue;
            const source = sources.get(video.mid);
            if (!source) video.detach();
            else this.handlers.onVideoTrack(from, track, video.stream, source);
          }
        }
        peer.remoteSet = true;
        for (const c of peer.pendingCandidates.splice(0)) {
          try {
            await pc.addIceCandidate(c);
          } catch {
            // ignore
          }
        }
        if (d.sdp.type === 'offer') {
          await pc.setLocalDescription();
          this.sendDescription(from, peer);
        }
      } else if (d.candidate) {
        if (!peer.remoteSet) {
          peer.pendingCandidates.push(d.candidate);
          return;
        }
        try {
          await pc.addIceCandidate(d.candidate);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      if (this.peers.get(from) === peer) console.error('handleSignal', err);
    }
  }

  setMuted(muted: boolean): void {
    this.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = !muted;
    });
  }

  private readonly capturing = new Set<VideoSource>();

  async startVideo(source: VideoSource): Promise<void> {
    if (this.closed || this.capturing.has(source) || (source === 'screen' ? this.screenStream : this.videoStream)) return;
    this.capturing.add(source);
    try {
      const stream = source === 'screen'
        ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
        : await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      const track = stream.getVideoTracks()[0];
      if (this.closed || !track || track.readyState === 'ended') {
        stream.getTracks().forEach((t) => t.stop());
        if (!this.closed) throw new Error('La capture vidéo a été interrompue. Réessayez.');
        return;
      }
      if (source === 'screen') this.screenStream = stream;
      else this.videoStream = stream;
      track.onended = () => this.stopVideo(source, stream);
      try {
        for (const { pc } of this.peers.values()) pc.addTrack(track, stream);
        this.handlers.onLocalVideo(source, stream);
      } catch (error) {
        this.stopVideo(source, stream);
        throw error;
      }
    } finally { this.capturing.delete(source); }
  }

  stopVideo(source: VideoSource, expected?: MediaStream): void {
    const stream = source === 'screen' ? this.screenStream : this.videoStream;
    if (!stream || (expected && stream !== expected)) return;
    if (source === 'screen') this.screenStream = null;
    else this.videoStream = null;
    const tracks = stream.getTracks();
    for (const track of tracks) { track.onended = null; track.stop(); }
    this.handlers.onLocalVideo(source, null);
    for (const { pc } of this.peers.values()) {
      if (pc.signalingState === 'closed') continue;
      for (const sender of pc.getSenders()) if (sender.track && tracks.includes(sender.track)) pc.removeTrack(sender);
    }
  }

  private pickRecorderMimeType(): string {
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
    for (const c of candidates) {
      try {
        if (MediaRecorder.isTypeSupported(c)) return c;
      } catch {
        // ignore
      }
    }
    return '';
  }

  recorderMimeType(): string {
    return this.lastMimeType;
  }

  recordingExtension(): string {
    if (this.lastMimeType.includes('mp4')) return 'm4a';
    if (this.lastMimeType.includes('ogg')) return 'ogg';
    return 'webm';
  }

  private attachToMix(track: MediaStreamTrack): void {
    if (!this.recordCtx || !this.recordDest || this.mixSources.has(track)) return;
    try {
      const src = this.recordCtx.createMediaStreamSource(new MediaStream([track]));
      src.connect(this.recordDest);
      this.mixSources.set(track, src);
    } catch {
      // ignore
    }
  }

  private detachFromMix(track: MediaStreamTrack): void {
    const src = this.mixSources.get(track);
    if (src) {
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      this.mixSources.delete(track);
    }
  }

  startRecording(onSegment: (blob: Blob) => void, segmentSeconds = 60): void {
    if (this.recorder) return;
    this.lastMimeType = this.pickRecorderMimeType();
    if (!this.lastMimeType && typeof MediaRecorder !== 'undefined') {
      try {
        new MediaRecorder(new MediaStream());
      } catch {
        // non supporté
      }
    }
    this.recordCtx = new AudioContext();
    void this.recordCtx.resume();
    this.recordDest = this.recordCtx.createMediaStreamDestination();
    for (const t of this.localStream?.getAudioTracks() ?? []) this.attachToMix(t);
    for (const peer of this.peers.values()) {
      for (const t of peer.audioStream.getAudioTracks()) this.attachToMix(t);
    }
    this.onSegmentCallback = onSegment;
    this.recordingFinishing = false;
    this.startRecordingSegment(Math.min(60, Math.max(5, segmentSeconds)) * 1000);
  }

  private startRecordingSegment(interval: number, previous?: MediaRecorder): void {
    if (!this.recordDest || this.recordingFinishing) return;
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(this.recordDest.stream, { ...(this.lastMimeType ? { mimeType: this.lastMimeType } : {}), audioBitsPerSecond: 64_000 });
    this.lastMimeType = recorder.mimeType || this.lastMimeType || 'audio/webm';
    this.recorder = recorder;
    this.recorders.add(recorder);
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onstart = () => {
      // La prise suivante démarre avant l'arrêt de la précédente : pas de trou
      // de capture lors du découpage, au prix d'un très bref recouvrement.
      if (previous && previous.state !== 'inactive') previous.stop();
      if (!this.recordingFinishing) this.recordingTimer = window.setTimeout(() => this.startRecordingSegment(interval, recorder), interval);
    };
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: recorder.mimeType || this.lastMimeType });
      if (blob.size) this.onSegmentCallback?.(blob);
      this.recorders.delete(recorder);
      if (this.recordingFinishing && this.recorders.size === 0) {
        this.recorder = null;
        for (const track of this.mixSources.keys()) this.detachFromMix(track);
        void this.recordCtx?.close(); this.recordCtx = null; this.recordDest = null;
        this.onSegmentCallback = null;
        const cb = this.onStopCallback; this.onStopCallback = null; cb?.();
      }
    };
    recorder.start();
  }

  stopRecordingWith(onComplete: () => void): void {
    this.onStopCallback = onComplete;
    this.stopRecording();
  }

  stopRecording(): void {
    this.recordingFinishing = true;
    if (this.recordingTimer !== null) window.clearTimeout(this.recordingTimer);
    this.recordingTimer = null;
    for (const recorder of this.recorders) if (recorder.state !== 'inactive') recorder.stop();
    this.recorder = null;
  }

  isRecording(): boolean {
    return this.recorder !== null && this.recorder.state !== 'inactive';
  }

  leave(): void {
    this.closed = true;
    this.stopRecording();
    for (const t of this.localStream?.getTracks() ?? []) t.stop();
    for (const t of [...this.screenStream?.getTracks() ?? [], ...this.videoStream?.getTracks() ?? []]) { t.onended = null; t.stop(); }
    for (const peerId of [...this.peers.keys()]) this.removePeer(peerId);
    this.localStream = null;
    this.videoStream = null;
    this.screenStream = null;
    void this.unlockCtx?.close();
    this.unlockCtx = null;
  }
}
