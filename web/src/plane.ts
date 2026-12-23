export type Member = { id: number; name: string };
export type Notice = { batch: string; callId: number; revision: number; updated: number; waiting: number; done: number; failed: number; seen: number };
export type Plan = { revision: number; mappingVersion: number; id: string; cycle: string; owner: number; consent: true };
export type Cycle = { id: string; name: string; start: string; end: string };
export type Setup = {
  suspended: boolean;
  project: string; identifier: string; unassigned: boolean; zone: string;
  members: { id: string; name: string }[]; users: Member[]; version: number; links: Record<number, string>;
  backlog: { name: string }; todo: { name: string };
};
export type Options = {
  canBrowse: boolean;
  project: string; identifier: string; zone: string; today: string; unassigned: boolean; cycles: Cycle[];
  mapped: number[]; mappingVersion: number; tickets: { code: string; title: string }[];
};
export type Destination = 'hold' | 'backlog' | 'todo' | 'link' | 'skip';
export interface Decision {
  id?: string; title: string; destination: Destination; owner: number | null; due: string | null; link: string;
}
export interface Action extends Decision {
  status: 'draft' | 'queued' | 'done' | 'error'; missing?: boolean; step?: string; locked?: boolean;
  source?: { label: string; text: string; at?: number } | null;
  error?: string; retryAfter?: number; code?: string; url?: string;
}
export interface Review {
  suspended: boolean;
  callId: number; title: string; revision: number; edit: boolean; admin: boolean; busy: boolean;
  scanning: boolean; canScan: boolean; users: Member[]; cycle: string | null; actions: Action[]; warning?: string;
}
export interface Submission {
  batchId: string; revision: number; rows: Decision[]; cycle: string | null; publish: boolean;
  mappingVersion: number; consent: boolean; reviewedDuplicates: boolean;
}

export const destinations: Record<Destination, string> = {
  hold: 'À clarifier', backlog: 'Backlog', todo: 'À faire', link: 'Relier un ticket', skip: 'Écarter',
};

export function editable(a: Action) {
  return !a.locked && (a.status === 'draft' || a.status === 'error');
}
export function normalized(title: string) {
  return title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
export function sameTicket(a: Action, opts?: Options) {
  return opts?.tickets.find(t => normalized(a.title) === normalized(t.title));
}
export function memberLabel(users: Member[], m: Member) {
  return users.some(x => x.id !== m.id && x.name.toLowerCase() === m.name.toLowerCase()) ? m.name + ' · #' + m.id : m.name;
}
export function problem(a: Action, opts: Options, cycle: Cycle | undefined, users: Member[]) {
  if (!editable(a) || a.destination === 'hold' || a.destination === 'skip') return '';
  if (a.missing) return 'Source supprimée. Écartez cette ligne.';
  if (!a.title.trim() || a.title.trim().length > 255) return 'Saisissez un titre de 1 à 255 caractères.';
  if (a.destination === 'link') return !a.link.trim() ? 'Précisez le numéro du ticket.' : '';
  if (a.owner && !users.some(m => m.id === a.owner)) return 'Ce membre a quitté le salon. Modifiez le responsable.';
  if (a.owner && !opts.mapped.includes(a.owner)) return 'Compte Plane à relier dans les correspondances.';
  if (a.destination === 'backlog') return !a.owner && !opts.unassigned ? 'Le projet peut attribuer un responsable par défaut. Choisissez un membre.' : '';
  if (!a.owner) return 'Choisissez un responsable du salon.';
  if (!cycle) return 'Sélectionnez un cycle.';
  if (a.due && (a.due < cycle.start || a.due > cycle.end)) return 'Échéance hors cycle. Modifiez ou retirez la date.';
  return '';
}
