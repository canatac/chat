import type { Express, Request, Response, RequestHandler, ErrorRequestHandler } from 'express';
import { z } from 'zod';
import type { RoomDirectory } from '../rooms.js';
import type { FileResources } from '../documents/resources.js';
import { DocumentError } from '../documents/limits.js';
import { IntegrationError, INTEGRATION_LIMITS, digest, type TokenRow } from './store.js';
import { notificationEvent } from '../calendar/schema.js';

const ids = z.array(z.number().int().positive().safe()).min(1).max(INTEGRATION_LIMITS.recipients).refine((value) => new Set(value).size === value.length, 'Destinataires en double');
const notification = z.object({ title: z.string().trim().min(1).max(160), message: z.string().trim().min(1).max(4000), recipients: z.union([z.literal('all'), ids]),
  calendarEvents: z.array(notificationEvent).min(1).max(6).optional(),
  url: z.string().max(2000).url().refine((value) => { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; }).optional() }).strict();
export type NotificationRequest = z.infer<typeof notification>;
interface Delivery { messageId: number; notifiedUsers: number; replayed: boolean }
interface Dependencies { directory: RoomDirectory; resources: FileResources; auth: RequestHandler; manageRoom: RequestHandler;
  send: (roomId: number, token: TokenRow, body: NotificationRequest, key: string | undefined, hash: string) => Delivery }
function error(res: Response, cause: unknown): void {
  const known = cause instanceof IntegrationError || cause instanceof DocumentError;
  if (cause instanceof IntegrationError && cause.retryAfter) res.setHeader('Retry-After', cause.retryAfter);
  if (cause instanceof IntegrationError && cause.statusCode === 401) res.setHeader('WWW-Authenticate', 'Bearer');
  res.status(known ? cause.statusCode : 500).json({ error: known ? cause.message : 'Impossible de traiter cette notification.' });
}
export function mountIntegrationApi(app: Express, deps: Dependencies): void {
  const { directory, resources, auth, manageRoom } = deps;
  app.use('/api/v1', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.get('/api/rooms/:roomId/api-tokens', auth, manageRoom, (req, res) => {
    res.json({ tokens: directory.integrations.list(Number(req.params.roomId)), limits: INTEGRATION_LIMITS });
  });
  app.post('/api/rooms/:roomId/api-tokens', auth, manageRoom, (req, res) => {
    try {
      const body = z.object({ name: z.string().trim().min(1).max(80), expiresInDays: z.number().int().min(1).max(365).default(90) }).strict().safeParse(req.body);
      if (!body.success) throw new IntegrationError(400, 'Indiquer un nom de 1 à 80 caractères et une validité de 1 à 365 jours.');
      if (directory.getRoom(Number(req.params.roomId))?.archived_at !== null) throw new IntegrationError(403, 'Ce salon est archivé.');
      const release = resources.reserve(65536);
      try { res.status(201).json(directory.integrations.create(Number(req.params.roomId), req.user!.id, body.data.name, body.data.expiresInDays)); } finally { release(); }
    } catch (cause) { error(res, cause); }
  });
  app.delete('/api/rooms/:roomId/api-tokens/:tokenId', auth, manageRoom, (req, res) => {
    try { directory.integrations.revoke(Number(req.params.roomId), String(req.params.tokenId)); res.status(204).end(); } catch (cause) { error(res, cause); }
  });

  function authorize(req: Request): TokenRow {
    const raw = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') ?? '')?.[1] ?? '';
    const token = directory.integrations.authenticate(raw);
    if (token.room_id !== Number(req.params.roomId)) throw new IntegrationError(403, 'Ce token ne permet pas l’accès à ce salon.');
    const creator = directory.getAccount(token.created_by);
    if (!creator || creator.removed_at !== null || !['admin', 'superadmin'].includes(directory.role(creator)) || !directory.accessRoom(creator, token.room_id)) throw new IntegrationError(403, 'Le salon ou le compte administrateur de ce token n’est plus actif.');
    directory.integrations.consume(token); return token;
  }
  app.get('/api/v1/rooms/:roomId/members', (req, res) => {
    try { const token = authorize(req); res.json({ roomId: token.room_id, members: directory.listMembers(token.room_id).map((member) => ({ id: member.id, name: member.alias })) }); }
    catch (cause) { error(res, cause); }
  });
  app.post('/api/v1/rooms/:roomId/notifications', (req, res) => {
    try {
      const token = authorize(req);
      if (Buffer.byteLength(JSON.stringify(req.body ?? {})) > INTEGRATION_LIMITS.bodyBytes) throw new IntegrationError(413, 'Notification limitée à 16 Kio.');
      const body = notification.safeParse(req.body);
      if (!body.success) throw new IntegrationError(400, 'Indiquer title, message et recipients ("all" ou 1 à 100 identifiants distincts du salon). URL HTTP(S) et 1 à 6 calendarEvents valides facultatifs.');
      const key = req.get('Idempotency-Key');
      if (key !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) throw new IntegrationError(400, 'Idempotency-Key doit contenir 1 à 128 caractères ASCII : lettres, chiffres, point, tiret, deux-points ou soulignement.');
      const normalized = { ...body.data, recipients: Array.isArray(body.data.recipients) ? [...body.data.recipients].sort((a, b) => a - b) : body.data.recipients };
      const canonical: unknown[] = [normalized.title, normalized.message, normalized.recipients, normalized.url ?? null];
      if (normalized.calendarEvents) canonical.push(normalized.calendarEvents);
      const hash = digest(JSON.stringify(canonical));
      const sent = deps.send(token.room_id, token, normalized, key, hash);
      res.status(sent.replayed ? 200 : 201).json({ roomId: token.room_id, ...sent });
    } catch (cause) { error(res, cause); }
  });
  const invalidJson: ErrorRequestHandler = (cause, _req, res, next) => {
    if (cause instanceof SyntaxError) { res.status(400).json({ error: 'JSON invalide.' }); return; }
    if (cause && cause.type === 'entity.too.large') { res.status(413).json({ error: 'Corps de requête trop volumineux.' }); return; }
    next(cause);
  };
  app.use('/api/v1', invalidJson);
}
