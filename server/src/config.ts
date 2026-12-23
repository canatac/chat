import fs from 'node:fs';
import { z } from 'zod';
import type { ChatMessage } from './llm/providers.js';
import type { FileResources } from './documents/resources.js';
import type { DocumentQueue } from './documents/queue.js';
import type { MediaTasks } from './recordings/media-tasks.js';
import type { MiniAppGeneration, MiniAppStore } from './miniapps/store.js';
import type { ZipSiteImporter } from './miniapps/zip-import.js';
import type { ZipSitePreview } from './miniapps/zip-preview.js';

const envSchema = z.object({
  HOST: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATA_DIR: z.string().default('./data'),
  JWT_SECRET: z.string().min(8).default('dev-secret-change-me'),
  ADMIN_NAMES: z.string().default(''),
  SUPERADMIN_NAMES: z.string().default(''),
  SUPERADMIN_PASSWORD: z.preprocess((value) => value === '' ? undefined : value, z.string().min(10).max(72).optional()),
  LLM_PROVIDER: z.string().default('openai-compatible'),
  LLM_BASE_URL: z.string().optional(),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().optional(),
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.4),
  LLM_MAX_TOKENS: z.coerce.number().int().min(16).max(16384).default(1024),
  LLM_CONTEXT_MESSAGES: z.coerce.number().int().min(1).max(500).default(50),
  LLM_INPUT_PRICE_PER_1M: z.coerce.number().min(0).optional(),
  LLM_OUTPUT_PRICE_PER_1M: z.coerce.number().min(0).optional(),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(500).transform((n) => Math.min(n, 10)).default(10),
  MAX_AUDIO_UPLOAD_MB: z.coerce.number().int().min(1).max(1024).default(128),
  FILE_STORAGE_MAX_MB: z.coerce.number().int().min(100).max(102400).default(2048),
  FILE_STORAGE_MIN_FREE_MB: z.coerce.number().int().min(0).max(10240).default(512),
  MINIAPP_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  MINIAPP_TIME_ZONE: z.string().refine((value) => { try { new Intl.DateTimeFormat('fr', { timeZone: value }); return true; } catch { return false; } }, 'Fuseau invalide').default('Europe/Paris'),
  AGENDA_TIME_ZONE: z.string().refine((value) => { try { new Intl.DateTimeFormat('fr', { timeZone: value }); return true; } catch { return false; } }, 'Fuseau invalide').default('Europe/Paris'),
  PLANE_URL: z.string().trim().default(''),
  PLANE_API_KEY: z.string().trim().default(''),
  PLANE_ROOM_ID: z.string().trim().default(''),
  PLANE_WORKSPACE: z.string().trim().default(''),
  PLANE_PROJECT_ID: z.string().trim().default(''),
  PLANE_BACKLOG_STATE_ID: z.string().trim().default(''),
  PLANE_TODO_STATE_ID: z.string().trim().default(''),
  PLANE_PUBLISHERS: z.string().trim().default(''),
  PLANE_READ_ONLY: z.string().trim().default('1'),
  TIKA_URL: z.string().url().default('http://127.0.0.1:9998'),
  RAG_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
  RAG_CHUNK_SIZE: z.coerce.number().int().min(200).max(4000).default(1200),
  STT_PROVIDER: z.string().default('openai'),
  STT_BASE_URL: z.string().optional(),
  STT_API_KEY: z.string().optional(),
  STT_MODEL: z.string().default('whisper-1'),
  STT_LANGUAGE: z.string().optional(),
  RECORDING_MAX_MB: z.coerce.number().int().min(1).max(5000).default(1024),
  CALL_RECORDING_MODE: z.enum(['server', 'browser']).default('server'),
  CALL_RECORDING_MICS: z.coerce.number().int().min(1).max(16).default(8),
  CALL_SEGMENT_SECONDS: z.coerce.number().int().min(5).max(60).default(8),
  CALL_NOTES_SECONDS: z.coerce.number().int().min(30).max(180).default(40),
  STT_COST_PER_AUDIO_MIN: z.preprocess(v => typeof v === 'string' && !v.trim() ? undefined : v,
    z.coerce.number().finite().min(0).optional()),
  STT_MAX_FILE_MB: z.coerce.number().min(1).max(5000).default(24),
  STT_CHUNK_MINUTES: z.coerce.number().int().min(1).max(180).default(10),
  TURN_URLS: z.string().default(''),
  TURN_USERNAME: z.string().default(''),
  TURN_CREDENTIAL: z.string().default(''),
  LINK_FETCH_ALLOWED_DOMAINS: z.string().default(''),
  MAX_LINK_FETCH_MB: z.coerce.number().int().min(1).max(5000).transform((n) => Math.min(n, 50)).default(50),
  LINK_FETCH_ALLOW_PRIVATE: z.string().default('0'),
});

export type Config = z.infer<typeof envSchema> & {
  reviewAI?: (messages: ChatMessage[], userId?: number) => Promise<ChatMessage[]>;
  planeReports?: boolean;
  fileResources?: FileResources;
  documents?: DocumentQueue;
  mediaTasks?: MediaTasks;
  miniApps?: { store: MiniAppStore; generation: MiniAppGeneration; zipImporter?: ZipSiteImporter; zipPreview?: ZipSitePreview };
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return envSchema.parse(env);
}

const ENV_LINE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

/**
 * Parse un fichier .env (format dotenv minimal) : lignes `CLE=valeur`, commentaires `#`,
 * préfixe `export ` accepté, valeurs entre quotes simples/doubles protégées (le `#` y est conservé),
 * commentaire en ligne ` # ...` retiré pour les valeurs non quotées, CRLF géré.
 */
export function parseEnvFileContent(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trimStart();
    const m = line.match(ENV_LINE);
    if (!m) continue;
    let value = m[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trimEnd();
    }
    out[m[1]] = value;
  }
  return out;
}

/**
 * Cherche un fichier .env : chemin explicite, ou `ENV_FILE`, ou `/app/.env` (conteneur Docker),
 * ou `.env` (lancement local). Retourne null si aucun fichier lisible.
 */
export function loadEnvFile(filePath?: string): { path: string; vars: Record<string, string> } | null {
  const candidates = (filePath ? [filePath] : [process.env.ENV_FILE, '/app/.env', '.env'].filter(Boolean)) as string[];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return { path: candidate, vars: parseEnvFileContent(fs.readFileSync(candidate, 'utf8')) };
      }
    } catch {
      // candidat illisible : on essaie le suivant
    }
  }
  return null;
}

/**
 * Charge la config en lisant un fichier .env au démarrage. Les variables du fichier **priment**
 * sur l'environnement du processus : dans Docker, `env_file` n'est relu que lors d'une
 * recréation du conteneur, donc un simple `docker compose restart chat` après édition du .env
 * suffit à appliquer la nouvelle config (le .env est monté en lecture seule dans le conteneur).
 */
export function loadConfigWithEnvFile(
  filePath?: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): { config: Config; envFile: { path: string; vars: Record<string, string> } | null } {
  const envFile = loadEnvFile(filePath);
  const env = { ...baseEnv, ...(envFile?.vars ?? {}) };
  return { config: loadConfig(env), envFile };
}

export function isAdminUser(cfg: Config, name: string): boolean {
  const admins = cfg.ADMIN_NAMES.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return admins.includes(name.toLowerCase());
}
