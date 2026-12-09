import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CallAudioPlayback, type PeerAudioIssue } from '../src/callAudioPlayback.js';
import { mediaError, requireCallSupport, callCapabilities } from '../src/callCapabilities.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
class Track extends EventTarget { readyState = 'live'; }
class Stream extends EventTarget {
  tracks = [new Track()];
  getAudioTracks() { return this.tracks; }
  add() { const track = new Track(); this.tracks.push(track); const event = new Event('addtrack'); Object.defineProperty(event, 'track', { value: track }); this.dispatchEvent(event); return track; }
}
class Audio extends EventTarget {
  autoplay = false; muted = true; srcObject: unknown = null; calls = 0; paused = true;
  result: () => Promise<void> = () => Promise.reject(new DOMException('Denied', 'NotAllowedError'));
  play() { this.calls++; return this.result(); }
  pause() { this.paused = true; }
  setAttribute() {}
}
const attach = (player: CallAudioPlayback, id: number, el: Audio, stream = new Stream()) => player.attach(id, el as unknown as HTMLAudioElement, stream as unknown as MediaStream);

test('lecture : un refus asynchrone reste visible jusqu’à la réussite réelle du clic de reprise', async () => {
  let issues: PeerAudioIssue[] = []; const player = new CallAudioPlayback((value) => { issues = value; }); const audio = new Audio();
  attach(player, 1, audio); await tick(); assert.equal(issues[0]?.issue, 'blocked');
  let reject!: (reason: unknown) => void; audio.result = () => new Promise((_, no) => { reject = no; });
  const pending = player.resumeAll(); assert.equal(issues[0]?.issue, 'blocked');
  reject(new DOMException('Still denied', 'NotAllowedError')); await pending; assert.equal(issues[0]?.issue, 'blocked');
  audio.result = async () => {}; await player.resumeAll(); assert.deepEqual(issues, []); assert.equal(audio.muted, false); player.clear();
});
test('lecture : tous les play sont appelés pendant le même geste utilisateur et les refus sont par participant', async () => {
  let issues: PeerAudioIssue[] = []; const player = new CallAudioPlayback((value) => { issues = value; }); const a = new Audio(), b = new Audio();
  attach(player, 1, a); attach(player, 2, b); await tick(); a.result = async () => {};
  const before = [a.calls, b.calls]; const pending = player.resumeAll();
  assert.equal(a.calls, before[0] + 1); assert.equal(b.calls, before[1] + 1); await pending;
  assert.deepEqual(issues, [{ peerId: 2, issue: 'blocked' }]); player.clear();
});
test('lecture : reprise d’une piste tardive et distinction entre interruption et refus autoplay', async () => {
  let issues: PeerAudioIssue[] = []; const player = new CallAudioPlayback((value) => { issues = value; }); const audio = new Audio(); const stream = new Stream();
  audio.result = () => Promise.reject(new DOMException('Track loading', 'AbortError'));
  attach(player, 1, audio, stream); await tick(); assert.equal(issues[0]?.issue, 'interrupted');
  audio.result = async () => {}; const before = audio.calls; stream.tracks[0].dispatchEvent(new Event('unmute')); await tick();
  assert.ok(audio.calls > before); assert.deepEqual(issues, []);
  const track = stream.add(); await tick(); const count = audio.calls; track.dispatchEvent(new Event('unmute')); await tick(); assert.ok(audio.calls > count);
  player.clear(); const end = audio.calls; track.dispatchEvent(new Event('unmute')); await tick(); assert.equal(audio.calls, end); assert.equal(audio.srcObject, null);
});
test('lecture : les anciennes promesses et anciens éléments ne rétablissent pas une erreur après retrait', async () => {
  let issues: PeerAudioIssue[] = []; const player = new CallAudioPlayback((value) => { issues = value; }); const old = new Audio(); let reject!: (value: unknown) => void;
  old.result = () => new Promise((_, no) => { reject = no; }); const dispose = attach(player, 1, old);
  const current = new Audio(); current.result = async () => {}; attach(player, 1, current); await tick(); dispose();
  reject(new DOMException('Old error', 'NotAllowedError')); await tick(); assert.deepEqual(issues, []); assert.ok(current.srcObject);
  player.clear();
});
test('permissions : messages distincts pour refus, absence de micro et périphérique occupé', () => {
  assert.match(mediaError(new DOMException('', 'NotAllowedError')).message, /autorisé/);
  assert.match(mediaError(new DOMException('', 'NotFoundError')).message, /Aucun microphone/);
  assert.match(mediaError(new DOMException('', 'NotReadableError')).message, /ne peut pas être ouvert/);
});
test('capacités : WebRTC sécurisé reste utilisable quand seul le partage ou l’enregistrement manque', () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'navigator', 'RTCPeerConnection', 'MediaRecorder']) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { isSecureContext: true } });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia() {} } } });
    Object.defineProperty(globalThis, 'RTCPeerConnection', { configurable: true, value: class {} });
    Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: undefined });
    assert.doesNotThrow(requireCallSupport); assert.equal(callCapabilities().screen, false); assert.equal(callCapabilities().recording, false);
    (globalThis as unknown as { window: { isSecureContext: boolean } }).window.isSecureContext = false;
    assert.throws(requireCallSupport, /HTTPS/);
  } finally { for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } }
});
