import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { DB } from '../db.js';
import { meetingLocalTime } from '../agenda-time.js';
import { SecurityBlocked } from '../security/ai-guard.js';
import { formatContext } from '../llm/commands.js';
import { generateMiniApp } from './generate.js';
import { MiniAppError, MINIAPP_LIMITS, normalizeDefinition } from './schema.js';
import { PAGE_CSP, renderPage } from './render.js';
import type { MiniAppRow } from './store.js';

interface Dependencies { db: DB; config: Config; roomId: number; publish: (app: MiniAppRow) => void; changed: (id: string) => void; members: () => { id: number }[]; track: (task: Promise<unknown>) => void; announce: (text: string) => void }
const ttl = z.number().int().min(1).max(MINIAPP_LIMITS.maxTtlHours);
const sendError = (res: Response, error: unknown) => {
  const status = error instanceof MiniAppError ? error.statusCode : error instanceof SecurityBlocked ? 403 : 500;
  if (status === 429) res.setHeader('Retry-After', '30');
  res.status(status).json({ error: error instanceof MiniAppError || error instanceof SecurityBlocked ? error.message : 'Impossible de traiter cette mini-app.' });
};

export function mountMiniApps(router: Router, deps: Dependencies): void {
  const { db, config, roomId } = deps; const { store } = config.miniApps!;
  const viewer = (req: Request) => req.user!.id;
  const moderator = (req: Request) => req.user?.role === 'admin' || req.user?.role === 'superadmin';
  const managed = (req: Request) => {
    const app = store.available(roomId, String(req.params.id));
    if (app.creator_id !== viewer(req) && !moderator(req)) throw new MiniAppError(403, 'Seul le créateur ou un administrateur du salon peut gérer cette mini-app.');
    return app;
  };
  const detail = (req: Request) => store.detail(roomId, String(req.params.id), viewer(req), moderator(req));
  router.use('/api/mini-apps', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });

  router.get('/api/mini-apps', (_req, res) => {
    try { res.json({ apps: store.list(roomId), limits: MINIAPP_LIMITS, defaultTtlHours: config.MINIAPP_TTL_HOURS }); } catch (error) { sendError(res, error); }
  });

  router.post('/api/mini-apps/generate', async (req, res) => {
    try {
      const body = z.object({ prompt: z.string().trim().min(1).max(4000), ttlHours: ttl.optional() }).strict().safeParse(req.body);
      if (!body.success) throw new MiniAppError(400, 'Décrire l’app en 4 000 caractères maximum et choisir une durée de 1 heure à 30 jours.');
      const context = formatContext(db.listMessagesJoined(12).reverse());
      const task = generateMiniApp({ db, config, roomId, userId: viewer(req) }, body.data.prompt, context, '', body.data.ttlHours);
      deps.track(task);
      const result = await task;
      if ('question' in result) { res.json(result); return; }
      deps.publish(result.app); res.status(201).json({ app: store.summary(result.app) });
    } catch (error) { sendError(res, error); }
  });

  router.post('/api/mini-apps', (req, res) => {
    try {
      const body = z.object({ definition: z.unknown(), ttlHours: ttl.optional() }).strict().safeParse(req.body);
      if (!body.success) throw new MiniAppError(400, 'Définition et durée invalides.');
      const spec = normalizeDefinition(body.data.definition);
      const release = config.fileResources!.reserve(Buffer.byteLength(JSON.stringify(spec)) * 4 + 65536);
      try {
        const app = store.create(roomId, viewer(req), spec, body.data.ttlHours ?? config.MINIAPP_TTL_HOURS);
        deps.publish(app); res.status(201).json({ app: store.summary(app) });
      } finally { release(); }
    } catch (error) { sendError(res, error); }
  });

  router.get('/api/mini-apps/:id', (req, res) => { try { res.json(detail(req)); } catch (error) { sendError(res, error); } });
  router.get('/api/mini-apps/:id/page', (req, res) => {
    try {
      const data = detail(req);
      if (data.spec.kind !== 'site') throw new MiniAppError(400, 'Cette mini-app est un formulaire, pas un site statique.');
      res.setHeader('Content-Security-Policy', PAGE_CSP + "; frame-ancestors 'self'; sandbox allow-popups allow-popups-to-escape-sandbox");
      res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.type('html').send(renderPage(data.spec));
    } catch (error) { sendError(res, error); }
  });
  router.put('/api/mini-apps/:id/response', (req, res) => {
    try {
      const body = z.object({ answers: z.unknown() }).strict().safeParse(req.body);
      if (!body.success) throw new MiniAppError(400, 'Réponses invalides.');
      const release = config.fileResources!.reserve(Buffer.byteLength(JSON.stringify(body.data.answers ?? null)) * 4 + 65536);
      try { const user = db.getUserById(viewer(req))!; store.submit(roomId, String(req.params.id), viewer(req), user.display_name ?? user.name, body.data.answers); }
      finally { release(); }
      deps.changed(String(req.params.id)); res.json(detail(req));
    } catch (error) { sendError(res, error); }
  });
  router.post('/api/mini-apps/:id/close', (req, res) => {
    try {
      const app = managed(req); const body = z.object({ slotId: z.string().max(32).optional() }).strict().safeParse(req.body ?? {});
      if (!body.success) throw new MiniAppError(400, 'Créneau invalide.');
      store.close(roomId, app.id, body.data.slotId);
      const data = detail(req);
      const slot = data.spec.slots?.find((s) => s.id === body.data.slotId);
      if (slot) deps.announce(`📅 Créneau retenu pour « ${app.title} » : ${meetingLocalTime(slot.startsAt, data.spec.timeZone!).replace('T', ' ')} (${data.spec.timeZone}), ${slot.durationMinutes} min. Préparez l’appel dans l’agenda depuis la mini-app pour confirmer les participants.`);
      deps.changed(app.id); res.json(data);
    } catch (error) { sendError(res, error); }
  });
  router.post('/api/mini-apps/:id/renew', (req, res) => {
    try {
      const app = managed(req); const body = z.object({ ttlHours: ttl }).strict().safeParse(req.body);
      if (!body.success) throw new MiniAppError(400, 'Durée comprise entre 1 heure et 30 jours requise.');
      store.renew(roomId, app.id, body.data.ttlHours); deps.changed(app.id); res.json(detail(req));
    } catch (error) { sendError(res, error); }
  });
  router.delete('/api/mini-apps/:id', (req, res) => {
    try { const app = managed(req); store.delete(roomId, app.id); deps.changed(app.id); res.status(204).end(); } catch (error) { sendError(res, error); }
  });
  router.get('/api/mini-apps/:id/export', (req, res) => {
    try {
      const app = managed(req); const data = detail(req);
      const fields = data.spec.kind === 'availability' ? data.spec.slots!.map((s) => ({ id: s.id, label: meetingLocalTime(s.startsAt, data.spec.timeZone!) })) : data.spec.questions ?? [];
      const cell = (v: unknown) => { const s = Array.isArray(v) ? v.join(' | ') : String(v ?? ''); return '"' + (/^[\s]*[=+@-]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"'; };
      const rows = [['Participant', 'Réponse à', ...fields.map((f) => f.label)], ...data.results.responses.map((r) => [r.name, new Date(r.updatedAt).toISOString(), ...fields.map((f) => r.answers[f.id])])];
      res.setHeader('Content-Disposition', 'attachment; filename="mini-app-responses.csv"');
      res.type('text/csv; charset=utf-8').send('\uFEFF' + rows.map((r) => r.map(cell).join(';')).join('\r\n'));
    } catch (error) { sendError(res, error); }
  });
  router.get('/api/mini-apps/:id/agenda-draft', (req, res) => {
    try {
      const app = managed(req); const data = detail(req); const slot = data.spec.slots?.find((s) => s.id === data.results.selectedSlot);
      if (!slot) throw new MiniAppError(409, 'Choisir et retenir un créneau avant de préparer l’appel.');
      const members = new Set(deps.members().map((m) => m.id));
      const participantIds = data.results.responses.filter((r) => r.answers[slot.id] === 'yes' && members.has(r.userId)).map((r) => r.userId);
      // Le panneau Agenda attend le fuseau du navigateur ; une date ISO permet
      // au client de convertir l'instant sans décaler le créneau choisi.
      res.json({ title: app.title, agenda: 'Créneau retenu dans le sondage de disponibilités : ' + app.title, startsAt: slot.startsAt,
        timeZone: data.spec.timeZone, durationMinutes: slot.durationMinutes, participantIds });
    } catch (error) { sendError(res, error); }
  });
}
