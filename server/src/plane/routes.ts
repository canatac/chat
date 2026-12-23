import type { Request, Response, Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { DB, CallRow } from '../db.js';
import type { RoomDirectory } from '../rooms.js';
import { SecurityBlocked, type AnalyzerFactory } from '../security/ai-guard.js';
import { LinGuardClient } from '../security/linguard-client.js';
import { PlaneClient, PlaneError, uuid } from './client.js';
import { checkCycle, PlaneWorker } from './publish.js';
import { enrich, evidence, normalized, scan } from './sources.js';
import { actionInput, busy, conflict, date, draft, type Review } from './store.js';

interface Dependencies {
  config: Config;
  roomId: number;
  db: DB;
  directory: RoomDirectory;
  analyzer?: AnalyzerFactory;
  mayReadCall: (call: CallRow | undefined, userId: number) => boolean;
  track: (promise: Promise<unknown>) => void;
  notify: (callId: number, viewer?: number) => void;
}

const version = z.number().int().nonnegative();
const linkInput = z.object({ version, links: z.record(z.string().regex(/^[1-9]\d*$/), uuid) }).strict();
const batch = z.object({
  revision: version, rows: z.array(actionInput).max(100), cycle: uuid.nullable(),
  publish: z.boolean(), consent: z.boolean(), batchId: uuid, mappingVersion: version,
  reviewedDuplicates: z.boolean().default(false),
}).strict();
const forbidden = () => new PlaneError('Cette opération n’est pas autorisée pour ce salon ou cette réunion.', 403);
function input<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) throw new PlaneError('Vérifiez les actions, dates et identifiants saisis.', 400);
  return result.data;
}

export function mountPlane(app: Router, deps: Dependencies) {
  const { config, roomId, db, directory, track } = deps;
  const enabled = config.PLANE_ROOM_ID === String(roomId);
  app.get('/api/plane', (_req, res) => res.set('Cache-Control', 'no-store').json({ enabled }));
  if (!enabled) return;
  let client: PlaneClient;
  try { client = new PlaneClient(config); }
  catch {
    app.use('/api/plane', (_req, res) => {
      res.status(503).json({ error: 'Configuration Plane incomplète. Vérifiez le fichier .env du serveur.' });
    });
    return;
  }
  const store = db.plane;
  const suspended = !['0', 'false'].includes(config.PLANE_READ_ONLY.toLowerCase());
  function checkWrite() {
    if (suspended) throw new PlaneError('Les écritures dans Plane sont suspendues par l’administrateur.', 409);
  }
  const publishers = new Set(config.PLANE_PUBLISHERS.split(',').map(s => s.trim()));
  const member = (id: number) => {
    const account = directory.getAccount(id);
    return !!account && account.room_id === roomId && account.removed_at === null;
  };
  function admin(id: number) {
    const account = directory.getAccount(id);
    return !!account && account.removed_at === null && !!directory.accessRoom(account, roomId) &&
      ['admin', 'superadmin'].includes(directory.role(account));
  }
  const writer = (id: number) => admin(id) || (publishers.has(String(id)) && member(id));
  const readable = (id: number, actor: number) => deps.mayReadCall(db.getCallById(id), actor);
  const allowed = (id: number, actor: number) => writer(actor) && readable(id, actor);
  const users = () => directory.listMembers(roomId).map(u => ({ id: u.id, name: u.alias }));
  const protect = async (text: string) => {
    try {
      const analyzer = deps.analyzer?.('fail-closed') ?? new LinGuardClient(5000, 'fail-closed');
      const result = await analyzer.analyze([text]);
      if (result.texts.length !== 1 || result.model_errors.length) throw Error();
      if (result.texts[0].length) throw new PlaneError('MaelGard détecte des données sensibles. Reformulez le titre avant publication.');
    } catch (e) {
      if (e instanceof PlaneError) throw e;
      throw new PlaneError('Contrôle MaelGard indisponible. Aucun nouveau contenu transmis.', 503);
    }
  };
  const worker = new PlaneWorker(db, client, { allowed, member, protect, notify: deps.notify }, track);
  if (!suspended) worker.start();
  function route(method: 'get' | 'post', path: string, handler: (req: Request, actor: number) => Promise<unknown>) {
    app[method]('/api/plane/' + path, (req: Request, res: Response) => {
      res.set('Cache-Control', 'no-store');
      track(handler(req, req.user!.id).then(data => { res.json(data); }).catch(e => {
        if (res.headersSent) return;
        const err = e instanceof PlaneError ? e : e instanceof SecurityBlocked ? new PlaneError(e.message, 422)
          : new PlaneError('Traitement impossible. Vérifiez le service et actualisez la revue.', 502);
        if (err.wait) res.set('Retry-After', String(Math.ceil(err.wait / 1000)));
        res.status(err.status).json({ error: err.message });
      }));
    });
  }

  const notices = (actor: number) => store.notices(client.scope, actor).filter(n => readable(n.callId, actor));
  route('get', 'notices', async (_, actor) => notices(actor));
  route('post', 'notices', async (req, actor) => {
    const seen = input(z.array(z.object({ batch: uuid, revision: version })).max(50), req.body);
    const matching = notices(actor).filter(n => !n.waiting && seen.some(s => s.batch === n.batch && s.revision === n.revision));
    db.transaction(() => matching.forEach(n => store.markSeen(n.batch, actor, n.revision)));
    if (matching.length) deps.notify(matching[0].callId, actor);
    return notices(actor);
  });

  route('get', 'setup', async (_, actor) => {
    if (!admin(actor)) throw forbidden();
    const settings = await client.settings();
    if (!admin(actor)) throw forbidden();
    return { ...settings, suspended, ...store.accounts(client.scope), users: users() };
  });
  route('post', 'setup', async (req, actor) => {
    if (!admin(actor)) throw forbidden();
    const { version, links } = input(linkInput, req.body);
    const members = await client.members();
    if (!admin(actor)) throw forbidden();
    if (new Set(Object.values(links)).size !== Object.values(links).length ||
      Object.entries(links).some(([id, value]) => !member(Number(id)) || !members.some(m => m.id === value)))
      throw new PlaneError('Correspondance invalide ou dupliquée. Vérifiez les membres actifs des deux côtés.');
    db.transaction(() => store.map(client.scope, version, links));
    return store.accounts(client.scope);
  });

  function read(req: Request, actor: number, write = false) {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || !(write ? allowed(id, actor) : readable(id, actor))) throw forbidden();
    return store.get(id, client.scope);
  }
  const pendingScan = new Set<number>();
  function view(r: Review, actor: number) {
    if (!readable(r.callId, actor)) throw forbidden();
    const edit = writer(actor);
    const proof = evidence(db, r);
    const transcripts = db.callFiles(r.callId).filter(f => f.meeting_artifact === 'transcript');
    return {
      callId: r.callId, title: db.getCallById(r.callId)!.title, revision: r.revision, users: users(),
      edit, suspended, admin: admin(actor), cycle: edit ? r.cycle : null, busy: busy(r), warning: r.warning,
      scanning: pendingScan.has(r.callId), canScan: edit && !!config.LLM_MODEL &&
        transcripts.some(f => f.document_status === 'ready' && !r.scanned.includes(f.id)),
      actions: r.actions.map(a => {
        const source = proof(a);
        const missing = !!a.source && !source;
        return { id: a.id, title: missing && !a.ticket ? 'Source indisponible' : a.title, source, missing,
          owner: a.owner, destination: a.destination, due: a.due, status: a.status,
          locked: !!a.attempted || !!a.ticket, step: edit ? a.step : undefined,
          link: edit ? a.link : '', error: edit ? a.error : undefined, retryAfter: a.retryAfter,
          code: edit ? a.code : undefined, url: edit && a.ticket ? client.link(a.ticket) : undefined };
      }),
    };
  }
  route('get', 'calls/:id', async (req, actor) => {
    const r = read(req, actor);
    if (!busy(r) && !pendingScan.has(r.callId)) {
      const count = r.actions.length;
      enrich(db, r, member);
      if (r.actions.length !== count) store.save(r);
    }
    return view(r, actor);
  });
  route('get', 'calls/:id/options', async (req, actor) => {
    const r = read(req, actor, true);
    const s = await client.settings();
    if (!allowed(r.callId, actor)) throw forbidden();
    const { version, links } = store.accounts(client.scope);
    const canBrowse = member(actor) && s.members.some(m => m.id === links[actor]);
    const recent = canBrowse ? await client.recent() : [];
    if (!allowed(r.callId, actor) || store.accounts(client.scope).version !== version) throw forbidden();
    return { project: s.project, identifier: s.identifier, today: s.today, zone: s.zone, unassigned: s.unassigned, canBrowse,
      cycles: s.cycles.filter(c => c.start && c.end && c.end >= s.today).sort((a, b) => a.start!.localeCompare(b.start!)),
      mappingVersion: version, mapped: users().filter(u => s.members.some(m => m.id === links[u.id])).map(u => u.id),
      tickets: recent.map(t => ({ code: s.identifier + '-' + t.sequence_id, title: t.name })) };
  });

  let creating = false;
  route('post', 'calls/:id/cycles', async (req, actor) => {
    const r = read(req, actor, true);
    if (!admin(actor)) throw forbidden();
    checkWrite();
    const body = input(z.object({ name: z.string().trim().min(1).max(100), start: date, end: date }).strict(), req.body);
    if (creating) throw new PlaneError('Création de cycle déjà en cours.', 409);
    creating = true;
    try {
      const s = await client.settings();
      if (body.end < body.start || body.start < s.today) throw new PlaneError('Vérifiez les dates du nouveau cycle.');
      if (s.cycles.some(c => normalized(c.name) === normalized(body.name) ||
        (c.start && c.end && c.start <= body.end && c.end >= body.start))) throw new PlaneError('Nom déjà utilisé ou chevauchement de cycle. Sélectionnez un cycle existant.', 409);
      await protect(body.name);
      if (!admin(actor) || !allowed(r.callId, actor)) throw forbidden();
      return await client.createCycle(body.name, body.start, body.end, s.zone);
    } finally { creating = false; }
  });

  route('post', 'calls/:id/scan', async (req, actor) => {
    const r = read(req, actor, true);
    if (!config.LLM_MODEL || busy(r) || pendingScan.size || r.revision !== input(version, req.body?.revision)) throw conflict();
    pendingScan.add(r.callId);
    try {
      await scan(db, config, r, actor, () => allowed(r.callId, actor));
      if (!allowed(r.callId, actor)) throw forbidden();
      store.save(r);
    } finally { pendingScan.delete(r.callId); }
    return view(r, actor);
  });

  route('post', 'calls/:id', async (req, actor) => {
    const r = read(req, actor, true);
    const payload = input(batch, req.body);
    if (r.batch === payload.batchId) return view(r, actor);
    if (r.revision !== payload.revision || busy(r) || pendingScan.has(r.callId)) throw conflict();
    const changes = new Set<string>();
    for (const row of payload.rows) {
      const a = row.id ? r.actions.find(x => x.id === row.id) : draft(row);
      if (!a || changes.has(a.id) || a.status === 'done' || a.ticket || a.attempted) throw conflict();
      changes.add(a.id);
      if (!row.id) r.actions.push(a);
      const id = a.id;
      Object.assign(a, row, { id, status: 'draft', error: undefined });
      if (['skip', 'link'].includes(row.destination)) { a.owner = null; a.due = null; }
      if (a.owner && !member(a.owner)) throw new PlaneError('Un responsable ne fait plus partie du salon. Actualisez la revue.', 409);
    }
    if (r.actions.length > 100) throw new PlaneError('100 actions maximum par appel.');
    r.cycle = payload.cycle;
    const batchId = randomUUID();
    if (payload.publish) {
      checkWrite();
      if (!payload.consent) throw new PlaneError('Confirmez les actions et les attributions avant publication.');
      const [s, recent] = await Promise.all([client.settings(), client.recent()]);
      if (!allowed(r.callId, actor)) throw forbidden();
      const map = store.accounts(client.scope);
      if (payload.mappingVersion !== map.version) throw new PlaneError('Les correspondances ont changé. Actualisez la revue.', 409);
      const proof = evidence(db, r);
      const titles = new Set<string>();
      for (const a of r.actions) {
        if (!changes.has(a.id) || a.destination === 'hold' || a.destination === 'skip') continue;
        if (a.retryAfter && a.retryAfter > Date.now()) throw new PlaneError('Délai de reprise Plane en cours.', 429);
        if (a.source && !proof(a)) throw new PlaneError('La source d’une action a été supprimée. Écartez cette ligne.');
        if (a.title.length > 255) throw new PlaneError('Raccourcissez les titres à 255 caractères.');
        if (a.owner && !member(a.owner)) throw conflict();
        const assignee = a.owner ? map.links[a.owner] : null;
        if (a.owner && !s.members.some(m => m.id === assignee)) throw new PlaneError('Reliez le responsable à un membre actif du projet Plane.');
        if (a.destination === 'todo') {
          if (!a.owner) throw new PlaneError('Choisissez un responsable du salon pour chaque action du cycle.');
          checkCycle(s, r.cycle, a.due);
        }
        if (a.destination === 'backlog' && !a.owner && !s.unassigned)
          throw new PlaneError('Responsable par défaut actif ou inconnu. Choisissez un membre ou gardez cette ligne à clarifier.');
        if (a.destination === 'link') {
          if (!a.link) throw new PlaneError('Précisez le numéro du ticket à relier.');
        } else {
          const key = normalized(a.title);
          if (!key || titles.has(key)) throw new PlaneError('Deux titres identiques ou vides dans le lot. Vérifiez les actions.');
          titles.add(key);
          if (!payload.reviewedDuplicates && (recent.some(t => normalized(t.name) === key) ||
            r.actions.some(x => x.id !== a.id && x.ticket && normalized(x.title) === key)))
            throw new PlaneError('Un titre identique existe déjà. Reliez le ticket ou confirmez la création distincte.');
        }
        Object.assign(a, { status: 'queued', actor, batchId, approvedAt: Date.now(), step: 'En attente', retryAfter: undefined,
          assignee, initialState: s.backlog.id, targetState: a.destination === 'todo' ? s.todo.id : s.backlog.id,
          cycle: a.destination === 'todo' ? r.cycle : null });
      }
      if (!busy(r)) throw new PlaneError('Sélectionnez des actions à publier.');
    }
    r.batch = payload.batchId;
    if (payload.publish) enqueue(r, batchId);
    else store.save(r);
    return view(r, actor);
  });

  function enqueue(r: Review, batchId: string) {
    db.transaction(() => store.save(r, batchId));
    deps.notify(r.callId);
    worker.start();
  }

  route('post', 'calls/:id/plan', async (req, actor) => {
    const r = read(req, actor, true);
    checkWrite();
    const body = input(z.object({ revision: version, id: uuid, cycle: uuid, owner: z.number().int().positive(),
      mappingVersion: version, consent: z.literal(true) }).strict(), req.body);
    if (r.revision !== body.revision || busy(r) || pendingScan.has(r.callId)) throw conflict();
    const a = r.actions.find(x => x.id === body.id);
    if (!a?.ticket || a.status !== 'done' || a.destination !== 'backlog') throw conflict();
    const settings = await client.settings();
    if (!allowed(r.callId, actor)) throw forbidden();
    const map = store.accounts(client.scope);
    const assignee = map.links[body.owner];
    if (map.version !== body.mappingVersion || !member(body.owner) || !settings.members.some(m => m.id === assignee) ||
      (a.owner && (a.owner !== body.owner || a.assignee !== assignee)))
      throw new PlaneError('Vérifiez le responsable du ticket et sa correspondance Plane.');
    checkCycle(settings, body.cycle, a.due);
    const batchId = randomUUID();
    r.cycle = body.cycle;
    Object.assign(a, { batchId, actor, approvedAt: Date.now(), status: 'queued', assignOnPlan: !a.owner,
      owner: body.owner, assignee, destination: 'todo', cycle: body.cycle, targetState: settings.todo.id,
      step: 'Planification du ticket existant' });
    enqueue(r, batchId);
    return view(r, actor);
  });

  route('post', 'calls/:id/retry', async (req, actor) => {
    const r = read(req, actor, true);
    checkWrite();
    const body = input(z.object({ revision: version, id: uuid }).strict(), req.body);
    if (r.revision !== body.revision || busy(r) || pendingScan.has(r.callId)) throw conflict();
    const a = r.actions.find(a => a.id === body.id);
    if (a?.status !== 'error') throw conflict();
    if (a.retryAfter && a.retryAfter > Date.now()) throw new PlaneError('Délai de reprise Plane en cours.', 429);
    a.actor = actor;
    a.status = 'queued';
    a.error = undefined;
    a.retryAfter = undefined;
    enqueue(r, a.batchId ??= randomUUID());
    return view(r, actor);
  });
  return worker;
}
