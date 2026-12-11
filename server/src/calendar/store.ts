import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../llm/derive.js';
import { meetingInstant } from '../agenda-time.js';
import type { CalendarInput, NotificationMetadata } from './schema.js';

export interface CalendarRow {
  id: string;
  title: string;
  description: string;
  kind: 'event' | 'deadline';
  local_start: string;
  all_day: number;
  time_zone: string;
  duration_minutes: number;
  starts_at: number;
  ends_at: number;
  source_key: string;
  source_message_id: number | null;
  source_url: string | null;
  created_by: number;
  created_at: number;
}

export function calendarTitleKey(title: string): string {
  return title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\b(le|la|les|de|du|des|au|aux|a|un|une)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

export function calendarTimes(input: CalendarInput, original?: { localStart: string; timeZone: string; allDay: boolean; startsAt: number }) {
  if (input.allDay && !input.localStart.endsWith('T00:00')) throw new HttpError(400, 'Une journée entière doit commencer à minuit.');
  const same = original && original.localStart === input.localStart && original.timeZone === input.timeZone && original.allDay === input.allDay;
  const startsAt = same ? original.startsAt : meetingInstant(input.localStart, input.timeZone);
  if (startsAt === undefined) throw new HttpError(400, 'Date ou heure locale invalide (vérifier le changement d’heure).');
  let endsAt = input.kind === 'deadline' ? startsAt : startsAt + input.durationMinutes * 60_000;
  if (input.allDay) {
    const next = new Date(Date.parse(input.localStart.slice(0, 10)) + 86_400_000).toISOString().slice(0, 10);
    const midnight = meetingInstant(next + 'T00:00', input.timeZone);
    if (midnight === undefined) throw new HttpError(400, 'Cette journée n’a pas de fin valide dans le fuseau choisi.');
    endsAt = midnight;
  }
  return { startsAt, endsAt };
}

export class CalendarStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec([
      'CREATE TABLE IF NOT EXISTS notification_calendar_metadata (',
      'message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, metadata TEXT NOT NULL);',
      'CREATE TABLE IF NOT EXISTS calendar_items (',
      'id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, kind TEXT NOT NULL,',
      'local_start TEXT NOT NULL, all_day INTEGER NOT NULL, time_zone TEXT NOT NULL, duration_minutes INTEGER NOT NULL,',
      'starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, source_key TEXT NOT NULL UNIQUE,',
      'source_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL, source_url TEXT,',
      'created_by INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL);',
      'CREATE INDEX IF NOT EXISTS calendar_items_time ON calendar_items(starts_at, ends_at);',
      'CREATE TABLE IF NOT EXISTS calendar_history_links (',
      'fingerprint TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES calendar_items(id) ON DELETE CASCADE);',
    ].join('\n'));
  }

  saveMetadata(messageId: number, metadata: NotificationMetadata): void {
    this.db.prepare('INSERT INTO notification_calendar_metadata VALUES (?,?)').run(messageId, JSON.stringify(metadata));
  }

  metadata(messageId: number): NotificationMetadata | undefined {
    const row = this.db.prepare('SELECT metadata FROM notification_calendar_metadata WHERE message_id=?').get(messageId) as { metadata: string } | undefined;
    return row ? JSON.parse(row.metadata) as NotificationMetadata : undefined;
  }

  get(id: string): CalendarRow | undefined {
    return this.db.prepare('SELECT * FROM calendar_items WHERE id=?').get(id) as CalendarRow | undefined;
  }

  fromSource(key: string): CalendarRow | undefined {
    return this.db.prepare('SELECT * FROM calendar_items WHERE source_key=?').get(key) as CalendarRow | undefined;
  }

  equivalent(draft: { id: string; startsAt: number; allDay: boolean; title: string }): CalendarRow | undefined {
    const source = this.fromSource(draft.id);
    if (source) return source;
    const key = calendarTitleKey(draft.title);
    if (key.length < 6) return undefined;
    const rows = this.db.prepare('SELECT * FROM calendar_items WHERE starts_at=? AND all_day=?')
      .all(draft.startsAt, Number(draft.allDay)) as unknown as CalendarRow[];
    return rows.find((row) => calendarTitleKey(row.title) === key);
  }

  historyMatch(fingerprint: string): CalendarRow | undefined {
    return this.db.prepare('SELECT c.* FROM calendar_history_links h JOIN calendar_items c ON c.id=h.item_id WHERE h.fingerprint=?')
      .get(fingerprint) as CalendarRow | undefined;
  }

  linkHistory(fingerprint: string, itemId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO calendar_history_links VALUES (?,?)').run(fingerprint, itemId);
  }

  list(from: number, until: number): CalendarRow[] {
    return this.db.prepare('SELECT * FROM calendar_items WHERE starts_at < ? AND ' +
      '(ends_at > ? OR (ends_at=starts_at AND starts_at>=?)) ORDER BY starts_at,id LIMIT 1000').all(until, from, from) as unknown as CalendarRow[];
  }

  create(userId: number, messageId: number, key: string, sourceUrl: string | undefined, input: CalendarInput, times: ReturnType<typeof calendarTimes>): CalendarRow {
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM calendar_items').get() as { count: number };
    if (count >= 1000) throw new HttpError(409, 'L’agenda est limité à 1 000 échéances et événements. Retirer les anciens éléments pour en ajouter.');
    const id = randomUUID();
    this.db.prepare('INSERT INTO calendar_items VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, input.title, input.description, input.kind,
      input.localStart, Number(input.allDay), input.timeZone, input.durationMinutes, times.startsAt, times.endsAt, key,
      messageId, sourceUrl ?? null, userId, Date.now());
    return this.get(id)!;
  }

  edit(id: string, input: CalendarInput, times: ReturnType<typeof calendarTimes>): CalendarRow {
    this.db.prepare('UPDATE calendar_items SET title=?,description=?,kind=?,local_start=?,all_day=?,time_zone=?,' +
      'duration_minutes=?,starts_at=?,ends_at=? WHERE id=?').run(input.title, input.description, input.kind, input.localStart,
    Number(input.allDay), input.timeZone, input.durationMinutes, times.startsAt, times.endsAt, id);
    return this.get(id)!;
  }

  delete(id: string): void { this.db.prepare('DELETE FROM calendar_items WHERE id=?').run(id); }
}
