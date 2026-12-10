import { z } from 'zod';
import { validTimeZone } from '../agenda-time.js';

export const calendarZone = z.string().trim().min(1).max(100).refine(validTimeZone, 'Fuseau horaire invalide');
export const calendarUrl = z.string().max(2000).url().refine((value) => {
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
});

export function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value && value >= '1900-01-01' && value <= '9998-12-31';
}

export const notificationEvent = z.object({
  title: z.string().trim().min(1).max(160),
  start: z.union([z.string().refine(validDate), z.string().datetime({ offset: true }).refine((value) => validDate(value.slice(0, 10)))]),
  timeZone: calendarZone.optional(),
  kind: z.enum(['event', 'deadline']).default('deadline'),
  durationMinutes: z.number().int().min(1).max(1440).optional(),
  url: calendarUrl.optional(),
  externalId: z.string().trim().min(1).max(120).optional(),
}).strict();
export type NotificationEvent = z.infer<typeof notificationEvent>;

export interface NotificationMetadata {
  source: string;
  title: string;
  url?: string;
  events: NotificationEvent[];
  timeZone?: string;
}

export const calendarInput = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).default(''),
  kind: z.enum(['event', 'deadline']),
  localStart: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).refine((value) => validDate(value.slice(0, 10))),
  allDay: z.boolean(),
  timeZone: calendarZone,
  durationMinutes: z.number().int().min(1).max(1440).default(30),
}).strict();
export type CalendarInput = z.infer<typeof calendarInput>;
