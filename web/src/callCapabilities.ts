export function callCapabilities() {
  return { secure: window.isSecureContext, capture: typeof navigator.mediaDevices?.getUserMedia === 'function',
    connection: typeof RTCPeerConnection !== 'undefined', screen: typeof navigator.mediaDevices?.getDisplayMedia === 'function',
    recording: typeof MediaRecorder !== 'undefined' };
}
export function requireCallSupport(): void {
  const c = callCapabilities();
  if (!c.secure) throw new Error('Les appels nécessitent HTTPS ou localhost. Ouvre l’adresse sécurisée de la chatroom.');
  if (!c.capture || !c.connection) throw new Error('Les appels audio WebRTC ne sont pas disponibles dans ce navigateur ou ce contexte. Utilise une version récente de Safari, Chrome, Edge ou Firefox.');
}
export function mediaError(err: unknown): Error {
  const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return new Error('Micro/caméra non autorisé. Vérifie les réglages du site et les autorisations du navigateur dans les réglages de confidentialité de macOS ou de ton système.');
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return new Error('Aucun microphone ou caméra disponible. Vérifie le branchement et le périphérique choisi par ton système.');
  if (name === 'NotReadableError' || name === 'TrackStartError') return new Error('Le microphone ou la caméra ne peut pas être ouvert. Vérifie son utilisation par une autre application et les réglages du système.');
  if (name === 'SecurityError') return new Error('La capture audio/vidéo est bloquée par les paramètres de sécurité du navigateur. Vérifie HTTPS et les autorisations du site.');
  return err instanceof Error ? err : new Error(String(err));
}
