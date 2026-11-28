import { z } from 'zod';
import { meetingInstant, validTimeZone } from '../agenda-time.js';

export const MINIAPP_LIMITS = { global: 32, room: 8, specBytes: 64 * 1024, responseBytes: 8 * 1024, responses: 200,
  totalBytes: 32 * 1024 * 1024, generationsPerHour: 6, maxTtlHours: 720 } as const;

export class MiniAppError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

const text = (max: number) => z.string().trim().max(max);
const base = { title: text(120).min(1), description: text(1200).default(''), accent: z.string().regex(/^#[0-9a-f]{6}$/i).default('#0f766e') };
const link = z.object({ label: text(100).min(1), href: text(2000).refine((url) => {
  try { const parsed = new URL(url); return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password; } catch { return false; }
}, 'Lien HTTP(S) requis') }).strict();
const question = z.object({ label: text(200).min(1), type: z.enum(['text', 'long-text', 'single-choice', 'multiple-choice', 'date', 'number']),
  required: z.boolean().default(false), options: z.array(text(120).min(1)).max(12).default([]) }).strict().refine((q) =>
  !q.type.endsWith('choice') || (q.options.length >= 2 && new Set(q.options).size === q.options.length), 'Choix distincts requis');

export const definitionInput = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('site'), sections: z.array(z.object({ heading: text(160).min(1), body: text(6000).default(''),
    bullets: z.array(text(500)).max(16).default([]), link: link.optional() }).strict()).min(1).max(12) }).strict(),
  z.object({ ...base, kind: z.literal('form'), questions: z.array(question).min(1).max(12) }).strict(),
  z.object({ ...base, kind: z.literal('availability'), timeZone: text(100).refine(validTimeZone, 'Fuseau invalide'),
    slots: z.array(z.object({ localStart: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/), durationMinutes: z.number().int().min(5).max(480) }).strict()).min(2).max(24) }).strict(),
]);

export type Question = z.infer<typeof question> & { id: string };
export interface Slot { id: string; startsAt: number; durationMinutes: number }
export interface Definition {
  kind: 'site' | 'form' | 'availability' | 'zip-site'; title: string; description: string; accent: string;
  sections?: { heading: string; body: string; bullets: string[]; link?: { label: string; href: string } }[];
  questions?: Question[]; slots?: Slot[]; timeZone?: string;
  archive?: { entryPoint: string; files: number; bytes: number };
}
export type AnswerValue = string | string[] | number | null;
export type Answers = Record<string, AnswerValue>;

export function normalizeDefinition(value: unknown): Definition {
  const parsed = definitionInput.safeParse(value);
  if (!parsed.success) throw new MiniAppError(400, 'Définition invalide. Vérifier les champs, les choix et les dates de la mini-app.');
  const spec = parsed.data;
  if (spec.kind === 'site') return spec;
  if (spec.kind === 'form') return { ...spec, questions: spec.questions.map((q, i) => ({ ...q, id: 'q' + (i + 1) })) };
  let slots: Slot[];
  try {
    slots = spec.slots.map((slot, i) => {
      const startsAt = meetingInstant(slot.localStart, spec.timeZone);
      if (startsAt === undefined) throw new Error('Invalid local date');
      return { id: 's' + (i + 1), startsAt, durationMinutes: slot.durationMinutes };
    });
  } catch { throw new MiniAppError(400, 'Un créneau contient une date inexistante ou ambiguë dans ce fuseau. Préciser une autre heure.'); }
  if (new Set(slots.map((s) => s.startsAt)).size !== slots.length) throw new MiniAppError(400, 'Les créneaux doivent être distincts.');
  return { ...spec, slots };
}

export function validateAnswers(spec: Definition, value: unknown): Answers {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MiniAppError(400, 'Réponses invalides.');
  if (Buffer.byteLength(JSON.stringify(value)) > MINIAPP_LIMITS.responseBytes) throw new MiniAppError(413, 'Réponses limitées à 8 Kio.');
  const fields = spec.kind === 'availability' ? spec.slots!.map((slot) => slot.id) : spec.questions?.map((q) => q.id) ?? [];
  if (spec.kind === 'site' || spec.kind === 'zip-site' || Object.keys(value).some((key) => !fields.includes(key))) throw new MiniAppError(400, 'Un champ ne correspond pas à cette mini-app.');
  const input = value as Record<string, unknown>;
  const answers: Answers = {};
  if (spec.kind === 'availability') {
    for (const id of fields) {
      if (!['yes', 'maybe', 'no'].includes(String(input[id]))) throw new MiniAppError(400, 'Indiquer une disponibilité pour chaque créneau.');
      answers[id] = String(input[id]);
    }
  } else for (const q of spec.questions!) {
    const v = input[q.id];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) {
      if (q.required) throw new MiniAppError(400, `Réponse requise : ${q.label}`);
      answers[q.id] = null; continue;
    }
    if (q.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e15) throw new MiniAppError(400, `Nombre invalide : ${q.label}`);
    } else if (q.type === 'multiple-choice') {
      if (!Array.isArray(v) || new Set(v).size !== v.length || v.some((a) => typeof a !== 'string' || !q.options.includes(a))) throw new MiniAppError(400, `Choix invalides : ${q.label}`);
    } else {
      if (typeof v !== 'string' || v.length > (q.type === 'long-text' ? 2000 : 500)) throw new MiniAppError(400, `Texte invalide ou trop long : ${q.label}`);
      if (q.type === 'single-choice' && !q.options.includes(v)) throw new MiniAppError(400, `Choix invalide : ${q.label}`);
      if (q.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v + 'T00:00:00Z')) || new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) !== v)) throw new MiniAppError(400, `Date invalide : ${q.label}`);
    }
    answers[q.id] = v as AnswerValue;
  }
  return answers;
}
