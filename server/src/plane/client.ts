import { z } from 'zod';
import type { Config } from '../config.js';

export class PlaneError extends Error {
  constructor(message: string, readonly status = 422, readonly wait = 0) { super(message); }
}
export const uuid = z.string().uuid();
const nullable = z.string().nullish();
const relation = z.union([uuid, z.object({ id: uuid }).transform(v => v.id)]);
const item = z.object({
  id: uuid, name: z.string(), project: relation, sequence_id: z.number().int().positive(),
  state: relation.nullable(), assignees: z.array(relation), target_date: nullable,
  external_id: nullable, external_source: nullable, archived_at: nullable, deleted_at: nullable,
  updated_at: nullable, cycle: relation.nullish(), cycle_id: uuid.nullish(),
});
export type Ticket = z.infer<typeof item>;
const cycle = z.object({ id: uuid, name: z.string(), start_date: nullable, end_date: nullable, archived_at: nullable });
const state = z.object({ id: uuid, name: z.string(), group: z.string() });
const person = z.object({
  id: uuid, display_name: nullable, first_name: nullable, last_name: nullable,
  role: z.number().optional(), is_active: z.boolean().optional(), is_bot: z.boolean().optional(),
});
const project = z.object({
  id: uuid, identifier: z.string().min(1), name: z.string(), timezone: z.string().min(1),
  default_assignee: relation.nullish(), archived_at: nullable,
});
const page = z.object({ results: z.array(z.unknown()), next_page_results: z.boolean().optional(),
  next_cursor: nullable, total_pages: z.number().optional() });

const invalid = () => new PlaneError('Réponse Plane inattendue. Vérifiez la version et les droits du projet.', 502);
export function day(value: string | number, zone: string) {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)) return value;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}
function parsed<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const value = schema.safeParse(raw);
  if (!value.success) throw invalid();
  return value.data;
}

// Une seule destination fixée par l’exploitant. Les liens de pagination ou de
// redirection du fournisseur ne doivent jamais recevoir la clé sur un autre hôte.
export class PlaneClient {
  readonly origin: string;
  readonly root: string;
  readonly scope: string;
  private readonly workspace: string;
  private nextRequest = 0;
  constructor(private readonly config: Config) {
    const bad = new PlaneError('Configuration Plane incomplète. Vérifiez PLANE_URL, PLANE_API_KEY, PLANE_WORKSPACE et PLANE_PROJECT_ID.', 503);
    let url: URL;
    try { url = new URL(config.PLANE_URL); } catch { throw bad; }
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !config.PLANE_API_KEY || !/^[a-zA-Z0-9_-]+$/.test(config.PLANE_WORKSPACE) ||
      !uuid.safeParse(config.PLANE_PROJECT_ID).success) throw bad;
    this.origin = url.origin;
    this.workspace = config.PLANE_WORKSPACE;
    this.root = '/api/v1/workspaces/' + this.workspace + '/projects/' + config.PLANE_PROJECT_ID.toLowerCase() + '/';
    this.scope = url.origin + this.root;
  }

  private async request(path: string, method = 'GET', body?: unknown): Promise<unknown> {
    if (Date.now() < this.nextRequest)
      throw new PlaneError('Délai de reprise Plane en cours.', 429, this.nextRequest - Date.now());
    const timeout = AbortSignal.timeout(12_000);
    try {
      const res = await fetch(this.origin + path, { method, redirect: 'manual', signal: timeout,
        headers: { 'X-API-Key': this.config.PLANE_API_KEY, Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body) });
      if (!res.ok) {
        await res.body?.cancel();
        const code = res.status;
        const reason: Record<number, string> = {
          400: 'Plane refuse ces champs. Vérifiez le rôle, l’état, le titre et les dates.',
          401: 'Authentification Plane refusée. Vérifiez la clé sur le serveur.',
          403: 'Le compte technique ne dispose pas des droits requis dans Plane.',
          404: 'Élément introuvable dans ce projet Plane.',
          409: 'Conflit dans Plane. Actualisez avant de reprendre.',
          429: 'Limite de requêtes Plane atteinte. Réessayez après le délai indiqué.',
        };
        const after = res.headers.get('retry-after');
        const delay = after && /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after ?? '') - Date.now();
        const wait = code === 429 ? Math.max(1000, Number.isFinite(delay) ? delay : 60_000) : 0;
        if (wait) this.nextRequest = Math.max(this.nextRequest, Date.now() + wait);
        throw new PlaneError(reason[code] ?? 'Réponse HTTP ' + code + ' de Plane. Vérifiez l’instance.',
          code >= 400 ? code : 502, wait);
      }
      if (res.status === 204) return null;
      const chunks: Buffer[] = [];
      let size = 0;
      if (!res.body) throw invalid();
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > 4_194_304) throw invalid();
        chunks.push(Buffer.from(chunk));
      }
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw invalid(); }
    } catch (e) {
      if (e instanceof PlaneError) throw e;
      throw new PlaneError('Plane ne répond pas. Vérifiez la connexion HTTPS depuis la chatroom.', 503);
    }
  }

  private async list<T extends z.ZodTypeAny>(route: string, schema: T, recentOnly = false): Promise<z.infer<T>[]> {
    const rows: z.infer<T>[] = [];
    let cursor = '';
    for (let n = 0; n < 20; n++) {
      const query = new URLSearchParams({ per_page: '100' });
      if (recentOnly) query.set('fields', 'id,name,sequence_id,archived_at');
      if (cursor) query.set('cursor', cursor);
      const data = await this.request(this.root + route + '?' + query);
      if (Array.isArray(data)) return parsed(z.array(schema), data);
      const part = parsed(page, data);
      rows.push(...parsed(z.array(schema), part.results));
      if (recentOnly || !(part.next_page_results ?? (part.total_pages ? n + 1 < part.total_pages : !!part.next_cursor))) return rows;
      if (!part.next_cursor || cursor === part.next_cursor) throw invalid();
      cursor = part.next_cursor;
    }
    throw new PlaneError('Annuaire Plane trop volumineux pour une lecture fiable.');
  }

  async project() {
    const data = parsed(project, await this.request(this.root));
    if (data.id !== this.config.PLANE_PROJECT_ID.toLowerCase() || data.archived_at) throw invalid();
    day(Date.now(), data.timezone);
    return data;
  }

  async members() {
    // Le répertoire "lite" de CE 1.5.1 contient le rôle projet et l’UUID utilisateur.
    const all = await this.list('project-members-lite/', person);
    return all.filter(m => !m.is_bot && m.is_active === true && (m.role ?? 0) >= 15)
      .map(m => ({ id: m.id, name: m.display_name || [m.first_name, m.last_name].filter(Boolean).join(' ') || m.id }));
  }

  async cycles(zone: string) {
    return (await this.list('cycles/', cycle)).filter(c => !c.archived_at).map(c => ({
      id: c.id, name: c.name, start: c.start_date ? day(c.start_date, zone) : null,
      end: c.end_date ? day(c.end_date, zone) : null,
    }));
  }

  async settings() {
    const p = await this.project();
    const [states, cycles, members] = await Promise.all([this.list('states/', state), this.cycles(p.timezone), this.members()]);
    const pick = (group: string, chosen: string, key: string) => {
      const candidates = states.filter(s => s.group === group);
      const selected = chosen ? candidates.find(s => s.id === chosen) : candidates.length === 1 ? candidates[0] : undefined;
      if (!selected) throw new PlaneError('Précisez ' + key + ' dans .env pour le groupe ' + group + '. ' +
        candidates.map(s => s.name + ' (' + s.id + ')').join(', '));
      return selected;
    };
    return { project: p.name, identifier: p.identifier, zone: p.timezone, unassigned: p.default_assignee === null,
      backlog: pick('backlog', this.config.PLANE_BACKLOG_STATE_ID, 'PLANE_BACKLOG_STATE_ID'),
      todo: pick('unstarted', this.config.PLANE_TODO_STATE_ID, 'PLANE_TODO_STATE_ID'),
      cycles, members, today: day(Date.now(), p.timezone) };
  }

  async createCycle(name: string, start: string, end: string, zone: string) {
    return parsed(cycle, await this.request(this.root + 'cycles/', 'POST', {
      name, start_date: start + 'T00:00:00', end_date: end + 'T23:59:59', timezone: zone,
    }));
  }

  private checked(raw: unknown) {
    const value = parsed(item, raw);
    if (value.project !== this.config.PLANE_PROJECT_ID.toLowerCase() || value.archived_at || value.deleted_at)
      throw new PlaneError('Ticket archivé ou hors du projet autorisé. Vérification manuelle requise.');
    return value;
  }

  async recent() {
    const rows = await this.list('work-items/', item.pick({ id: true, name: true, sequence_id: true, archived_at: true }), true);
    return rows.filter(x => !x.archived_at);
  }

  async byCode(code: string, identifier: string) {
    if (!code.startsWith(identifier + '-') || !/^[1-9]\d*$/.test(code.slice(identifier.length + 1)))
      throw new PlaneError('Utilisez un numéro du projet, par exemple ' + identifier + '-12.');
    const result = this.checked(await this.request('/api/v1/workspaces/' + this.workspace + '/work-items/' + encodeURIComponent(code) + '/'));
    if (identifier + '-' + result.sequence_id !== code) throw invalid();
    return result;
  }

  async byExternal(id: string) {
    const data = await this.request(this.root + 'work-items/?external_source=chatroom&external_id=' + id);
    const found = this.checked(data);
    if (found.external_id !== id || found.external_source !== 'chatroom') throw invalid();
    return found;
  }

  async create(id: string, name: string, state: string, assignee: string | null, due: string | null) {
    return this.checked(await this.request(this.root + 'work-items/', 'POST', {
      name, state, assignees: assignee ? [assignee] : [], ...(due ? { target_date: due } : {}),
      external_source: 'chatroom', external_id: id,
    }));
  }

  async get(id: string) { return this.checked(await this.request(this.root + 'work-items/' + id + '/')); }
  async changeState(id: string, state: string) {
    await this.request(this.root + 'work-items/' + id + '/', 'PATCH', { state });
  }
  async assign(id: string, owner: string) {
    await this.request(this.root + 'work-items/' + id + '/', 'PATCH', { assignees: [owner] });
  }
  async attach(id: string, target: string) {
    await this.request(this.root + 'cycles/' + target + '/cycle-issues/', 'POST', { issues: [id] });
  }
  async belongs(ticket: Ticket, target: string) {
    if (ticket.cycle_id || ticket.cycle) return (ticket.cycle_id ?? ticket.cycle) === target;
    // Le serializer du détail CE ne donne pas systématiquement le cycle.
    try {
      const raw = await this.request(this.root + 'cycles/' + target + '/cycle-issues/' + ticket.id + '/');
      const link = parsed(z.object({ cycle: relation, issue: relation }), raw);
      if (link.issue !== ticket.id || link.cycle !== target) throw invalid();
      return true;
    } catch (e) { if (e instanceof PlaneError && e.status === 404) return false; throw e; }
  }
  link(id: string) {
    return this.origin + '/' + this.workspace + '/projects/' + this.config.PLANE_PROJECT_ID + '/issues/' + id + '/';
  }
}
export type Settings = Awaited<ReturnType<PlaneClient['settings']>>;
