import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { DB, MessageRow } from '../db.js';
import type { Config } from '../config.js';
import { HttpError } from '../llm/derive.js';
import { looksDated, notificationDrafts, type CalendarDraft } from './dates.js';
import type { CalendarInput } from './schema.js';
import { calendarTitleKey } from './store.js';

export const HISTORY_LIMITS = { messagesPerPage: 50, draftsPerPage: 100, importBatch: 20 };
// One cooperative scan for all rooms sharing a server config.
const scanning = new WeakSet<Config>();

export interface HistoryDraft extends CalendarDraft {
  messageId: number;
  senderName: string;
  messageCreatedAt: number;
  groupKey: string;
}

export function draftFields(draft: CalendarInput): CalendarInput {
  const { title, description, kind, localStart, allDay, timeZone, durationMinutes } = draft;
  return { title, description, kind, localStart, allDay, timeZone, durationMinutes };
}

export function messageHistoryDrafts(db: DB, message: MessageRow, zone: string): HistoryDraft[] {
  const metadata = db.calendar.metadata(message.id);
  if (!metadata?.events.length && !looksDated(message.content)) return [];
  const sender = db.getUserById(message.user_id);
  const notification = !!metadata || !!sender?.is_bot && message.content.startsWith('🔔 ');
  const senderName = sender?.display_name ?? sender?.name ?? 'Membre';
  const text = message.content.slice(0, 6500);
  const context = metadata ?? (notification ? undefined : {
    source: senderName, title: text.split('\n')[0].slice(0, 160), events: [], timeZone: zone,
  });
  return notificationDrafts(message, context, zone).map((draft) => {
    const warnings = draft.warnings.map((value) => notification ? value : value.replace(/notification/g, 'message'));
    if (/annul[ée]|report[ée]|repouss[ée]|n['’]aura\s+pas|plus\s+lieu|peut[- ]être|pourrait|hypoth[eè]se|par\s+exemple/i.test(text)) {
      warnings.push('Ce message évoque une annulation, un report ou une hypothèse : vérifier le contexte avant import.');
    }
    if (sender?.is_bot && !notification) warnings.push('Date issue d’une réponse de l’assistante : vérifier qu’il s’agit d’un engagement réel.');
    const titleKey = calendarTitleKey(draft.title);
    const identity = draft.stableSource || titleKey.length < 6
      ? draft.id : [titleKey, draft.startsAt, draft.allDay];
    return { ...draft, warnings, messageId: message.id, senderName, messageCreatedAt: message.created_at,
      groupKey: createHash('sha256').update(JSON.stringify(identity)).digest('hex') };
  });
}

export function matchingMeeting(db: DB, draft: CalendarDraft): number | undefined {
  if (draft.allDay) return undefined;
  const title = calendarTitleKey(draft.title);
  if (title.length < 6) return undefined;
  return db.agenda.list({ from: draft.startsAt, until: draft.startsAt + 1 }).find((meeting) =>
    meeting.starts_at === draft.startsAt && calendarTitleKey(meeting.title) === title)?.id;
}

export async function scanCalendarHistory(db: DB, config: Config,
  options: { before?: number; through?: number; draftLimit?: number }, cancelled: () => boolean) {
  if (scanning.has(config)) throw new HttpError(429, 'Une analyse du calendrier est déjà en cours. Réessayer dans un instant.');
  scanning.add(config);
  try {
    const through = options.through ?? db.listMessages(1)[0]?.id ?? 0;
    const before = Math.min(options.before ?? through + 1, through + 1);
    const messages = db.listMessages(HISTORY_LIMITS.messagesPerPage, before);
    const proposals: HistoryDraft[] = [], seen = new Set<string>();
    let scanned = 0, duplicates = 0, nextBefore = before;
    for (const message of messages) {
      if (cancelled()) return undefined;
      const candidates = messageHistoryDrafts(db, message, config.AGENDA_TIME_ZONE);
      if (proposals.length + candidates.length > (options.draftLimit ?? HISTORY_LIMITS.draftsPerPage)) break;
      for (const draft of candidates) {
        if (seen.has(draft.groupKey) || db.calendar.historyMatch(draft.groupKey) || db.calendar.equivalent(draft) || matchingMeeting(db, draft) !== undefined) duplicates++;
        else { proposals.push(draft); seen.add(draft.groupKey); }
      }
      scanned++;
      nextBefore = message.id;
      // Yield regularly, so calls and other HTTP requests keep being served.
      if (scanned % 5 === 0) await setImmediate();
    }
    return { proposals, scanned, duplicates, through, nextBefore,
      hasMore: nextBefore > 0 && db.listMessages(1, nextBefore).length > 0 };
  } finally { scanning.delete(config); }
}
