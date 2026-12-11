import { createHash } from 'node:crypto';
import { meetingInstant, meetingLocalTime } from '../agenda-time.js';
import type { MessageRow } from '../db.js';
import { calendarUrl, validDate, type CalendarInput, type NotificationMetadata } from './schema.js';

export interface CalendarDraft extends CalendarInput {
  id: string;
  startsAt: number;
  sourceUrl?: string;
  sourceText: string;
  warnings: string[];
  stableSource: boolean;
}

const months = ['janv(?:ier)?', 'f[ée]vr(?:ier)?', 'mars', 'avr(?:il)?', 'mai', 'juin', 'juil(?:let)?',
  'ao[uû]t', 'sept(?:embre)?', 'oct(?:obre)?', 'nov(?:embre)?', 'd[ée]c(?:embre)?'];
const namedDate = '(\\d{1,2})(?:er)?[ \\t]+(' + months.join('|') + ')\\b\\.?(?:[ \\t]+(\\d{4})(?!\\d))?';
const dates = new RegExp('\\b(\\d{4})-(\\d{2})-(\\d{2})(?![\\d-])|\\b(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}))?(?![\\d/])|\\b' + namedDate, 'gi');
const relative = /\b(apr[eè]s[- ]demain|demain|aujourd['’]hui|dans\s+(\d{1,3})\s+j(?:ours?)?|sous\s+(\d{1,3})\s+j(?:ours?)?|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s+prochain)?\b/gi;
const weekday = /(?:\b(lun(?:di)?|mar(?:di)?|mer(?:credi)?|jeu(?:di)?|ven(?:dredi)?|sam(?:edi)?|dim(?:anche)?)\.?\s*)$/i;
const dayNumbers = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
const pad = (value: number) => String(value).padStart(2, '0');
const localDate = (year: number, month: number, day: number) => String(year) + '-' + pad(month) + '-' + pad(day);

function explicitDates(text: string): RegExpMatchArray[] {
  return [...text.matchAll(new RegExp(dates.source, 'gi'))].filter((match) => !match[4] || !!match[6] ||
    !/^[ \t]*(?:votes?|votants?|participants?|r[ée]ponses?|pages?|points?)\b/i.test(text.slice(match.index! + match[0].length)));
}

// A cheap hint only. Actual dates are parsed on demand, never by a LLM.
export function looksDated(content: string): boolean {
  const clean = content.slice(0, 6500).replace(/https?:\/\/\S+/gi, '');
  return explicitDates(clean).length > 0 || new RegExp(relative.source, 'i').test(clean);
}

function urlIn(text: string): string | undefined {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"«»]+/gi)) {
    const url = match[0].replace(/[.,!?;]+$/, '');
    if (calendarUrl.safeParse(url).success) return new URL(url).href;
  }
  return undefined;
}

function shifted(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

function inferredYear(month: number, day: number, reference: string): string | undefined {
  const year = Number(reference.slice(0, 4));
  return [year - 1, year, year + 1].map((y) => localDate(y, month, day)).filter(validDate)
    .sort((a, b) => Math.abs(Date.parse(a) - Date.parse(reference)) - Math.abs(Date.parse(b) - Date.parse(reference)))[0];
}

function timeFollowing(text: string): { time: string; length: number } | undefined {
  const match = /^(?:T|[, \t]*(?:à[ \t]+)?)([01]?\d|2[0-3])(?::([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?|h([0-5]\d)?)(?![\d:])/i.exec(text);
  if (!match) return undefined;
  return { time: pad(Number(match[1])) + ':' + (match[2] ?? match[3] ?? '00'), length: match[0].length };
}

function repeatedHour(instant: number, zone: string): boolean {
  const local = meetingLocalTime(instant, zone);
  return [-7_200_000, -3_600_000, -1_800_000, 1_800_000, 3_600_000, 7_200_000]
    .some((offset) => meetingLocalTime(instant + offset, zone) === local);
}

function finish(input: CalendarInput, message: MessageRow, sourceText: string, warnings: string[], sourceUrl?: string,
  externalIdentity?: string, exactInstant?: number, ordinal = 0): CalendarDraft | undefined {
  const startsAt = exactInstant ?? meetingInstant(input.localStart, input.timeZone);
  if (startsAt === undefined) return undefined;
  if (!input.allDay && repeatedHour(startsAt, input.timeZone)) warnings.push('Heure répétée au changement d’heure : vérifier le fuseau et l’horaire.');
  const identity = externalIdentity ? ['external', externalIdentity]
    : [sourceUrl ?? 'message:' + message.id + ':' + ordinal, input.allDay ? input.localStart.slice(0, 10) + '@' + input.timeZone : startsAt];
  return { ...input, startsAt, sourceUrl, sourceText, warnings, stableSource: !!(sourceUrl || externalIdentity),
    id: createHash('sha256').update(JSON.stringify(identity)).digest('hex') };
}

export function notificationDrafts(message: MessageRow, metadata: NotificationMetadata | undefined, fallbackZone: string): CalendarDraft[] {
  const defaultZone = metadata?.timeZone ?? fallbackZone;
  if (metadata?.events.length) {
    return metadata.events.flatMap((event, index) => {
      const zone = event.timeZone ?? defaultZone;
      const allDay = validDate(event.start);
      const instant = allDay ? undefined : Date.parse(event.start);
      const localStart = allDay ? event.start + 'T00:00' : meetingLocalTime(instant!, zone);
      const draft = finish({ title: event.title, description: message.content.slice(0, 4000), kind: event.kind, allDay,
        localStart, timeZone: zone, durationMinutes: event.durationMinutes ?? 30 }, message, event.start, [],
      event.url ?? metadata.url, event.externalId ? metadata.source.toLowerCase() + ':' + event.externalId : undefined, instant, index);
      return draft ? [draft] : [];
    });
  }

  const content = message.content.slice(0, 6500);
  // Mask URLs with equal-length spaces, so /post/4 or a year in a URL cannot become a date.
  const masked = content.replace(/https?:\/\/\S+/gi, (url) => ' '.repeat(url.length));
  const reference = meetingLocalTime(message.created_at, defaultZone).slice(0, 10);
  const explicit = explicitDates(masked);
  // A digest's "sous 7 jours" is a window, not an additional event when precise dates exist.
  const matches = explicit.length ? explicit : [...masked.matchAll(new RegExp(relative.source, 'gi'))];
  const drafts: CalendarDraft[] = [];
  for (let index = 0; index < matches.length && drafts.length < 6; index++) {
    const match = matches[index], offset = match.index!;
    const warnings: string[] = [];
    let date: string | undefined;
    if (explicit.length) {
      const year = match[1] ?? match[6] ?? match[9];
      const month = match[1] ? Number(match[2]) : match[4] ? Number(match[5])
        : months.findIndex((value) => new RegExp('^' + value + '$', 'i').test(match[8])) + 1;
      const day = Number(match[1] ? match[3] : match[4] ?? match[7]);
      date = year ? localDate(Number(year), month, day) : inferredYear(month, day, reference);
      if (!year) warnings.push('Année déduite de la date d’envoi de la notification : à vérifier.');
    } else {
      const expression = match[1].toLowerCase();
      const after = expression.startsWith('apr'), tomorrow = expression === 'demain', today = expression.startsWith('aujourd');
      const day = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].indexOf(expression);
      let days = after ? 2 : tomorrow ? 1 : today ? 0 : Number(match[2] ?? match[3]);
      if (day >= 0) {
        days = (day + 1 - new Date(reference).getUTCDay() + 7) % 7;
        if (!days) days = 7;
      }
      if (!Number.isFinite(days)) continue;
      date = shifted(reference, days);
      warnings.push('Date calculée depuis l’envoi (' + reference + '), dans le fuseau ' + defaultZone + '.');
      if (match[3]) warnings.push('« Sous N jours » indique une échéance maximale : confirmer le jour retenu.');
    }
    if (!date || !validDate(date)) continue;
    const following = masked.slice(offset + match[0].length);
    const isoSuffix = match[1] ? /^T[0-2]\d:[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})(?![\w:])/i.exec(following) : null;
    const exactInstant = isoSuffix ? Date.parse(date + isoSuffix[0]) : undefined;
    if (exactInstant !== undefined && !Number.isFinite(exactInstant)) continue;
    const clock = timeFollowing(following);
    if (!clock) warnings.push('Aucune heure indiquée : proposition sur la journée entière.');
    const before = content.slice(content.lastIndexOf('\n', offset - 1) + 1, offset);
    const dayLabel = weekday.exec(before);
    if (dayLabel && dayNumbers.indexOf(dayLabel[1].slice(0, 3).toLowerCase()) !== (new Date(date).getUTCDay() + 6) % 7) {
      warnings.push('Le jour de la semaine et la date ne correspondent pas : vérifier la date.');
    }
    let title = before.replace(weekday, '').replace(/^\s*\[[^\]]+\]\s*/, '').replace(/[\s—–,:;-]+$/, '').trim();
    title ||= metadata?.title ?? content.split(/\n\s*\n/)[1]?.trim() ?? 'Échéance de la notification';
    const next = matches[index + 1]?.index ?? content.length;
    const boundary = matches[index + 1] ? content.lastIndexOf('\n', next) : content.length;
    const sourceUrl = urlIn(content.slice(offset, Math.max(offset, boundary))) ?? metadata?.url;
    const kind = /(?:à|a)\s+valider|[ée]ch[ée]ance|date\s+limite|avant\s+le|sous\s+\d+\s+jours?/i.test(content) ? 'deadline' : 'event';
    const draft = finish({ title: title.slice(0, 160), description: content.slice(0, 4000), kind,
      localStart: exactInstant !== undefined ? meetingLocalTime(exactInstant, defaultZone) : date + 'T' + (clock?.time ?? '00:00'),
      timeZone: defaultZone, allDay: !clock, durationMinutes: 30 },
    message, match[0] + (isoSuffix?.[0] ?? (clock ? following.slice(0, clock.length) : '')), warnings, sourceUrl, undefined, exactInstant, index);
    if (draft && !drafts.some(({ id }) => id === draft.id)) drafts.push(draft);
  }
  return drafts;
}
