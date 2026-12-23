import type { DB } from '../db.js';
import { PlaneClient, PlaneError, type Settings, type Ticket } from './client.js';
import { evidence } from './sources.js';
import { type Review, type Action } from './store.js';

export function checkCycle(s: Settings, id: string | null | undefined, due: string | null) {
  const target = s.cycles.find(c => c.id === id);
  if (!target || !target.start || !target.end || target.end < s.today)
    throw new PlaneError('Sélectionnez un cycle daté, disponible et non terminé.');
  if (due && (due < target.start || due > target.end)) throw new PlaneError('Échéance hors du cycle choisi.');
}

export interface Checks {
  allowed: (callId: number, actor: number) => boolean;
  member: (userId: number) => boolean;
  protect: (text: string) => Promise<void>;
  notify: (callId: number) => void;
}

function verify(ticket: Ticket, a: Action) {
  if (ticket.external_id !== a.id || ticket.external_source !== 'chatroom' || ticket.name !== a.title ||
    (ticket.target_date ?? null) !== a.due || ticket.assignees.length !== Number(!!a.assignee) ||
    (ticket.assignees[0] ?? null) !== a.assignee ||
    (ticket.state !== a.initialState && ticket.state !== a.targetState)) {
    throw new PlaneError('Le ticket Plane diffère de la validation. Vérifiez-le dans Plane avant toute reprise.');
  }
}

// Une opération distante par étape. Enregistrer l’intention AVANT le POST,
// l’UUID reçu AVANT le cycle. Un redémarrage ne rejoue jamais un POST ambigu.
export async function publish(db: DB, client: PlaneClient, r: Review, a: Action, checks: Checks, settings: Settings) {
  const checkpoint = (step: string) => { a.step = step; db.plane.save(r); };
  function allowed() {
    if (!a.actor || !checks.allowed(r.callId, a.actor)) throw new PlaneError('Le valideur n’a plus accès à cette réunion ou à la publication.', 403);
    if (a.source && !evidence(db, r)(a)) throw new PlaneError('Source supprimée. Vérification manuelle nécessaire.');
    if (a.owner && (!checks.member(a.owner) || db.plane.accounts(client.scope).links[a.owner] !== a.assignee ||
        !settings.members.some(m => m.id === a.assignee))) throw new PlaneError('Responsable retiré ou correspondance Plane modifiée.');
  }
  allowed();
  if (a.destination === 'link') {
    const linked = await client.byCode(a.link, settings.identifier);
    allowed();
    a.ticket = linked.id;
    a.code = a.link;
    return;
  }
  if (a.initialState !== settings.backlog.id || (a.cycle && a.targetState !== settings.todo.id))
    throw new PlaneError('Les états du projet ont changé. Vérifiez le paramétrage.');
  if (a.cycle) checkCycle(settings, a.cycle, a.due);
  if (!a.owner && !settings.unassigned && !a.attempted) throw new PlaneError('Le responsable par défaut du projet doit être désactivé pour créer sans affectation.');

  checkpoint('Contrôle MaelGard');
  await checks.protect(a.title);
  allowed();
  let ticket: Ticket;
  let fresh = false;
  if (a.ticket) {
    checkpoint('Vérification du ticket');
    ticket = await client.get(a.ticket);
  } else if (a.attempted) {
    checkpoint('Recherche de la création précédente');
    try { ticket = await client.byExternal(a.id); }
    catch (e) {
      if (e instanceof PlaneError && e.status === 404)
        throw new PlaneError('Création non confirmée. Vérifiez la référence ' + a.id + ' dans Plane. Aucune nouvelle création automatique.');
      throw e;
    }
  } else {
    a.attempted = true;
    checkpoint('Création dans le backlog');
    try {
      ticket = await client.create(a.id, a.title, settings.backlog.id, a.assignee ?? null, a.due);
      fresh = true;
    } catch (e) {
      // Un refus explicite prouve que le ticket n’a pas été créé.
      if (e instanceof PlaneError && [400, 401, 403, 404, 422, 429].includes(e.status)) a.attempted = false;
      throw e;
    }
  }
  if (a.ticket && ticket.id !== a.ticket) throw new PlaneError('Identifiant de ticket incompatible.');
  a.ticket = ticket.id;
  a.code = settings.identifier + '-' + ticket.sequence_id;
  checkpoint('Contrôle du ticket ' + a.code);
  allowed();
  const assign = a.assignOnPlan && !ticket.assignees.length && a.assignee;
  verify(ticket, assign ? { ...a, assignee: null } : a);
  if (!a.cycle) {
    if (fresh) ticket = await client.get(ticket.id);
    verify(ticket, a);
    if (ticket.cycle || ticket.cycle_id) throw new PlaneError('Un cycle est déjà défini dans Plane.');
    return;
  }

  const target = a.cycle;
  if ((ticket.cycle_id || ticket.cycle) && (ticket.cycle_id ?? ticket.cycle) !== target)
    throw new PlaneError('Le ticket est déjà dans un autre cycle. Déplacement refusé.');
  const needsCycle = fresh || !await client.belongs(ticket, target);
  if (needsCycle) {
    if (ticket.state !== a.initialState) throw new PlaneError('Le ticket a changé d’état hors de ce cycle.');
    // En v1 le détail ne contient pas toujours le cycle. Pour une reprise,
    // empêcher que POST cycle-issues ne déplace un ticket replanifié par un humain.
    if (!fresh && ticket.cycle === undefined && ticket.cycle_id === undefined) {
      const others = settings.cycles.filter(c => c.id !== target);
      if (others.length > 30) throw new PlaneError('Vérification des cycles trop longue. Rattachez le ticket dans Plane puis reprenez.');
      for (const other of others) {
        if (await client.belongs(ticket, other.id)) throw new PlaneError('Le ticket appartient déjà à un autre cycle.');
      }
    }
  }
  if (assign) {
    if (ticket.state !== a.initialState) throw new PlaneError('Le travail a déjà changé d’état dans Plane.');
    allowed();
    checkpoint('Attribution du ticket du backlog');
    await client.assign(ticket.id, assign);
    ticket = await client.get(ticket.id);
    verify(ticket, a);
  }
  if (needsCycle) {
    allowed();
    checkpoint('Rattachement au cycle');
    await client.attach(ticket.id, target);
    ticket = await client.get(ticket.id);
    verify(ticket, a);
  }
  if (!await client.belongs(ticket, target)) throw new PlaneError('Cycle non confirmé. Reprenez la planification.');
  if (ticket.state !== a.targetState) {
    allowed();
    checkpoint('Passage à « À faire »');
    await client.changeState(ticket.id, settings.todo.id);
  }
  const last = await client.get(ticket.id);
  verify(last, a);
  if (last.state !== settings.todo.id || !await client.belongs(last, target))
    throw new PlaneError('État ou cycle non confirmé. Actualisez dans Plane puis reprenez.');
}

export class PlaneWorker {
  private running = false;
  private stopped = false;
  constructor(private readonly db: DB, private readonly client: PlaneClient, private readonly checks: Checks,
    private readonly track: (task: Promise<unknown>) => void) {}

  stop() { this.stopped = true; }
  start() {
    if (this.running || this.stopped) return;
    this.running = true;
    this.track(this.drain().catch(() => {
      console.error('[plane] Publication interrompue. Vérifiez la base du salon.');
    }).finally(() => { this.running = false; }));
  }

  private async drain() {
    const store = this.db.plane;
    while (!this.stopped) {
      const r = store.pending().flatMap(id => {
        try { return [store.get(id, this.client.scope)]; } catch { return []; }
      })[0];
      if (!r) break;
      let settings: Settings | undefined;
      let pause: PlaneError | undefined;
      for (const a of r.actions.filter(row => row.status === 'queued')) {
        if (this.stopped) return;
        try {
          if (pause) throw pause;
          if (!a.actor || !this.checks.allowed(r.callId, a.actor)) throw new PlaneError('Accès à la publication révoqué.', 403);
          settings ??= await this.client.settings();
          await publish(this.db, this.client, r, a, this.checks, settings);
          a.status = 'done';
          a.verifiedAt = Date.now();
          a.step = a.destination === 'link' ? 'Ticket relié' : a.cycle ? 'À faire' : 'Backlog';
        } catch (e) {
          const err = e instanceof PlaneError ? e : new PlaneError('Vérification impossible. Consultez le ticket avant de reprendre.');
          a.status = 'error';
          a.error = err.message;
          if (err.wait) a.retryAfter = Date.now() + err.wait;
          if (err.status === 429 || err.status === 401 || (!settings && err.status >= 500)) pause = err;
        }
        this.db.transaction(() => store.save(r, a.batchId));
        this.checks.notify(r.callId);
      }
    }
  }
}
