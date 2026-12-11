import type { Router, Request, Response } from 'express';
import { z } from 'zod';
import type { DB } from '../db.js';
import type { Config } from '../config.js';
import { DocumentError } from '../documents/limits.js';
import { HttpError } from '../llm/derive.js';
import { notificationDrafts } from './dates.js';
import { calendarInput } from './schema.js';
import { calendarTimes, type CalendarRow } from './store.js';

function fail(res: Response, cause: unknown): void {
  const known = cause instanceof HttpError || cause instanceof DocumentError;
  res.status(known ? cause.statusCode : 500).json({ error: known ? cause.message : 'Impossible de traiter cet événement.' });
}

export function mountNotificationCalendar(router: Router, db: DB, config: Config, changed: () => void): void {
  const canEdit = (req: Request, row: CalendarRow) => row.created_by === req.user!.id || ['admin', 'superadmin'].includes(req.user!.role ?? '');
  const publicItem = (req: Request, row: CalendarRow) => ({
    id: row.id, title: row.title, description: row.description, kind: row.kind, localStart: row.local_start, allDay: !!row.all_day,
    timeZone: row.time_zone, durationMinutes: row.duration_minutes, startsAt: row.starts_at, endsAt: row.ends_at,
    sourceMessageId: row.source_message_id, sourceUrl: row.source_url, createdBy: row.created_by, canEdit: canEdit(req, row),
  });
  const draftsFor = (id: string) => {
    if (!/^[1-9]\d{0,14}$/.test(id)) throw new HttpError(404, 'Notification introuvable.');
    const message = db.getMessageById(Number(id));
    if (!message || !db.getUserById(message.user_id)?.is_bot) throw new HttpError(404, 'Notification introuvable.');
    const metadata = db.calendar.metadata(message.id);
    if (!metadata && !message.content.startsWith('🔔 ')) throw new HttpError(404, 'Ce message n’est pas une notification externe.');
    return { message, drafts: notificationDrafts(message, metadata, config.AGENDA_TIME_ZONE) };
  };
  router.get('/api/messages/:id/calendar-drafts', (req, res) => {
    try {
      const { drafts } = draftsFor(String(req.params.id));
      res.json({ drafts: drafts.map((draft) => {
        const existing = db.calendar.fromSource(draft.id);
        const warnings = [...draft.warnings];
        if (existing && (existing.starts_at !== draft.startsAt || !!existing.all_day !== draft.allDay)) {
          warnings.push('L’élément déjà ajouté a une autre date : il reste inchangé. Sa fiche permet de le modifier.');
        }
        return { ...draft, warnings, existing: existing ? publicItem(req, existing) : null };
      }) });
    } catch (cause) { fail(res, cause); }
  });
  const range = z.object({ from: z.coerce.number().int().min(Date.UTC(1900, 0, 1)), until: z.coerce.number().int().max(Date.UTC(9999, 0, 1)) })
    .refine(({ from, until }) => until > from && until - from <= 370 * 86_400_000);
  router.get('/api/calendar/items', (req, res) => {
    const input = range.safeParse(req.query);
    if (!input.success) { res.status(400).json({ error: 'Choisir une période de 370 jours maximum.' }); return; }
    res.json({ items: db.calendar.list(input.data.from, input.data.until).map((row) => publicItem(req, row)) });
  });
  router.post('/api/messages/:id/calendar-items', (req, res) => {
    try {
      const parsed = calendarInput.extend({ draftId: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(req.body);
      if (!parsed.success) throw new HttpError(400, 'Renseigner un titre, une date, un fuseau et une durée valides.');
      const { message, drafts } = draftsFor(String(req.params.id));
      const draft = drafts.find(({ id }) => id === parsed.data.draftId);
      if (!draft) throw new HttpError(409, 'Cette proposition n’est plus disponible. Rouvrir la notification.');
      const { draftId, ...input } = parsed.data;
      const previous = db.calendar.fromSource(draftId);
      if (previous) { res.json({ item: publicItem(req, previous), created: false }); return; }
      const times = calendarTimes(input, draft);
      const release = config.fileResources!.reserve(65536);
      try {
        const item = db.transaction(() => db.calendar.create(req.user!.id, message.id, draftId, draft.sourceUrl, input, times));
        changed();
        res.status(201).json({ item: publicItem(req, item), created: true });
      } finally { release(); }
    } catch (cause) { fail(res, cause); }
  });
  const managed = (req: Request) => {
    const row = db.calendar.get(String(req.params.id));
    if (!row) throw new HttpError(404, 'Événement introuvable.');
    if (!canEdit(req, row)) throw new HttpError(403, 'Seul le créateur ou un administrateur peut modifier cet élément.');
    return row;
  };
  router.patch('/api/calendar/items/:id', (req, res) => {
    try {
      const row = managed(req), input = calendarInput.safeParse(req.body);
      if (!input.success) throw new HttpError(400, 'Renseigner un titre, une date, un fuseau et une durée valides.');
      const times = calendarTimes(input.data, { localStart: row.local_start, timeZone: row.time_zone, allDay: !!row.all_day, startsAt: row.starts_at });
      const release = config.fileResources!.reserve(65536);
      try { const item = db.calendar.edit(row.id, input.data, times); changed(); res.json({ item: publicItem(req, item) }); }
      finally { release(); }
    } catch (cause) { fail(res, cause); }
  });
  router.delete('/api/calendar/items/:id', (req, res) => {
    try { db.calendar.delete(managed(req).id); changed(); res.status(204).end(); } catch (cause) { fail(res, cause); }
  });
}
