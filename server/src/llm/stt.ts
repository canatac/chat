import { DocumentError } from '../documents/limits.js';
import { audioChunks, bytesPerSecond, encodeChunk, estimatePacketSeconds, inspectAudio } from './audio-chunks.js';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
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
  phase: 'start' | 'prepare' | 'processing' | 'segment' | 'done';
  sizeMb?: number;
  segment?: number;
  totalSegments?: number;
  totalSeconds?: number | null;
  durationSeconds?: number | null;
}

export type SttProgressCb = (p: SttProgress) => void;

export function parseTranscriptionVerboseJson(json: unknown): TranscriptionResult {
  const j = json as { text?: string; finish_reason?: string; status?: string; segments?: unknown[]; duration?: number; usage?: { duration?: number; seconds?: number; input_tokens?: number } };
  if (!j || typeof j.text !== 'string' || (!j.text.trim() && !(Array.isArray(j.segments) && j.segments.length === 0))) {
    throw new Error('Réponse STT invalide (pas de texte)');
  }
  if (j.finish_reason === 'length' || j.status === 'incomplete') {
    throw new DocumentError(502, 'Le service de transcription signale une réponse tronquée. Réduisez STT_CHUNK_MINUTES puis réessayez.');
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

function checkCoverage(result: TranscriptionResult, seconds: number | null, part: number) {
  // La durée peut être arrondie ou absente. Ne pas accepter une coupure explicitement mesurable.
  if (seconds !== null && result.durationSeconds !== null && result.durationSeconds + 2 < seconds) {
    throw new DocumentError(502, 'Transcription incomplète à la partie ' + part + '. Le service indique '
      + Math.round(result.durationSeconds) + ' s sur ' + Math.round(seconds) + ' s. Aucun texte partiel publié.');
  }
}

export async function transcribeFile(
  cfg: Config, filePath: string, filename: string, mime: string, onProgress?: SttProgressCb,
  mode: 'file' | 'segment' = 'file',
): Promise<TranscriptionResult> {
  const limit = Math.max(cfg.RECORDING_MAX_MB, cfg.MAX_LINK_FETCH_MB, cfg.MAX_UPLOAD_MB) * 1048576;
  if (fs.statSync(filePath).size > limit) throw new Error('Média au-delà du plafond configuré.');
  const task = () => transcribeFileBounded(cfg, filePath, filename, mime, onProgress, mode);
  return cfg.mediaTasks ? cfg.mediaTasks.run(task) : task();
}

async function transcribeFileBounded(
  cfg: Config,
  filePath: string,
  filename: string,
  mime: string,
  onProgress: SttProgressCb | undefined,
  mode: 'file' | 'segment',
): Promise<TranscriptionResult> {
  const stt = toSttConfig(cfg);
  const sizeBytes = fs.statSync(filePath).size;
  const maxBytes = Math.min(cfg.STT_MAX_FILE_MB ?? 24, 64) * 1048576;
  const chunkSec = Math.min(600, (cfg.STT_CHUNK_MINUTES ?? 10) * 60, Math.floor(maxBytes / 5000));
  const prepare = () => onProgress?.({ phase: 'prepare', sizeMb: sizeBytes / 1048576 });
  if (sizeBytes > maxBytes) prepare();
  const duration = await inspectAudio(filePath).catch((err) => {
    if (err instanceof DocumentError) throw err;
    // Petit format accepté directement par le fournisseur mais inconnu du ffprobe local.
    return undefined;
  });
  // Un WebM sans durée doit aussi être lu jusqu’à EOF. Les prises déjà fractionnées
  // et les messages vocaux courts conservent leur envoi direct, sans réencodage.
  if (sizeBytes <= maxBytes && (duration === undefined || (duration !== null && duration <= chunkSec + 1))) {
    onProgress?.({ phase: 'start', sizeMb: sizeBytes / 1048576, totalSegments: 1, totalSeconds: duration });
    const r = await transcribeOneFile(cfg, stt, filePath, filename, mime, null);
    checkCoverage(r, duration ?? null, 1);
    r.durationSeconds ??= duration ?? null;
    onProgress?.({ phase: 'done', durationSeconds: r.durationSeconds });
    return r;
  }
  if (!ffmpegAvailable()) throw new Error('Fichier trop gros ou sans durée et ffmpeg indisponible pour le découper.');
  if (sizeBytes <= maxBytes) prepare();
  const totalSeconds = duration === null && onProgress && (/webm/i.test(mime) || /\.webm$/i.test(filename))
    ? await estimatePacketSeconds(filePath).catch(() => null) : duration;
  const estimate = totalSeconds ? Math.max(1, Math.ceil((totalSeconds - 1) / chunkSec)) : undefined;
  onProgress?.({ phase: 'processing', totalSegments: estimate, totalSeconds });
  const parts: string[] = [];
  let seconds = 0;
  let prompt: string | null = null;
  let hasSpeech = false;
  const release = cfg.fileResources?.writer(Math.min(maxBytes, (chunkSec + 1) * 5000));
  const seg = path.join(cfg.fileResources?.root ?? os.tmpdir(), 'stt-seg-' + randomUUID() + '.webm');
  try {
    for await (const pcm of audioChunks(filePath, chunkSec)) {
      const n = parts.length + 1;
      await encodeChunk(pcm, seg, maxBytes);
      const result = await transcribeOneFile(cfg, stt, seg, 'segment-' + n + '.webm', 'audio/webm', prompt);
      const length = pcm.length / bytesPerSecond;
      checkCoverage(result, length, n);
      seconds += length;
      hasSpeech ||= Boolean(result.text);
      parts.push(result.text || '[Partie ' + n + ' sans parole reconnue]');
      prompt = result.text ? lastWords(result.text) : null;
      onProgress?.({ phase: 'segment', segment: n, totalSegments: estimate && n <= estimate ? estimate : undefined, durationSeconds: seconds });
    }
  } finally {
    fs.rmSync(seg, { force: true });
    release?.();
  }
  // Un segment court peut ne contenir que du silence. Seule une réponse
  // structurée explicitement vide est admise. La prise entière reste contrôlée.
  if (!hasSpeech && mode === 'segment') return { text: '', durationSeconds: seconds };
  if (!hasSpeech) throw new DocumentError(422, 'Aucune parole reconnue. Vérifiez le son du média.');
  onProgress?.({ phase: 'done', segment: parts.length, totalSegments: parts.length, durationSeconds: seconds });
  return { text: parts.join('\n\n'), durationSeconds: seconds };
}
