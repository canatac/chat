import { useEffect, useRef } from 'react';
import type { CallAudioPlayback } from '../callAudioPlayback';

export default function RemoteCallAudio({ peerId, stream, playback }: { peerId: number; stream: MediaStream; playback: CallAudioPlayback }) {
  const element = useRef<HTMLAudioElement>(null);
  useEffect(() => { if (element.current) return playback.attach(peerId, element.current, stream); }, [peerId, stream, playback]);
  return <audio ref={element} autoPlay playsInline aria-label={'Audio du participant ' + peerId} />;
}
