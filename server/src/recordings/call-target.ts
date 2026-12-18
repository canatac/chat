import { meetingInstant, meetingLocalTime } from '../agenda-time.js';
import { HttpError } from '../llm/derive.js';

export interface CallRequest {
  kind: 'cr' | 'transcript';
  target: string;
}

export function callRequest(prompt: string, attached: boolean): CallRequest | null {
  const value = prompt.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3/$2/$1')
    .replace(/\b(\d{1,2})[.-](\d{1,2})[.-](\d{4})\b/g, '$1/$2/$3')
    .replace(/\b(\d{1,2}):(\d{2})\b/g, '$1h$2')
    .replace(/[*’'.,:?!()–—‑-]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:bonjour |merci de )/, '').replace(/^(?:(?:peux|pourrais) tu (?:me )?|j aimerais |je (?:souhaite|veux) )/, '')
    .replace(/^(?:(?:faire|fais|refais|refaire|generer|genere|regenerer|regenere|redige|rediger|prepare|preparer|donne|donner|produis|produire|obtenir|avoir) (?:moi )?)/, '')
    .replace(/^(?:le |la |un |une )/, '').replace(/ (?:merci|stp|s il te plait)$/, '')
    .replace(/ (?:et )?(?:rien d autre|uniquement|seulement)$/, '');
  const match = /^(compte ?rendu|cr|transcris|transcrire|transcription)(?: (.*))?$/.exec(value);
  if (!match) return null;
  const kind = match[1].startsWith('trans') ? 'transcript' : 'cr';
  if (!match[2] || attached) return { kind, target: '' };
  const rest = match[2].replace(/^(?:de |du |d |pour |sur )/, '');
  const target = rest.replace(/^(?:(?:la|le|l|notre|ma|mon|cette|cet|ce) )?(?:derniere? )?(?:reunion|appel|call|visio|enregistrement|conference)\b\s*/, '');
  const when = target.replace(/^(?:du |de |d |le )/, '').replace(/^jour(?=$| #| a \d)/, 'aujourd hui');
  const dated = /^(?:avant hier\b|hier\b|aujourd hui\b|\d{1,2}(?:\/|(?:er)? [a-z]+)|#\d)/.test(when);
  if (target === rest && !dated && !/\b(?:reunion|appel|call|visio|enregistrement|conference)\b/.test(rest)) return null;
  return { kind, target: when };
}

type CallNumber = { id: number; take?: number };
type Target = CallNumber | ({ from: number; until: number; day: string; clock: string } & Partial<CallNumber>);

const months = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const pad = (n: number) => String(n).padStart(2, '0');

// Décaler la date civile, puis convertir séparément les deux minuits locaux (journées de 23 ou 25 h).
function shiftDay(day: string, delta: number): string {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function resolveTarget(target: string, timestamp: number, zone: string): Target {
  const byId = /(?:^| )#(\d{1,15})(?: prise #(\d{1,15}))?$/.exec(target);
  let number: CallNumber | undefined;
  if (byId) {
    number = { id: Number(byId[1]), take: byId[2] ? Number(byId[2]) : undefined };
    if (byId.index === 0) return number;
    target = target.slice(0, byId.index);
  }
  const time = / (?:a |de )?(\d{1,2})h(\d{2})?$/.exec(target);
  if (time && (Number(time[1]) > 23 || Number(time[2] ?? 0) > 59)) throw new HttpError(400, 'Heure invalide. Précisez l’heure de début de l’appel.');
  const clock = time ? pad(+time[1]) + ':' + (time[2] ?? '') : '';
  let date = time ? target.slice(0, time.index) : target;
  const today = meetingLocalTime(timestamp, zone).slice(0, 10);
  const relative = /^(avant hier|hier|aujourd hui)\b\s*/.exec(date);
  if (relative) date = date.slice(relative[0].length).replace(/^le /, '');
  let day: string;
  // Une date complète reste valable si le message est rejoué un autre jour.
  if (!date && relative) {
    day = shiftDay(today, relative[1] === 'hier' ? -1 : relative[1] === 'avant hier' ? -2 : 0);
  } else {
    const numeric = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(date);
    const named = /^(\d{1,2})(?:er)? ([a-z]+)(?: (\d{4}))?$/.exec(date);
    const match = numeric ?? named;
    if (!match || (named && !months.includes(named[2]))) {
      throw new HttpError(400, 'Précisez la date de l’appel dans le chat, au format JJ/MM/AAAA ou avec « hier ». Vous pouvez aussi indiquer son numéro précédé de #.');
    }
    const month = numeric ? +numeric[2] : months.indexOf(match[2]) + 1;
    const suffix = '-' + pad(month) + '-' + pad(+match[1]);
    let year = Number(match[3] ?? today.slice(0, 4));
    if (!match[3] && year + suffix > today) year--;
    day = year + suffix;
  }
  const from = meetingInstant(day + 'T00:00', zone);
  const until = from !== undefined ? meetingInstant(shiftDay(day, 1) + 'T00:00', zone) : undefined;
  if (from === undefined || until === undefined) throw new HttpError(400, 'Date invalide. Précisez une date au format JJ/MM/AAAA.');
  return { ...number, from, until, day: day.split('-').reverse().join('/'), clock };
}
