import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { DocumentError } from '../documents/limits.js';

// N’autoriser ni liste de lecture, ni URL distante pour les médias fournis par un utilisateur.
export const localMediaArgs = ['-protocol_whitelist', 'file', '-format_whitelist',
  'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav,flac,aac,aiff,asf,amr,mpeg,mpegts'];

const pcmArgs = ['-ac', '1', '-ar', '16000', '-f', 's16le'];
export const bytesPerSecond = 16000 * 2;

export async function inspectAudio(file: string, signal?: AbortSignal) {
  const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', ...localMediaArgs,
    '-select_streams', 'a:0', '-show_entries', 'stream=codec_type,duration:format=duration', '-of', 'json', file],
    { timeout: 20_000, maxBuffer: 8_192, signal });
  const result = JSON.parse(stdout);
  const stream = result.streams?.[0];
  if (stream?.codec_type !== 'audio') throw new DocumentError(415, 'Aucune piste audio lisible. Vérifiez le média.');
  const duration = Number(stream.duration) || Number(result.format?.duration);
  return Number.isFinite(duration) && duration > 0 ? duration : null;
}

// Certains WebM produits en flux n’ont pas de durée dans l’en-tête. Additionner
// la durée des paquets sans décoder une seconde fois ni charger la liste en mémoire.
export async function estimatePacketSeconds(file: string) {
  const probe = spawn('ffprobe', ['-v', 'error', ...localMediaArgs, '-select_streams', 'a:0',
    '-show_entries', 'packet=duration_time', '-of', 'csv=p=0', file],
    { timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
  const finished = new Promise<boolean>(resolve => {
    probe.once('error', () => resolve(false));
    probe.once('close', code => resolve(code === 0));
  });
  let total = 0;
  let unknown = false;
  const lines = createInterface({ input: probe.stdout });
  lines.on('line', line => {
    if (!line) return;
    const seconds = Number(line.split(',', 1)[0]);
    if (Number.isFinite(seconds) && seconds > 0) total += seconds;
    else unknown = true;
  });
  return await finished && total && !unknown ? total : null;
}

// La durée ne sert qu’à estimer la progression. On lit jusqu’à EOF,
// y compris le dernier fragment, sans recherche temporelle entre deux morceaux.
// Une seule fenêtre PCM réutilisée (moins de 20 Mio), freinée par le consommateur.
export async function* audioChunks(file: string, seconds: number): AsyncGenerator<Buffer> {
  // Les horodatages de WebM assemblés peuvent se chevaucher entre deux prises.
  // Dater la sortie PCM selon les échantillons réellement décodés, comme au secours.
  // Ni compensation des trous par du silence ni abandon de paquets audio.
  const decoder = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-threads', '1', ...localMediaArgs,
    '-i', file, '-map', '0:a:0', '-vn', '-threads', '1', '-af', 'aresample=16000,asetpts=N/SR/TB',
    ...pcmArgs, 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  // WebM endommagé : ffmpeg peut signaler une fin prématurée et quitter avec le code 0.
  let decodeError = false;
  decoder.stderr.on('data', () => { decodeError = true; });
  const finished = new Promise<boolean>((resolve) => {
    decoder.once('error', () => resolve(false));
    decoder.once('close', (code) => resolve(code === 0));
  });
  const capacity = Math.min(600, seconds) * bytesPerSecond;
  // Garder une seconde de marge pour ne pas envoyer 10 ms isolées à la fin d’un WebM.
  const pcm = Buffer.allocUnsafe(capacity + bytesPerSecond);
  let used = 0;
  try {
    for await (const data of decoder.stdout) {
      let offset = 0;
      while (offset < data.length) {
        const n = data.copy(pcm, used, offset, offset + pcm.length - used);
        offset += n;
        used += n;
        if (used === pcm.length) {
          yield pcm.subarray(0, capacity);
          pcm.copy(pcm, 0, capacity);
          used -= capacity;
        }
      }
    }
    if (!await finished || decodeError || !used || used % 2 !== 0) {
      throw new DocumentError(422, 'Décodage audio interrompu. Aucune transcription partielle publiée. Vérifiez le fichier.');
    }
    yield pcm.subarray(0, used);
  } finally {
    if (decoder.exitCode === null) decoder.kill('SIGKILL');
    await finished;
  }
}

export async function encodeChunk(pcm: Buffer, target: string, maxBytes: number) {
  await new Promise<void>((resolve, reject) => {
    const child = execFile('ffmpeg', ['-v', 'error', '-nostdin', ...pcmArgs, '-i', 'pipe:0', '-threads', '1',
      '-c:a', 'libopus', '-b:a', '32k', '-vbr', 'off', '-fs', String(maxBytes), '-y', target],
    { timeout: 120_000, maxBuffer: 65536 }, (error) => error ? reject(error) : resolve());
    child.stdin!.on('error', reject);
    child.stdin!.end(pcm);
  });
  if (fs.statSync(target).size >= maxBytes) throw new DocumentError(413, 'Segment STT trop volumineux. Réduisez STT_CHUNK_MINUTES.');
}
