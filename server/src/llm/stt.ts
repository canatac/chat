import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '../config.js';

export interface SttConfig {
  provider: string;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  language?: string;
}

const STT_BASES: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  'openai-compatible': 'https://api.openai.com/v1',
};

export function toSttConfig(cfg: Config): SttConfig {
  return {
    provider: cfg.STT_PROVIDER,
    baseUrl: cfg.STT_BASE_URL || undefined,
    apiKey: cfg.STT_API_KEY || cfg.LLM_API_KEY || undefined,
    model: cfg.STT_MODEL,
    language: cfg.STT_LANGUAGE || undefined,
  };
}

export function sttConfigured(cfg: Config): boolean {
  const stt = toSttConfig(cfg);
  return Boolean(stt.baseUrl || stt.apiKey);
}

// Aucune liste de lecture ou URL distante pour les médias fournis par un utilisateur.
export const localMediaArgs = ['-protocol_whitelist', 'file', '-format_whitelist',
  'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav,flac,aac,aiff,asf,amr,mpeg,mpegts'];

export function isAudioMime(mime: string, name: string): boolean {
  return /^(?:audio\/|video\/webm(?:;|$))/i.test(mime) || /\.(webm|mp3|wav|m4a|ogg|oga|mp4|flac)$/i.test(name);
}

export function resolveSttBaseUrl(stt: SttConfig): string {
  if (stt.baseUrl) return stt.baseUrl.replace(/\/+$/, '');
  const known = STT_BASES[stt.provider.toLowerCase()];
  if (known) return known;
  throw new Error(`STT_BASE_URL requis pour le provider STT "${stt.provider}"`);
}

export interface TranscriptionRequest {
  url: string;
  headers: Record<string, string>;
  model: string;
  language?: string;
  responseFormat: string;
  filename: string;
  mime: string;
}

export function buildTranscriptionRequest(stt: SttConfig, filename: string, mime: string, withDuration = false): TranscriptionRequest {
  return {
    url: `${resolveSttBaseUrl(stt)}/audio/transcriptions`,
    headers: stt.apiKey ? { Authorization: `Bearer ${stt.apiKey}` } : {},
    model: stt.model,
    language: stt.language,
    responseFormat: withDuration ? 'verbose_json' : 'text',
    filename,
    mime,
  };
}

export interface TranscriptionResult {
  text: string;
  durationSeconds: number | null;
}

export interface SttProgress {
  phase: 'start' | 'prepare' | 'segment' | 'done';
  sizeMb?: number;
  segment?: number;
  totalSegments?: number;
  durationSeconds?: number | null;
}

export type SttProgressCb = (p: SttProgress) => void;

export function parseTranscriptionVerboseJson(json: unknown): TranscriptionResult {
  const j = json as { text?: string; segments?: unknown[]; duration?: number; usage?: { duration?: number; seconds?: number; input_tokens?: number } };
  if (!j || typeof j.text !== 'string' || (!j.text.trim() && !(Array.isArray(j.segments) && j.segments.length === 0))) {
    throw new Error('Réponse STT invalide (pas de texte)');
  }
  const duration = j.duration ?? j.usage?.duration ?? j.usage?.seconds;
  const durationSeconds = typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? duration : null;
  return { text: j.text.trim(), durationSeconds };
}

export function ffmpegAvailable(): boolean {
  try {
    return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  } catch {
    return false;
  }
}

function runFfmpeg(args: string[], timeoutMs = 900_000): Promise<number> {
  return new Promise((resolve, reject) => {
    const bounded = ['-threads', '1', ...args.slice(0, -1), '-threads', '1', '-progress', 'pipe:1', '-nostats', '-fs', String(64 * 1048576), args.at(-1)!];
    execFile('ffmpeg', bounded, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) { reject(err); return; }
      try {
        if (fs.statSync(args.at(-1)!).size >= 64 * 1048576) reject(new Error('Audio temporaire limité à 64 Mio. Réduire la durée du média.'));
        else {
          const times = [...String(stdout).matchAll(/^out_time_us=(\d+)$/gm)];
          resolve(times.length ? Number(times.at(-1)![1]) / 1_000_000 : 0);
        }
      } catch (error) { reject(error); }
    });
  });
}

function ffprobeDurationSeconds(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath],
      { timeout: 60_000 },
      (err, stdout) => {
        if (err) return reject(err);
        const d = Number.parseFloat(String(stdout).trim());
        if (!Number.isFinite(d) || d <= 0) return reject(new Error('durée audio introuvable (ffprobe)'));
        resolve(d);
      },
    );
  });
}

function lastWords(text: string, n = 30): string {
  const words = text.split(/\s+/).filter(Boolean);
  return words.slice(-n).join(' ');
}

async function transcribeOneFile(
  cfg: Config,
  stt: SttConfig,
  filePath: string,
  filename: string,
  mime: string,
  prompt: string | null,
): Promise<TranscriptionResult> {
  const withDuration = cfg.STT_COST_PER_AUDIO_MIN !== undefined;
  const req = buildTranscriptionRequest(stt, filename, mime, withDuration);
  const fd = new FormData();
  if (fs.statSync(filePath).size > 64 * 1048576) throw new Error('Un segment STT ne doit pas dépasser 64 Mio.');
  fd.append('file', await fs.openAsBlob(filePath, { type: mime || 'application/octet-stream' }), filename);
  fd.append('model', req.model);
  fd.append('response_format', req.responseFormat);
  if (req.language) fd.append('language', req.language);
  if (prompt) fd.append('prompt', prompt); // amorçage : derniers mots du segment précédent (évite les répétitions en jonction)
  // Timeout dimensionné à la taille du fichier (gros médias, ex. 1 h d'émission ~ 80 Mo) :
  // 5 min de base + ~6 s par Mo, minimum 5 min.
  const sizeMb = fs.statSync(filePath).size / 1048576;
  const timeoutMs = Math.max(300_000, 300_000 + Math.round(sizeMb) * 6_000);
  const send = () => fetch(req.url, {
    method: 'POST', headers: req.headers, body: fd, signal: AbortSignal.timeout(timeoutMs),
  });
  let res = await send();
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    if ((res.status === 400 || res.status === 422) && /response_format|verbose_json/i.test(detail)) {
      fd.set('response_format', 'json');
      res = await send();
    } else throw new Error('Erreur STT (HTTP ' + res.status + ') : ' + detail.slice(0, 300));
  }
  if (!res.ok) throw new Error('Erreur STT (HTTP ' + res.status + ')');
  const body = (await res.text()).trim();
  const type = res.headers.get('content-type') ?? '';
  if (!body || /text\/html/i.test(type) || /^<(?:!doctype|html)/i.test(body)) throw new Error('Réponse STT invalide ou vide.');
  if (/json/i.test(type) || body.startsWith('{')) {
    let json: unknown;
    try { json = JSON.parse(body); } catch { throw new Error('Réponse JSON du service STT invalide.'); }
    return parseTranscriptionVerboseJson(json);
  }
  return { text: body, durationSeconds: null };
}

/**
 * Transcrit un fichier audio. Si le fichier dépasse STT_MAX_FILE_MB (limite usuelle des API STT,
 * ~25 Mo), il est d'abord compressé en 16 kHz mono opus 32k via ffmpeg (présent dans l'image Docker) ;
 * s'il reste trop gros (audio très long), il est découpé en segments de STT_CHUNK_MINUTES transcrits
 * un par un et recousus, chaque segment recevant comme `prompt` les derniers mots du précédent.
 * `onProgress` (optionnel) reçoit les jalons start / prepare / segment i/N / done.
 */
export async function transcribeFile(
  cfg: Config, filePath: string, filename: string, mime: string, onProgress?: SttProgressCb,
): Promise<TranscriptionResult> {
  const limit = Math.max(cfg.RECORDING_MAX_MB, cfg.MAX_LINK_FETCH_MB, cfg.MAX_UPLOAD_MB) * 1048576;
  if (fs.statSync(filePath).size > limit) throw new Error('Média au-delà du plafond configuré.');
  const task = async () => {
    const needsTemporaryFile = fs.statSync(filePath).size > Math.min(cfg.STT_MAX_FILE_MB ?? 24, 64) * 1048576;
    const release = needsTemporaryFile ? cfg.fileResources?.writer(64 * 1048576) : undefined;
    try { return await transcribeFileBounded(cfg, filePath, filename, mime, onProgress); }
    finally { release?.(); }
  };
  return cfg.mediaTasks ? cfg.mediaTasks.run(task) : task();
}

async function transcribeFileBounded(
  cfg: Config,
  filePath: string,
  filename: string,
  mime: string,
  onProgress?: SttProgressCb,
): Promise<TranscriptionResult> {
  const stt = toSttConfig(cfg);
  const sizeBytes = fs.statSync(filePath).size;
  const maxBytes = Math.min(cfg.STT_MAX_FILE_MB ?? 24, 64) * 1048576;
  if (sizeBytes <= maxBytes) {
    onProgress?.({ phase: 'start', sizeMb: sizeBytes / 1048576 });
    const r = await transcribeOneFile(cfg, stt, filePath, filename, mime, null);
    onProgress?.({ phase: 'done', durationSeconds: r.durationSeconds });
    return r;
  }
  if (!ffmpegAvailable()) {
    throw new Error(
      `Fichier trop gros pour le STT (${(sizeBytes / 1048576).toFixed(1)} Mo > ${cfg.STT_MAX_FILE_MB ?? 24} Mo) et ffmpeg indisponible pour le découper`,
    );
  }
  // Un seul segment temporaire à la fois ; aucun réencodage intégral préalable.
  // Les WebM MediaRecorder peuvent ne pas annoncer de durée : la progression
  // ffmpeg permet alors de détecter le dernier segment sans tronquer l'audio.
  let duration: number | null = null;
  try { duration = await ffprobeDurationSeconds(filePath); } catch { /* WebM sans durée */ }
  const chunkSec = Math.max(30, Math.min((cfg.STT_CHUNK_MINUTES ?? 10) * 60, Math.floor(maxBytes / 5000)));
  const totalSegments = duration ? Math.ceil(duration / chunkSec) : undefined;
  const parts: string[] = [];
  let totalDuration = 0;
  let prompt: string | null = null;
  onProgress?.({ phase: 'prepare', sizeMb: sizeBytes / 1048576 });
  for (let i = 0; totalSegments === undefined || i < totalSegments; i++) {
    const tempRoot = cfg.fileResources?.root ?? os.tmpdir();
    const seg = path.join(tempRoot, `stt-seg-${Date.now()}-${Math.random().toString(36).slice(2)}.webm`);
    try {
      const encodedSeconds = await runFfmpeg(['-v', 'error', '-y', '-ss', String(i * chunkSec), '-i', filePath,
        '-t', String(chunkSec), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '32k', '-vbr', 'off', seg]);
      if (encodedSeconds <= 0) {
        if (!parts.length) throw new Error('Aucun audio exploitable dans le média.');
        break;
      }
      if (fs.statSync(seg).size > maxBytes) throw new Error('Segment STT trop volumineux ; réduire STT_CHUNK_MINUTES.');
      const result = await transcribeOneFile(cfg, stt, seg, `segment-${i + 1}.webm`, 'audio/webm', prompt);
      parts.push(result.text.trim());
      totalDuration += result.durationSeconds ?? encodedSeconds;
      prompt = result.text.trim() ? lastWords(result.text, 30) : null;
      onProgress?.({ phase: 'segment', segment: i + 1, totalSegments });
      if (totalSegments === undefined && encodedSeconds < chunkSec - 1) break;
    } finally { fs.rmSync(seg, { force: true }); }
  }
  const text = parts.filter(Boolean).join('\n\n').trim();
  if (!text) throw new Error('Réponse STT invalide (pas de texte)');
  const result = { text, durationSeconds: totalDuration || duration };
  onProgress?.({ phase: 'done', durationSeconds: result.durationSeconds });
  return result;
}
