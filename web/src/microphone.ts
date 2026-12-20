import type { ChatSocket } from './ws';

// La capture appartient à la session d'appel. Réduire la fenêtre ne coupe pas le micro.
export function relayMicrophone(context: AudioContext, track: MediaStreamTrack, socket: ChatSocket,
  sequence: { id: string; next: number }, issue: (message: string | null) => void) {
  let closed = false;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  const uuid = new TextEncoder().encode(sequence.id);
  const state = () => {
    if (closed) return;
    if (track.readyState !== 'live' || (track.enabled && track.muted)) {
      issue('Le navigateur ne reçoit plus votre micro. Vérifiez le périphérique et ses autorisations.');
    } else issue(context.state === 'running' ? null : 'Votre navigateur a suspendu l’enregistrement de votre micro.');
  };
  context.addEventListener('statechange', state);
  for (const event of ['mute', 'unmute', 'ended']) track.addEventListener(event, state);
  const start = async () => {
    await context.audioWorklet.addModule('/recording-microphone.js');
    if (closed) return;
    source = context.createMediaStreamSource(new MediaStream([track]));
    node = new AudioWorkletNode(context, 'recording-microphone', { channelCount: 1, channelCountMode: 'explicit' });
    node.port.onmessage = ({ data }: MessageEvent<Int16Array>) => {
      if (closed || track.readyState !== 'live' || (track.enabled && track.muted)) return;
      const frame = new ArrayBuffer(40 + data.byteLength);
      new Uint8Array(frame).set(uuid);
      const view = new DataView(frame);
      view.setUint32(36, sequence.next++, true);
      // Si le micro vient d'être coupé, ne pas expédier les derniers échantillons en attente.
      if (track.enabled && !track.muted) {
        for (let i = 0; i < data.length; i++) view.setInt16(40 + i * 2, data[i], true);
      }
      socket.sendRecordingFrame(frame);
    };
    node.onprocessorerror = () => { if (!closed) issue('Le traitement de votre micro a été interrompu.'); };
    source.connect(node).connect(context.destination);
    state();
  };
  void start().catch(() => {
    if (!closed) issue('Votre piste est indisponible. Vérifiez le micro et utilisez un navigateur récent en HTTPS.');
  });
  return () => {
    closed = true;
    context.removeEventListener('statechange', state);
    for (const event of ['mute', 'unmute', 'ended']) track.removeEventListener(event, state);
    source?.disconnect();
    if (node) {
      node.port.onmessage = null;
      node.port.postMessage('stop');
      node.disconnect();
    }
  };
}
