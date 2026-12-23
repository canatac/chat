import { mountPlane } from './plane/routes.js';
import express from 'express';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { canEnterMeeting, mountAgenda } from './agenda.js';
import type { MeetingRow } from './agenda-store.js';
import { hashPassword } from './auth.js';
import type { Config } from './config.js';
import { DB, type CallRow, type RecordingRow, type FileEventListRow, type FileListRow, type FileRow, type FolderRow, type MentionNotificationRow, type MessageRow, type UserRow } from './db.js';
import { MoveConflicts, moveDecision, planDocumentMove } from './document-moves.js';
import { HttpError } from './llm/derive.js';
import { callRequest, callSource, canTranscribe, type CallRequest } from './recordings/requests.js';
import { RecordingProcessor, processingError } from './recordings/processing.js';
import { recoverTranscript } from './recordings/recovered-copy.js';
import { FileNotices } from './file-notices.js';
import { handleCommand } from './llm/run.js';
import { parseCommand, supportsDocuments } from './llm/commands.js';
import { restoreDocumentIssue, type DocumentIssue } from './documents/issues.js';
import { DocumentQueue } from './documents/queue.js';
import { FileResources } from './documents/resources.js';
import { DOCUMENT_LIMITS, DocumentError, MiB } from './documents/limits.js';
import { pricesFor } from './llm/pricing.js';
import { isAudioMime, sttConfigured } from './llm/stt.js';
import { mentionHints, mentionRecipients, positiveId, resolveMentions, type Mention } from './mentions.js';
import type { MessageReceipt } from './message-receipts.js';
import { mountRoomAdmin, parseRoomId, publicAccount } from './room-admin.js';
import { LEGACY_ROOM_ID, RoomDirectory, type Account } from './rooms.js';
import { AIGuard, type AnalyzerFactory } from './security/ai-guard.js';
import { mountSecurity } from './security/routes.js';
import { MediaTasks } from './recordings/media-tasks.js';
import { ServerRecorder } from './recordings/server-recorder.js';
import { RecordingSegments, RECORDING_SEGMENT_BYTES } from './recordings/segments.js';
import { editNotes, editSchema, readNotes, references } from './recordings/live.js';
import { CallAssistant } from './recordings/assistant.js';
import { MiniAppGeneration, type MiniAppRow, type MiniAppSummary } from './miniapps/store.js';
import { generateMiniApp } from './miniapps/generate.js';
import { mountMiniApps } from './miniapps/routes.js';
import { ZipSiteImporter } from './miniapps/zip-import.js';
import { ZipSitePreview } from './miniapps/zip-preview.js';
import { mountIntegrationApi, type NotificationRequest } from './integrations/routes.js';
import { IntegrationError, INTEGRATION_LIMITS, type TokenRow } from './integrations/store.js';
import { mountNotificationCalendar } from './calendar/routes.js';
import { looksDated } from './calendar/dates.js';
import { formatContext } from './llm/commands.js';

export interface PublicUser {
  id: number;
  name: string;
  isBot: boolean;
}

export interface PublicFile {
  id: number;
  name: string;
  size: number;
  mime: string;
  createdAt: string;
  updatedAt: string | null;
  callId: number | null;
  artifact: FileRow['meeting_artifact'];
  sourceFileId: number | null;
  folderId: number | null;
  analysis: { status: FileRow['document_status']; error: string | null; issue: DocumentIssue | null };
}

export interface PublicFolder {
  id: number;
  name: string;
  parentId: number | null;
  createdAt: string;
  updatedAt: string | null;
  createdBy: PublicUser;
}

export interface PublicFileEvent {
  id: number;
  fileId: number | null;
  folderId: number | null;
  action: string;
  detail: string;
  createdAt: string;
  user: PublicUser;
}

export interface SerializedMessage {
  calendarSuggested?: boolean;
  id: number;
  content: string;
  createdAt: string;
  user: PublicUser;
  files: PublicFile[];
  mentions: Mention[];
  apps: MiniAppSummary[];
}

export function toPublicUser(u: UserRow): PublicUser {
  return { id: u.id, name: u.display_name ?? u.name, isBot: u.is_bot === 1 };
}

export function toPublicFile(f: FileRow): PublicFile {
  return {
    id: f.id,
    name: f.name,
    size: f.size,
    mime: f.mime,
    createdAt: new Date(f.created_at).toISOString(),
    updatedAt: f.updated_at ? new Date(f.updated_at).toISOString() : null,
    callId: f.call_id,
    artifact: f.meeting_artifact,
    sourceFileId: f.source_file_id,
    folderId: f.folder_id ?? null,
    analysis: { status: f.document_status, error: f.document_error, issue: f.document_status === 'blocked' ? restoreDocumentIssue(f.document_issue, f.document_error) : null },
  };
}

export function serializeMessage(db: DB, row: MessageRow, apps: MiniAppSummary[] = []): SerializedMessage {
  const user = db.getUserById(row.user_id) as UserRow;
  return {
    id: row.id,
    apps,
    content: row.content,
    calendarSuggested: user.is_bot === 1 && row.content.startsWith('🔔 ') &&
      (!!db.calendar.metadata(row.id)?.events.length || looksDated(row.content)) || undefined,
    createdAt: new Date(row.created_at).toISOString(),
    user: toPublicUser(user),
    files: db.listFilesByMessage(row.id).map(toPublicFile),
    mentions: JSON.parse(row.mentions) as Mention[],
  };
}

function messagePreview(content: string): string {
  const text = Array.from(content.replace(/\s+/g, ' ').trim());
  return text.length > 180 ? text.slice(0, 179).join('') + '…' : text.join('');
}

function publicNotification(row: MentionNotificationRow) {
  return {
    id: row.id,
    messageId: row.message_id,
    kind: row.kind,
    senderName: row.sender_name,
    preview: messagePreview(row.content),
    createdAt: new Date(row.created_at).toISOString(),
    readAt: row.read_at === null ? null : new Date(row.read_at).toISOString(),
  };
}

export interface CallRecording {
  mode: 'server' | 'browser';
  microphones?: number[];
  microphoneLimit?: number;
  segmentSeconds: number;
  id: string;
  startedBy: PublicUser;
  startedAt: number;
}

export interface CallInfo {
  id: number;
  title: string;
  meetingId: number | null;
  startedBy: PublicUser;
  participants: PublicUser[];
  active: boolean;
  recording: CallRecording | null;
  assistantEnabled: boolean;
}

export interface ServerContext {
  config: Config;
  db: DB;
  broadcast: (payload: unknown) => void;
  server: http.Server;
  onlineUserIds: () => number[];
  close: () => Promise<void>;
}

function createRoomRuntime(config: Config, dataDir: string, db: DB, roomId: number, directory: RoomDirectory, analyzer?: AnalyzerFactory) {
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  db.agenda.endInterruptedCalls();

  const app = express.Router();
  function serializeRoomMessage(db: DB, row: MessageRow, viewerId?: number): SerializedMessage {
    const message = serializeMessage(db, row, config.miniApps?.store.forMessage(roomId, row.id) ?? []);
    return viewerId === undefined ? message : messageForViewer(message, viewerId);
  }
  // Le message conserve le lien vers le rapport, sans dupliquer son texte dans
  // l’historique envoyé au LLM. Résoudre le contenu avec les droits du lecteur.
  const reportLabel = 'Compte rendu de la réunion.';
  function messageForViewer(message: SerializedMessage, userId: number): SerializedMessage {
    if (!message.user.isBot || message.files.length !== 1) return message;
    const file = message.files[0];
    if (file.artifact !== 'report' && file.artifact !== 'transcript') return message;
    if (file.callId !== null && !mayReadCall(db.getCallById(file.callId), userId)) {
      return { ...message, content: 'Document réservé aux participants de la réunion.', files: [] };
    }
    if (file.artifact === 'report' && message.content === reportLabel) {
      return { ...message, content: db.documentText(file.id) ?? reportLabel };
    }
    return message;
  }

  function miniAppsChanged(id: string): void {
    broadcast({ type: 'miniAppsChanged', appId: id });
  }
  function publishMiniApp(app: MiniAppRow): void {
    const row = db.insertMessage(db.getBot().id, `🧩 ${app.title}\nMini-app temporaire du salon, disponible jusqu’au ${new Date(app.expires_at).toLocaleString('fr-FR', { timeZone: config.MINIAPP_TIME_ZONE })}. Ouvrez la carte pour l’utiliser et partager son lien.`);
    config.miniApps!.store.attachMessage(roomId, app.id, row.id);
    broadcast({ type: 'message', message: serializeRoomMessage(db, row) });
    miniAppsChanged(app.id);
  }

  const clients = new Set<WebSocket>();

  const online = new Map<number, Set<WebSocket>>();
  const guard = new AIGuard(db.security, notifyUser, analyzer, (userId) => {
    const account = directory.getAccount(userId);
    return Boolean(account && directory.accessRoom(account, roomId));
  });
  config = { ...config, planeReports: config.PLANE_ROOM_ID === String(roomId),
    reviewAI: (messages, userId) => guard.protect(messages, userId) };
  mountSecurity(app, db.security, guard, () => broadcast({ type: 'securityPolicyChanged' }), (userId) => notifyUser(userId, { type: 'securityMaskingChanged' }));
  const typing = new Map<WebSocket, { user: PublicUser; timer: NodeJS.Timeout }>();
  const commandTasks = new Set<Promise<void>>();
  let assistantRequests = 0;

  function conversationActivity() {
    const people = new Map([...typing.values()].map(({ user }) => [user.id, user]));
    return { type: 'conversationActivity', typing: [...people.values()], assistantResponding: assistantRequests > 0 };
  }

  function setTyping(ws: WebSocket, user: PublicUser, active: boolean): void {
    const current = typing.get(ws);
    if (current) clearTimeout(current.timer);
    if (active) {
      const timer = setTimeout(() => setTyping(ws, user, false), 5500);
      timer.unref();
      typing.set(ws, { user, timer });
    } else {
      typing.delete(ws);
    }
    if (Boolean(current) !== active) broadcast(conversationActivity());
  }

  function stopTyping(ws: WebSocket): void {
    const current = typing.get(ws);
    if (current) setTyping(ws, current.user, false);
  }

  function assistantActivity(active: boolean): void {
    const wasResponding = assistantRequests > 0;
    assistantRequests += active ? 1 : -1;
    if (wasResponding !== (assistantRequests > 0)) broadcast(conversationActivity());
  }

  function onlineUserIds(): number[] {
    return [...online.keys()];
  }

  let recorder: ServerRecorder | undefined;
  const disconnectTimers = new Map<number, NodeJS.Timeout>();
  function clearDisconnect(userId: number) {
    clearTimeout(disconnectTimers.get(userId));
    disconnectTimers.delete(userId);
  }
  let activeCall: { row: CallRow; participants: Set<number>; recording: { id: string; startedBy: number; startedAt: number } | null } | null = null;

  function serializeCall(): CallInfo | null {
    if (!activeCall) return null;
    const startedBy = db.getUserById(activeCall.row.started_by) as UserRow;
    return {
      id: activeCall.row.id,
      title: activeCall.row.title,
      meetingId: activeCall.row.meeting_id,
      startedBy: toPublicUser(startedBy),
      participants: [...activeCall.participants].map((id) => toPublicUser(db.getUserById(id) as UserRow)),
      active: true,
      assistantEnabled: Boolean(db.recordingSegments.assistance(activeCall.row.id)?.enabled),
      recording: activeCall.recording
        ? {
            id: activeCall.recording.id,
            mode: recorder ? 'server' : 'browser',
            microphones: recorder?.microphones,
            microphoneLimit: recorder?.limit,
            segmentSeconds: recorder?.segmentSeconds ?? (sttConfigured(config) ? config.CALL_SEGMENT_SECONDS : 60),
            startedBy: toPublicUser(db.getUserById(activeCall.recording.startedBy) as UserRow),
            startedAt: activeCall.recording.startedAt,
          }
        : null,
    };
  }

  let liveRecording: string | undefined;
  function broadcastCall(): void {
    const previous = liveRecording;
    liveRecording = activeCall?.recording?.id;
    if (previous && previous !== liveRecording && !finalizingTakes.has(previous)
      && !db.recordingSegments.serverTake(previous)) fileNotices.wait(previous);
    broadcast({ type: 'call', call: serializeCall() });
  }

  function broadcast(payload: unknown): void {
    const data = JSON.stringify(payload);
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  }

  function notifyUser(userId: number, payload: unknown): void {
    const sockets = online.get(userId);
    if (!sockets) return;
    const data = JSON.stringify(payload);
    for (const socket of sockets) {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    }
  }

  function notifyMeetingInvite(meeting: MeetingRow, userId: number): void {
    if (activeCall?.row.meeting_id === meeting.id) {
      notifyUser(userId, { type: 'agendaInvitation', meeting: { id: meeting.id, title: meeting.title } });
    }
  }

  function activateContact(invitationId: number, account: Account): void {
    const meetings = db.transaction(() => {
      if (account.removed_at !== null) {
        db.agenda.discardContactInvitation(invitationId);
        return [];
      }
      db.ensureActor(account);
      return db.agenda.acceptContact(invitationId, account.id, activeCall?.row.meeting_id ?? null);
    });
    for (const meeting of meetings) notifyMeetingInvite(meeting, account.id);
    if (meetings.length) broadcast({ type: 'agendaChanged' });
  }

  function dropCallParticipant(userId: number, removed = false): void {
    if (!activeCall?.participants.delete(userId)) return;
    if (removed) notifyUser(userId, { type: 'callParticipantRemoved', callId: activeCall.row.id });
    clearDisconnect(userId);
    if (recorder) recorder.detach(userId);
    else if (activeCall.recording?.startedBy === userId) activeCall.recording = null;
    if (activeCall.participants.size === 0) {
      stopServerRecording();
      db.endCall(activeCall.row.id);
      activeCall = null;
    }
    broadcastCall();
  }

  function broadcastPresence(): void {
    broadcast({ type: 'presence', online: onlineUserIds() });
  }

  function postBotMessage(text: string): void {
    const botRow = db.insertMessage(db.getBot().id, text);
    broadcast({ type: 'message', message: serializeRoomMessage(db, botRow) });
  }

  function toPublicFolder(r: FolderRow): PublicFolder {
    return {
      id: r.id,
      name: r.name,
      parentId: r.parent_id,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
      createdBy: toPublicUser(db.getUserById(r.created_by) as UserRow),
    };
  }

  function toPublicEvent(r: FileEventListRow): PublicFileEvent {
    return {
      id: r.id,
      fileId: r.file_id,
      folderId: r.folder_id,
      action: r.action,
      detail: r.detail,
      createdAt: new Date(r.created_at).toISOString(),
      user: toPublicUser(db.getUserById(r.user_id) as UserRow),
    };
  }

  function logDocEvent(userId: number, e: { fileId?: number | null; folderId?: number | null; action: string; detail?: string }): void {
    db.insertFileEvent({ fileId: e.fileId ?? null, folderId: e.folderId ?? null, action: e.action, detail: e.detail, userId });
  }

  function docsChanged(): void {
    broadcast({ type: 'docsChanged' });
  }

  function saveUserMessage(userId: number, content: string, hints: Mention[] = [], useMentions = true, fileIds: number[] = []) {
    const members = useMentions && content.includes('@') ? directory.listMembers(roomId) : [];
    const bot = db.getBot();
    const mentionable = [...members.filter((member) => member.alias.toLowerCase() !== 'assistant'), { id: bot.id, alias: 'assistant' }];
    const mentions = useMentions ? resolveMentions(content, mentionable, hints) : [];
    const row = db.insertMessage(userId, content, mentions);
    if (activeCall?.participants.has(userId) && userId !== bot.id) db.recordingSegments.linkMessage(activeCall.row.id, row.id, parseCommand(content) ? 'answer' : 'chat');
    db.attachDocuments(row.id, fileIds);
    const notifications = db.createMentionNotifications(row.id, mentionRecipients(userId, mentions.filter((mention) => mention.userId !== bot.id), members));
    return { row, notifications };
  }

  function publishUserMessage({ row, notifications }: ReturnType<typeof saveUserMessage>): SerializedMessage {
    const msg = serializeRoomMessage(db, row);
    if (msg.user.isBot && msg.files.length) {
      for (const id of online.keys()) notifyUser(id, { type: 'message', message: messageForViewer(msg, id) });
    } else {
      broadcast({ type: 'message', message: msg });
    }
    if (notifications.length) {
      const preview = messagePreview(msg.content);
      for (const { id, kind, recipientId } of notifications) {
        notifyUser(recipientId, {
          type: 'notificationsChanged',
          notification: { id, kind, messageId: msg.id, senderName: msg.user.name, preview, createdAt: msg.createdAt, readAt: null },
        });
      }
    }
    return msg;
  }

  function integrationNotification(token: TokenRow, body: NotificationRequest, key: string | undefined, hash: string) {
    const previous = key ? db.integrationDelivery(token.id, key, hash) : undefined;
    if (previous) return previous;
    const members = directory.listMembers(roomId);
    const requested = body.recipients === 'all' ? members.map(({ id }) => id) : body.recipients;
    if (!requested.length || requested.length > INTEGRATION_LIMITS.recipients) throw new IntegrationError(422, 'Choisir de 1 à 100 destinataires dans ce salon.');
    const selected = members.filter(({ id }) => requested.includes(id));
    if (selected.length !== requested.length) throw new IntegrationError(422, 'Un destinataire ne fait pas partie de ce salon. Aucune notification n’a été envoyée.');
    const text = `🔔 ${token.name}\n\n${body.title}\n\n${body.message}${body.url ? '\n\n' + body.url : ''}`;
    const release = config.fileResources!.reserve(Buffer.byteLength(text) * 4 + 65536);
    try {
      for (const account of selected) db.ensureActor(account);
      const recipients = new Map(selected.map(({ id }) => [id, body.recipients === 'all' ? 'room' as const : 'member' as const]));
      const sent = db.createIntegrationMessage(token.id, key, hash, text, recipients,
        { source: token.name, title: body.title, url: body.url, events: body.calendarEvents ?? [], timeZone: config.AGENDA_TIME_ZONE });
      if (sent.row && !sent.replayed) publishUserMessage({ row: sent.row, notifications: sent.notifications });
      return { messageId: sent.messageId, notifiedUsers: sent.notifiedUsers, replayed: sent.replayed };
    } finally { release(); }
  }

  function dispatchCommand(msg: SerializedMessage): void {
    const command = parseCommand(msg.content);
    if (command) {
      if (activeCall?.participants.has(msg.user.id)) {
        liveChanged(activeCall.row.id);
        if (activeCall.recording) trackTask(callAssistant.consider(activeCall.row.id));
      }
      const request = callRequest(command.arg, msg.files.length > 0);
      if (request) {
        trackTask(respondToCallRequest(msg, request));
        return;
      }
      const task = handleCommand(
        {
          db,
          config,
          uploadsDir,
          userId: msg.user.id,
          postBot: postBotMessage,
          // Une réponse dans le salon est publique. Ne pas y joindre le contexte d'une réunion sur invitation.
          liveCallId: activeCall?.row.meeting_id === null && activeCall.participants.has(msg.user.id) ? activeCall.row.id : undefined,
          createMiniApp: async (prompt, documents) => {
            const context = formatContext(db.listMessagesJoined(12, msg.id).reverse());
            const result = await generateMiniApp({ db, config, roomId, userId: msg.user.id }, prompt, context, documents);
            if ('question' in result) postBotMessage(result.question + '\n\nComplète la demande « @assistant Crée… » avec ces précisions pour lancer la création.');
            else publishMiniApp(result.app);
          },
          onResponseActivity: assistantActivity,
        },
        { id: msg.id, content: msg.content },
      );
      commandTasks.add(task);
      void task.finally(() => commandTasks.delete(task)).catch(() => {});
    }
  }

  function postMessage(userId: number, content: string, hints: Mention[] = [], fileIds: number[] = []): SerializedMessage {
    const publication = db.transaction(() => saveUserMessage(userId, content, hints, true, fileIds));
    const msg = publishUserMessage(publication);
    dispatchCommand(msg);
    return msg;
  }


  function publishArtifact(text: string, file: FileRow) {
    const publication = db.transaction(() => saveUserMessage(db.getBot().id, text, [], false, [file.id]));
    publishUserMessage(publication);
  }

  async function respondToCallRequest(msg: SerializedMessage, request: CallRequest) {
    assistantActivity(true);
    try {
      const { kind } = request;
      const selected = callSource(db, db.listFilesByMessage(msg.id), {
        request, timestamp: Date.parse(msg.createdAt), zone: config.AGENDA_TIME_ZONE,
        allowed: (call) => mayReadCall(call, msg.user.id),
        running: new Set(processor.active().map((job) => job.sourceId)),
      });
      let source: FileRow;
      if ('recordingId' in selected) {
        source = await recoverTranscript(selected, {
          db, config, uploadsDir, userId: msg.user.id,
          allowed: () => mayReadCall(db.getCallById(selected.callId), msg.user.id),
          running: () => processor.active().some((job) => job.sourceId === selected.id),
        });
        docsChanged();
      } else source = selected;
      if (!mayProcess(source, msg.user.id)) throw new HttpError(403, 'Cette réunion est réservée aux participants invités.');
      if (kind === 'transcript' && !canTranscribe(source)) {
        throw new HttpError(400, 'Pour transcrire une réunion, joignez un enregistrement audio.');
      }
      const result = kind === 'cr' ? await processor.derive(source, 'cr', msg.user.id)
        : source.meeting_artifact === 'transcript' ? source : await processor.transcribe(source, msg.user.id);
      if (kind === 'cr') await config.documents!.waitReady(db, result.id);
      if (!mayProcess(result, msg.user.id)) throw new HttpError(403, 'Cette réunion est réservée aux participants invités.');
      publishArtifact(kind === 'cr' ? reportLabel : 'Transcription de l’appel.', result);
    } catch (error) {
      postBotMessage(processingError(error).message);
    } finally { assistantActivity(false); }
  }

  async function processAudio(file: FileRow, automaticReport = false) {
    if (!sttConfigured(config)) {
      fileNotices.file(file, 'added', 'done');
      return;
    }
    let transcript: FileRow;
    try {
      transcript = await processor.transcribe(file, file.user_id, 'automatic');
    } catch (error) {
      postBotMessage('Transcription de « ' + file.name + ' » interrompue. ' + processingError(error).message);
      return;
    }
    if (!automaticReport || !file.call_id || !db.recordingSegments.assistance(file.call_id)?.enabled || !config.LLM_MODEL) return;
    try {
      const report = await processor.derive(transcript, 'cr', file.user_id);
      if (db.recordingSegments.assistance(file.call_id)?.enabled) {
        publishArtifact('📝 Compte rendu et actions à suivre de l’appel. Les propositions de l’IA restent à valider par les participants.', report);
      }
    } catch (error) {
      postBotMessage('La transcription de « ' + file.name + ' » est sauvegardée. Compte rendu indisponible. ' + processingError(error).message);
    }
  }

  const adminOnly: express.RequestHandler = (req, res, next) => {
    if (req.user?.role !== 'admin' && req.user?.role !== 'superadmin') {
      res.status(403).json({ error: 'Réservé aux administrateurs du salon' });
      return;
    }
    next();
  };

  app.get('/api/users', (req, res) => {
    const members = new Map(directory.listMembers(roomId).map((member) => [member.id, member]));
    const onlineIds = new Set(onlineUserIds());
    const viewer = res.locals.account as Account;
    for (const id of [...onlineIds, viewer.id]) {
      if (members.has(id)) continue;
      const visitor = directory.getAccount(id);
      if (visitor && directory.role(visitor) === 'superadmin') members.set(id, visitor);
    }
    res.json({
      users: [...members.values()].map((member) => ({
        ...publicAccount(directory, member),
        online: onlineIds.has(member.id),
        mentionable: member.room_id === roomId && member.removed_at === null,
      })),
    });
  });

  mountMiniApps(app, { db, config, roomId, publish: publishMiniApp, changed: miniAppsChanged, announce: postBotMessage, members: () => directory.listMembers(roomId), track: (task) => {
    const pending = task.then(() => {}); commandTasks.add(pending); void pending.finally(() => commandTasks.delete(pending)).catch(() => {});
  } });

  mountNotificationCalendar(app, db, config, () => broadcast({ type: 'agendaChanged' }));
  mountAgenda(app, {
    db, config, directory, roomId,
    activeMeeting: () => activeCall?.row.meeting_id ?? null,
    activeParticipants: (meetingId) => activeCall?.row.meeting_id === meetingId ? [...activeCall.participants] : [],
    removeFromCall: (meetingId, userId) => {
      if (activeCall?.row.meeting_id === meetingId) dropCallParticipant(userId, true);
    },
    invited: notifyMeetingInvite,
    changed: () => broadcast({ type: 'agendaChanged' }),
  });

  app.get('/api/calls/active', (req, res) => {
    res.json({ call: serializeCall() });
  });

  app.get('/api/rtc-config', (req, res) => {
    const iceServers: { urls: string | string[]; username?: string; credential?: string }[] = [
      { urls: 'stun:stun.l.google.com:19302' },
    ];
    if (config.TURN_URLS) {
      iceServers.push({
        urls: config.TURN_URLS.split(',').map((s) => s.trim()).filter(Boolean),
        username: config.TURN_USERNAME || undefined,
        credential: config.TURN_CREDENTIAL || undefined,
      });
    }
    res.json({ iceServers });
  });

  const callTitleSchema = z.object({ title: z.string().trim().max(120).optional(), meetingId: positiveId.optional() });
  const callJoinSchema = z.object({ callId: positiveId.optional(), meetingId: positiveId.optional() });
  const callActionSchema = callJoinSchema.pick({ callId: true });
  const isCurrentCall = (body: unknown) => {
    const parsed = callActionSchema.safeParse(body ?? {});
    return parsed.success && (parsed.data.callId === undefined || parsed.data.callId === activeCall?.row.id);
  };
  const canUseCall = (row: CallRow, req: express.Request) => row.meeting_id === null || canEnterMeeting(db, row.meeting_id, req.user?.id ?? -1, req.user?.role);

  app.post('/api/calls/start', (req, res) => {
    if (activeCall) {
      res.status(409).json({ error: 'Un appel est déjà en cours', call: serializeCall() });
      return;
    }
    const parsed = callTitleSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'Appel invalide.' }); return; }
    const { meetingId, title } = parsed.data;
    const meeting = meetingId === undefined ? undefined : db.agenda.get(meetingId);
    if (meetingId !== undefined && !meeting) { res.status(404).json({ error: 'Réunion introuvable' }); return; }
    if (meeting?.cancelled_at != null) { res.status(409).json({ error: 'Cette réunion a été annulée.' }); return; }
    const userId = req.user?.id ?? -1;
    if (meeting && !canEnterMeeting(db, meeting.id, userId, req.user?.role)) {
      res.status(403).json({ error: 'Cet appel est réservé aux participants invités.' }); return;
    }
    const row = db.startCall(userId, meeting?.title ?? title ?? '', meeting?.id ?? null);
    activeCall = { row, participants: new Set([userId]), recording: null };
    broadcastCall();
    for (const accountId of online.keys()) {
      if (accountId === userId) continue;
      const account = directory.getAccount(accountId);
      if (!account || (meeting && !canEnterMeeting(db, meeting.id, accountId, directory.role(account)))) continue;
      notifyUser(accountId, { type: 'callStarted', call: serializeCall() });
    }
    res.status(201).json({ call: serializeCall() });
  });

  app.post('/api/calls/join', (req, res) => {
    if (!activeCall) {
      res.status(404).json({ error: 'Aucun appel en cours' });
      return;
    }
    const parsed = callJoinSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'Appel invalide.' }); return; }
    const { callId, meetingId } = parsed.data;
    if ((callId !== undefined && activeCall.row.id !== callId) || (meetingId !== undefined && activeCall.row.meeting_id !== meetingId)) {
      res.status(409).json({ error: 'L’appel actif a changé.' }); return;
    }
    if (!canUseCall(activeCall.row, req)) { res.status(403).json({ error: 'Cet appel est réservé aux participants invités.' }); return; }
    const userId = req.user?.id ?? -1;
    db.agenda.attend(activeCall.row.id, userId);
    clearDisconnect(userId);
    activeCall.participants.add(userId);
    recorder?.expectMicrophone(userId);
    broadcastCall();
    res.json({ call: serializeCall() });
  });

  app.post('/api/calls/leave', (req, res) => {
    if (!activeCall) {
      res.status(404).json({ error: 'Aucun appel en cours' });
      return;
    }
    if (!isCurrentCall(req.body)) { res.status(409).json({ error: 'L’appel actif a changé.' }); return; }
    dropCallParticipant(req.user?.id ?? -1);
    res.json({ call: serializeCall() });
  });

  app.post('/api/calls/end', (req, res) => {
    if (!activeCall) {
      res.status(404).json({ error: 'Aucun appel en cours' });
      return;
    }
    if (!isCurrentCall(req.body)) { res.status(409).json({ error: 'L’appel actif a changé.' }); return; }
    if (!canUseCall(activeCall.row, req)) { res.status(403).json({ error: 'Cet appel est réservé aux participants invités.' }); return; }
    stopServerRecording();
    db.endCall(activeCall.row.id);
    activeCall = null;
    broadcastCall();
    res.json({ ok: true });
  });

  const listQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before: z.coerce.number().int().optional(),
  });

  app.get('/api/messages', (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Paramètres invalides' });
      return;
    }
    const rows = db.listMessages(parsed.data.limit, parsed.data.before);
    res.json({ messages: rows.reverse().map((r) => serializeRoomMessage(db, r, req.user!.id)) });
  });

  const receiptQuery = z.object({
    ids: z.string().max(1699).regex(/^\d+(,\d+)*$/)
      .transform((value) => value.split(',').map(Number)).pipe(z.array(positiveId).max(100)).optional(),
  });

  app.get('/api/messages/activity', (req, res) => {
    const parsed = receiptQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Identifiants de messages invalides' });
      return;
    }
    const userId = req.user!.id;
    res.json({ unread: db.receipts.unread(userId), receipts: db.receipts.summaries(parsed.data.ids ?? [], userId) });
  });

  const receiptInput = z.object({ receipts: z.array(z.object({ id: positiveId, read: z.boolean() }).strict()).min(1).max(100) }).strict();

  app.patch('/api/messages/activity', (req, res) => {
    const parsed = receiptInput.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Accusés de réception invalides' });
      return;
    }
    const userId = req.user!.id;
    const { changedIds, readChanged } = db.transaction(() => db.receipts.acknowledge(userId, parsed.data.receipts));
    const receiptsByAuthor = new Map<number, MessageReceipt[]>();
    for (const receipt of db.receipts.summaries(changedIds)) {
      if (!online.has(receipt.authorId)) continue;
      const receipts = receiptsByAuthor.get(receipt.authorId) ?? [];
      receipts.push(receipt);
      receiptsByAuthor.set(receipt.authorId, receipts);
    }
    for (const [authorId, receipts] of receiptsByAuthor) notifyUser(authorId, { type: 'messageReceipts', receipts });
    if (readChanged) notifyUser(userId, { type: 'unreadMessagesChanged' });
    res.status(204).end();
  });

  app.get('/api/messages/around/:id', (req, res) => {
    const id = positiveId.safeParse(Number(req.params.id));
    const row = id.success ? db.getMessageById(id.data) : undefined;
    if (!row) {
      res.status(404).json({ error: 'Message introuvable' });
      return;
    }
    const side = 25;
    const older = db.listMessages(side + 1, row.id);
    const newer = db.listMessagesAfter(side + 1, row.id);
    const messages = [...older.slice(0, side).reverse(), row, ...newer.slice(0, side)];
    res.json({ messages: messages.map((item) => serializeRoomMessage(db, item, req.user!.id)), hasMore: older.length > side, hasNewer: newer.length > side });
  });

  const postSchema = z.object({
    content: z.string().trim().min(1).max(4000),
    mentions: mentionHints.optional(),
    fileIds: z.array(positiveId).max(4).optional(),
  });

  app.post('/api/messages', (req, res) => {
    const parsed = postSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'content requis (1-4000 caractères)' });
      return;
    }
    const fileIds = [...new Set(parsed.data.fileIds ?? [])];
    if (fileIds.some((id) => !db.getFileById(id))) {
      res.status(404).json({ error: 'Un document sélectionné est introuvable dans ce salon.' });
      return;
    }
    const cmd = parseCommand(parsed.data.content);
    if (fileIds.length && cmd && !supportsDocuments(cmd)) {
      res.status(400).json({ error: 'Adressez votre demande à @assistant avec le document joint.' });
      return;
    }
    res.status(201).json({ message: postMessage(req.user?.id ?? -1, parsed.data.content, parsed.data.mentions, fileIds) });
  });

  const notificationsQuery = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(30),
    before: z.coerce.number().pipe(positiveId).optional(),
  });

  app.get('/api/notifications', (req, res) => {
    const parsed = notificationsQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Paramètres invalides' });
      return;
    }
    const userId = req.user?.id ?? -1;
    const { limit, before } = parsed.data;
    const rows = db.listMentionNotifications(userId, limit + 1, before);
    const page = rows.slice(0, limit);
    res.json({ notifications: page.map(publicNotification), unread: db.unreadMentions(userId), nextBefore: rows.length > limit ? page[page.length - 1].id : null });
  });

  app.get('/api/notifications/:id', (req, res) => {
    const id = positiveId.safeParse(Number(req.params.id));
    const row = id.success ? db.getMentionNotification(req.user?.id ?? -1, id.data) : undefined;
    if (!row) {
      res.status(404).json({ error: 'Notification introuvable' });
      return;
    }
    res.json({ notification: publicNotification(row) });
  });

  const notificationRead = z.union([z.object({ id: positiveId }).strict(), z.object({ through: positiveId }).strict()]);
  app.patch('/api/notifications/read', (req, res) => {
    const parsed = notificationRead.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Notification ou borne de lecture requise' });
      return;
    }
    const userId = req.user?.id ?? -1;
    if ('id' in parsed.data && !db.getMentionNotification(userId, parsed.data.id)) {
      res.status(404).json({ error: 'Notification introuvable' });
      return;
    }
    db.markMentionsRead(userId, parsed.data);
    notifyUser(userId, { type: 'notificationsChanged' });
    res.json({ unread: db.unreadMentions(userId) });
  });

  const audioMaxMb = Math.min(config.MAX_AUDIO_UPLOAD_MB, config.RECORDING_MAX_MB);
  const upload = config.fileResources!.upload(uploadsDir, config.MAX_UPLOAD_MB, { audioMaxMb, timeoutMs: 300_000 });

  function discardUploadedFile(file?: Express.Multer.File): void {
    if (!file) return;
    try {
      fs.rmSync(file.path, { force: true });
    } catch {
      // Le fichier peut avoir été retiré entre-temps.
    }
  }

  function uploadedName(file: Express.Multer.File): string {
    return Buffer.from(file.originalname, 'latin1').toString('utf8');
  }

  async function indexUploadedDocument(file: FileRow): Promise<void> {
    if (file.document_status === 'media') trackTask(processAudio(file));
    else {
      config.documents!.enqueue(db, file.id);
      fileNotices.document(db.getFileById(file.id)!);
    }
  }

  app.get('/api/documents/resources', (_req, res) => {
    res.json({
      limits: { uploadBytes: config.MAX_UPLOAD_MB * MiB, audioUploadBytes: audioMaxMb * MiB, recordingBytes: config.RECORDING_MAX_MB * MiB,
        linkBytes: config.MAX_LINK_FETCH_MB * MiB, storageBytes: config.fileResources!.maxBytes,
        documentBytes: DOCUMENT_LIMITS.fileBytes, pdfPages: DOCUMENT_LIMITS.pdfPages,
        textChars: DOCUMENT_LIMITS.textChars, imagePixels: DOCUMENT_LIMITS.imagePixels },
      usedBytes: config.fileResources!.usedBytes(), queue: config.documents!.stats(),
    });
  });

  app.get('/api/documents/service', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await config.documents!.serviceStatus());
  });

  app.post('/api/files/:id/analyze', (req, res) => {
    try {
      config.documents!.enqueue(db, Number(req.params.id));
      fileNotices.document(db.getFileById(Number(req.params.id))!);
      docsChanged();
      res.status(202).json({ file: toPublicFile(db.getFileById(Number(req.params.id))!) });
    } catch (error) {
      res.status(error instanceof DocumentError ? error.statusCode : 500).json({ error: error instanceof Error ? error.message : 'Analyse impossible.' });
    }
  });

  app.post('/api/files', upload, (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Champ "file" requis' });
      return;
    }
    const uploaded = req.file;
    let registered = false;
    try {
      const displayName = uploadedName(uploaded);
      const post = req.body.post !== 'false';
      const text = typeof req.body.message === 'string' ? req.body.message.trim().slice(0, 4000) : '';
      const cmd = parseCommand(text);
      if (post && cmd && !supportsDocuments(cmd)) {
        discardUploadedFile(uploaded);
        res.status(400).json({ error: 'Mentionner @assistant pour lui adresser le document joint.' });
        return;
      }
      let hints: Mention[] = [];
      if (post && text && typeof req.body.mentions === 'string') {
        try {
          const parsed = mentionHints.safeParse(JSON.parse(req.body.mentions));
          if (parsed.success) hints = parsed.data;
        } catch {
          // Le texte du message reste utilisable sans indication de sélection.
        }
      }
      const userId = req.user?.id ?? -1;
      let folderId: number | null = null;
      if (req.body.folderId !== undefined && req.body.folderId !== '' && req.body.folderId !== 'root') {
        folderId = Number(req.body.folderId);
        if (!Number.isInteger(folderId) || !db.getFolderById(folderId)) {
          discardUploadedFile(uploaded);
          res.status(400).json({ error: 'folderId invalide' });
          return;
        }
      }
      const { fileRow, publication } = db.transaction(() => {
        const publication = post ? saveUserMessage(userId, text || `📎 ${displayName}`, hints, Boolean(text)) : null;
        const fileRow = db.insertFile(userId, publication?.row.id ?? null, displayName, uploaded.mimetype || 'application/octet-stream', uploaded.size, uploaded.filename, null, folderId);
        logDocEvent(userId, { fileId: fileRow.id, folderId, action: 'file_created', detail: `« ${displayName} » déposé (${(uploaded.size / 1048576).toFixed(1)} Mo)` });
        return { fileRow, publication };
      });
      registered = true;
      docsChanged();
      void indexUploadedDocument(fileRow);
      const message = publication ? publishUserMessage(publication) : null;
      if (message) dispatchCommand(message);
      res.status(201).json({ file: toPublicFile(fileRow), message });
    } catch (err) {
      if (!registered) discardUploadedFile(uploaded);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur upload' });
    }
  });

  const fileIdField = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().positive().safe());
  const groupFilesSchema = z.object({ name: z.string().trim().min(1).max(120), targetId: fileIdField, sourceId: fileIdField.optional() });

  app.post('/api/files/group', upload, (req, res) => {
    const uploaded = req.file;
    const parsed = groupFilesSchema.safeParse(req.body);
    if (!parsed.success || Boolean(parsed.data.sourceId) === Boolean(uploaded)) {
      discardUploadedFile(uploaded);
      res.status(400).json({ error: 'Indiquez le nom du dossier et les deux fichiers à regrouper.' });
      return;
    }
    const { name, sourceId, targetId } = parsed.data;
    const userId = req.user?.id ?? -1;
    let result: { folder: FolderRow; imported: FileRow | null };
    try {
      result = db.transaction(() => {
        if (sourceId === targetId) throw new HttpError(400, 'Choisissez deux fichiers différents.');
        const target = db.getFileById(targetId);
        const source = sourceId === undefined ? undefined : db.getFileById(sourceId);
        if (!target || (sourceId !== undefined && !source)) throw new HttpError(404, 'Un des fichiers est introuvable.');
        const incomingName = uploaded ? uploadedName(uploaded) : '';
        const otherName = source?.name ?? incomingName;
        if (otherName.toLowerCase() === target.name.toLowerCase()) throw new HttpError(409, 'Les deux fichiers portent le même nom. Renommez-en un pour les regrouper.');
        if (db.folderExistsWithSiblingName(target.folder_id, name)) throw new HttpError(409, 'Un dossier porte déjà ce nom à cet endroit');

        const folder = db.createFolder(userId, name, target.folder_id);
        logDocEvent(userId, { folderId: folder.id, action: 'folder_created', detail: `Dossier « ${name} » créé par regroupement` });
        for (const file of source ? [target, source] : [target]) {
          db.moveFile(file.id, folder.id);
          logDocEvent(userId, { fileId: file.id, folderId: folder.id, action: 'file_moved', detail: `déplacé vers le dossier « ${name} »` });
        }
        const imported = uploaded
          ? db.insertFile(userId, null, incomingName, uploaded.mimetype || 'application/octet-stream', uploaded.size, uploaded.filename, null, folder.id)
          : null;
        if (imported) logDocEvent(userId, { fileId: imported.id, folderId: folder.id, action: 'file_created', detail: `« ${imported.name} » déposé` });
        return { folder, imported };
      });
    } catch (error) {
      discardUploadedFile(uploaded);
      res.status(error instanceof HttpError ? error.statusCode : 500).json({ error: error instanceof HttpError ? error.message : 'Impossible de regrouper les fichiers.' });
      return;
    }
    docsChanged();
    if (result.imported) void indexUploadedDocument(result.imported);
    res.status(201).json({ folder: toPublicFolder(result.folder) });
  });

  const timestamp = z.string().regex(/^-?\d+$/).transform(Number).pipe(z.number().int().safe());
  const byteThreshold = z.string().trim().min(1).pipe(z.coerce.number().min(0).max(Number.MAX_SAFE_INTEGER));
  const filesQuerySchema = z.object({
    select: z.literal('all').optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before: z.coerce.number().int().optional(),
    query: z.string().max(100).optional(),
    folder: z.string().optional(), // absent = tout ; 'root' = racine ; sinon id de dossier
    sort: z.enum(['name', 'date', 'size']).optional(),
    direction: z.enum(['asc', 'desc']).optional(),
    name: z.string().trim().max(100).optional(),
    activityFrom: timestamp.optional(),
    activityBefore: timestamp.optional(),
    minBytes: byteThreshold.optional(),
    maxBytes: byteThreshold.optional(),
  }).refine(({ activityFrom, activityBefore, minBytes, maxBytes }) => (
    (activityFrom === undefined || activityBefore === undefined || activityFrom < activityBefore)
    && (minBytes === undefined || maxBytes === undefined || minBytes <= maxBytes)
  ));

  app.get('/api/files', (req, res) => {
    const parsed = filesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Paramètres invalides' });
      return;
    }
    const { limit, before, query, folder, select, ...options } = parsed.data;
    let folderId: number | null | undefined;
    if (folder !== undefined) {
      if (folder === 'root') folderId = null;
      else {
        folderId = Number(folder);
        if (!Number.isInteger(folderId) || folderId <= 0) {
          res.status(400).json({ error: "folder invalide (id ou 'root')" });
          return;
        }
      }
    }
    if (select === 'all') {
      const filtered = Boolean(query || options.name) ||
        [options.activityFrom, options.activityBefore, options.minBytes, options.maxBytes].some((value) => value !== undefined);
      res.json({
        fileIds: db.listFileIds(query, folderId, options),
        folderIds: folderId !== undefined && !filtered ? db.listFolderIds(folderId) : [],
      });
      return;
    }
    const rows: FileListRow[] = db.listFiles(options.sort ? limit + 1 : limit, before, query, folderId, options);
    const page = rows.slice(0, limit);
    res.json({
      files: page.map((f) => ({
        ...toPublicFile(f),
        messageId: f.message_id,
        user: { id: f.user_id, name: f.user_name },
      })),
      nextBefore: rows.length > limit ? page[page.length - 1].id : null,
    });
  });

  // Ne supprimer les morceaux conservés pour une reprise qu’après validation de la transaction.
  const pendingRemoval = new WeakMap<FileRow, string[]>();

  function deleteDocumentRows(userId: number, files: FileRow[], folders: FolderRow[]): void {
    const folderIds = new Set(folders.map(({ id }) => id));
    for (const file of files) {
      const source = file.folder_id !== null && folderIds.has(file.folder_id)
        ? 'suppression du dossier' : `${(file.size / 1048576).toFixed(1)} Mo`;
      logDocEvent(userId, { fileId: file.id, folderId: file.folder_id, action: 'file_deleted', detail: `fichier « ${file.name} » supprimé (${source})` });
      if (file.meeting_artifact === 'recording') {
        const take = db.getRecordingByFile(file.id);
        if (take) pendingRemoval.set(file, [...db.recordingSegments.manifest(take.id).map(part => part.path), ...db.recordingSegments.trackPaths(take.id)]);
      }
      db.deleteFile(file.id);
    }
    for (let index = folders.length - 1; index >= 0; index--) {
      const folder = folders[index];
      logDocEvent(userId, { folderId: folder.id, action: 'folder_deleted', detail: `dossier « ${folder.name} » supprimé` });
      db.deleteFolder(folder.id);
    }
  }

  function removeDeletedBytes(files: FileRow[]): void {
    for (const file of files) {
      try {
        for (const entry of new Set([file.path, ...pendingRemoval.get(file) ?? []])) {
          fs.rmSync(path.join(uploadsDir, entry), { force: true });
        }
        pendingRemoval.delete(file);
      } catch (error) {
        console.error('Nettoyage du fichier supprimé impossible', roomId, file.id, (error as NodeJS.ErrnoException).code);
      }
    }
  }

  const documentId = z.number().int().positive().safe();
  const selectionFields = { fileIds: z.array(documentId), folderIds: z.array(documentId) };
  const documentBatchSchema = z.discriminatedUnion('action', [
    z.object({ ...selectionFields, action: z.literal('move'), destination: documentId.nullable(), decisions: z.array(moveDecision).default([]) }),
    z.object({ ...selectionFields, action: z.literal('delete') }),
  ]).refine(({ fileIds, folderIds }) => fileIds.length > 0 || folderIds.length > 0);

  app.post('/api/documents/batch', (req, res) => {
    const parsed = documentBatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Sélection de documents invalide.' });
      return;
    }
    const operation = parsed.data;
    const fileIds = [...new Set(operation.fileIds)];
    const folderIds = [...new Set(operation.folderIds)];
    const userId = req.user?.id ?? -1;
    try {
      const result = db.transaction(() => {
        const files = db.getFilesByIds(fileIds);
        const folders = db.listFolderTree(folderIds);
        const treeIds = new Set(folders.map(({ id }) => id));
        if (operation.action === 'delete') {
          const combined = new Map(files.map((file) => [file.id, file]));
          for (const file of db.listFilesInFolders([...treeIds])) combined.set(file.id, file);
          const deleted = [...combined.values()];
          deleteDocumentRows(userId, deleted, folders);
          return { files: deleted.length, folders: folders.length, deleted, skipped: 0 };
        }

        const { destination } = operation;
        if (files.length !== fileIds.length || folderIds.some((id) => !treeIds.has(id))) {
          throw new HttpError(409, 'La sélection a changé. Sélectionnez les éléments de nouveau.');
        }
        const target = destination === null ? null : db.getFolderById(destination);
        if (destination !== null && !target) throw new HttpError(404, 'Dossier cible introuvable');
        if (destination !== null && treeIds.has(destination)) {
          throw new HttpError(409, 'Choisissez une destination en dehors des dossiers sélectionnés.');
        }

        const roots = folders.filter(({ parent_id }) => parent_id !== destination && (parent_id === null || !treeIds.has(parent_id)));
        const looseFiles = files.filter(({ folder_id }) => folder_id !== destination && (folder_id === null || !treeIds.has(folder_id)));
        const plan = planDocumentMove(db, [
          ...roots.map((folder) => ({ ...folder, kind: 'folder' as const })),
          ...looseFiles.map((file) => ({ ...file, kind: 'file' as const })),
        ], destination, { file: new Set(fileIds), folder: new Set(folderIds) }, operation.decisions);
        const replacedFolders = db.listFolderTree(plan.replaced.folder);
        const deleted = [...db.getFilesByIds(plan.replaced.file), ...db.listFilesInFolders(replacedFolders.map(({ id }) => id))];
        deleteDocumentRows(userId, deleted, replacedFolders);

        const detail = target ? `déplacé vers le dossier « ${target.name} »` : 'déplacé vers la racine';
        let movedFiles = 0;
        let movedFolders = 0;
        for (const { kind, id, name, sourceName } of plan.moves) {
          const renamed = name !== sourceName;
          const renameDetail = `« ${sourceName} » renommé en « ${name} »`;
          if (kind === 'folder') {
            db.updateFolder(id, { parentId: destination, name: renamed ? name : undefined });
            if (renamed) logDocEvent(userId, { folderId: id, action: 'folder_renamed', detail: renameDetail });
            logDocEvent(userId, { folderId: id, action: 'folder_moved', detail });
            movedFolders++;
          } else {
            if (renamed) {
              db.renameFile(id, name);
              logDocEvent(userId, { fileId: id, folderId: destination, action: 'file_renamed', detail: renameDetail });
            }
            db.moveFile(id, destination);
            logDocEvent(userId, { fileId: id, folderId: destination, action: 'file_moved', detail });
            movedFiles++;
          }
        }
        return { files: movedFiles, folders: movedFolders, deleted, skipped: plan.skipped };
      });
      removeDeletedBytes(result.deleted);
      if (result.files || result.folders) docsChanged();
      res.json({ files: result.files, folders: result.folders, ...(result.skipped ? { skipped: result.skipped } : {}) });
    } catch (error) {
      if (error instanceof MoveConflicts) {
        res.status(409).json({ error: error.message, conflicts: error.conflicts });
        return;
      }
      res.status(error instanceof HttpError ? error.statusCode : 500)
        .json({ error: error instanceof HttpError ? error.message : 'Impossible de traiter la sélection.' });
    }
  });

  // ---------- explorateur de documents : dossiers ----------
  app.get('/api/folders', (req, res) => {
    res.json({ folders: db.listFolders().map((f) => toPublicFolder(f)) });
  });

  app.post('/api/folders', (req, res) => {
    const parsed = z
      .object({ name: z.string().trim().min(1).max(120), parentId: z.number().int().nullable().optional() })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'name requis (1-120 caractères), parentId optionnel (null = racine)' });
      return;
    }
    const parentId = parsed.data.parentId ?? null;
    if (parentId !== null && !db.getFolderById(parentId)) {
      res.status(404).json({ error: 'Dossier parent introuvable' });
      return;
    }
    if (db.folderExistsWithSiblingName(parentId, parsed.data.name)) {
      res.status(409).json({ error: 'Un dossier porte déjà ce nom à cet endroit' });
      return;
    }
    const userId = req.user?.id ?? -1;
    const folder = db.createFolder(userId, parsed.data.name, parentId);
    logDocEvent(userId, { folderId: folder.id, action: 'folder_created', detail: `Dossier « ${folder.name} » créé${parentId === null ? ' à la racine' : ''}` });
    docsChanged();
    res.status(201).json({ folder: toPublicFolder(folder) });
  });

  app.patch('/api/folders/:id', (req, res) => {
    const id = Number(req.params.id);
    const folder = db.getFolderById(id);
    if (!folder) {
      res.status(404).json({ error: 'Dossier introuvable' });
      return;
    }
    const parsed = z
      .object({ name: z.string().trim().min(1).max(120).optional(), parentId: z.number().int().nullable().optional() })
      .safeParse(req.body ?? {});
    if (!parsed.success || (parsed.data.name === undefined && parsed.data.parentId === undefined)) {
      res.status(400).json({ error: 'name et/ou parentId requis' });
      return;
    }
    const { name, parentId } = parsed.data;
    if (parentId !== undefined && parentId !== null && !db.getFolderById(parentId)) {
      res.status(404).json({ error: 'Dossier parent introuvable' });
      return;
    }
    if (parentId !== undefined && parentId === id) {
      res.status(409).json({ error: 'Un dossier ne peut pas être son propre parent' });
      return;
    }
    if (parentId !== undefined && parentId !== null && db.isFolderDescendant(parentId, id)) {
      res.status(409).json({ error: 'Déplacement impossible : la cible est un sous-dossier de ce dossier' });
      return;
    }
    const newName = name ?? folder.name;
    const newParent = parentId === undefined ? folder.parent_id : parentId;
    if ((newParent !== folder.parent_id || newName.toLowerCase() !== folder.name.toLowerCase()) && db.folderExistsWithSiblingName(newParent, newName, id)) {
      res.status(409).json({ error: 'Un dossier porte déjà ce nom à cet endroit' });
      return;
    }
    const userId = req.user?.id ?? -1;
    const oldName = folder.name;
    const oldParent = folder.parent_id;
    db.updateFolder(id, { name, parentId });
    if (name !== undefined && name !== oldName) {
      logDocEvent(userId, { folderId: id, action: 'folder_renamed', detail: `« ${oldName} » renommé en « ${name} »` });
    }
    if (parentId !== undefined && parentId !== oldParent) {
      const target = parentId === null ? 'la racine' : `le dossier « ${db.getFolderById(parentId)?.name ?? `#${parentId}`} »`;
      logDocEvent(userId, { folderId: id, action: 'folder_moved', detail: `déplacé vers ${target}` });
    }
    docsChanged();
    res.json({ folder: toPublicFolder(db.getFolderById(id) as FolderRow) });
  });

  app.delete('/api/folders/:id', (req, res) => {
    const id = Number(req.params.id);
    const folder = db.getFolderById(id);
    if (!folder) {
      res.status(404).json({ error: 'Dossier introuvable' });
      return;
    }
    const recursive = req.query.recursive === '1' || req.query.recursive === 'true';
    const tree = db.listFolderTree([id]);
    const subfolders = tree.length - 1;
    const filesToDelete = db.listFilesInFolders(tree.map((row) => row.id));
    const direct = db.folderCounts(id);
    if (!recursive && (subfolders > 0 || filesToDelete.length > 0)) {
      res.status(409).json({
        error: `Dossier non vide : ${subfolders} sous-dossier(s), ${filesToDelete.length} fichier(s) au total (dont ${direct.files} directement) — passer recursive=1 pour tout supprimer`,
        counts: { folders: subfolders, files: filesToDelete.length, directFolders: direct.folders, directFiles: direct.files },
      });
      return;
    }
    db.transaction(() => deleteDocumentRows(req.user?.id ?? -1, filesToDelete, tree));
    removeDeletedBytes(filesToDelete);
    docsChanged();
    res.json({ ok: true, deletedFolders: tree.length, deletedFiles: filesToDelete.length });
  });

  // ---------- explorateur de documents : fichiers ----------
  app.get('/api/files/:id', (req, res) => {
    const file = db.getFileById(Number(req.params.id));
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable' });
      return;
    }
    const folderPath: PublicFolder[] = [];
    let cur: number | null = file.folder_id ?? null;
    const seen = new Set<number>();
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur);
      const f = db.getFolderById(cur);
      if (!f) break;
      folderPath.push(toPublicFolder(f));
      cur = f.parent_id;
    }
    res.json({
      file: {
        ...toPublicFile(file),
        messageId: file.message_id,
        user: toPublicUser(db.getUserById(file.user_id)!),
      },
      folderPath: folderPath.reverse(),
      history: db.listFileEvents({ fileId: file.id, limit: 200 }).map(toPublicEvent),
    });
  });

  app.patch('/api/files/:id', (req, res) => {
    const id = Number(req.params.id);
    const file = db.getFileById(id);
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable' });
      return;
    }
    const parsed = z
      .object({ name: z.string().trim().min(1).max(255).optional(), folderId: z.number().int().nullable().optional() })
      .safeParse(req.body ?? {});
    if (!parsed.success || (parsed.data.name === undefined && parsed.data.folderId === undefined)) {
      res.status(400).json({ error: 'name et/ou folderId requis (folderId: null = racine)' });
      return;
    }
    const { name, folderId } = parsed.data;
    const newFolder = folderId === undefined ? (file.folder_id ?? null) : folderId;
    if (newFolder !== null && !db.getFolderById(newFolder)) {
      res.status(404).json({ error: 'Dossier cible introuvable' });
      return;
    }
    const newName = name ?? file.name;
    if (db.fileNameExistsInFolder(newFolder, newName, id)) {
      res.status(409).json({ error: 'Un fichier porte déjà ce nom dans ce dossier' });
      return;
    }
    const userId = req.user?.id ?? -1;
    const oldName = file.name;
    const oldFolder = file.folder_id ?? null;
    if (name !== undefined && name !== oldName) {
      db.renameFile(id, name);
      logDocEvent(userId, { fileId: id, folderId: newFolder, action: 'file_renamed', detail: `« ${oldName} » renommé en « ${name} »` });
    }
    if (folderId !== undefined && folderId !== oldFolder) {
      db.moveFile(id, folderId);
      const target = folderId === null ? 'la racine' : `le dossier « ${db.getFolderById(folderId)?.name ?? `#${folderId}`} »`;
      logDocEvent(userId, { fileId: id, folderId, action: 'file_moved', detail: `déplacé vers ${target}` });
    }
    docsChanged();
    res.json({
      file: {
        ...toPublicFile(db.getFileById(id) as FileRow),
        messageId: file.message_id,
        user: toPublicUser(db.getUserById(file.user_id)!),
      },
    });
  });

  app.delete('/api/files/:id', (req, res) => {
    const id = Number(req.params.id);
    const file = db.getFileById(id);
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable' });
      return;
    }
    db.transaction(() => deleteDocumentRows(req.user?.id ?? -1, [file], []));
    removeDeletedBytes([file]);
    docsChanged();
    res.json({ ok: true });
  });

  app.get('/api/events', (req, res) => {
    const fileIdRaw = req.query.fileId;
    const folderIdRaw = req.query.folderId;
    const limitRaw = Number(req.query.limit ?? 100);
    const fileId = fileIdRaw !== undefined ? Number(fileIdRaw) : undefined;
    const folderId = folderIdRaw !== undefined ? Number(folderIdRaw) : undefined;
    if ((fileIdRaw !== undefined && !Number.isInteger(fileId)) || (folderIdRaw !== undefined && !Number.isInteger(folderId))) {
      res.status(400).json({ error: 'fileId/folderId doivent être des entiers' });
      return;
    }
    const events = db.listFileEvents({
      fileId: fileId !== undefined && Number.isInteger(fileId) ? fileId : undefined,
      folderId: folderId !== undefined && Number.isInteger(folderId) ? folderId : undefined,
      limit: Math.min(Math.max(limitRaw || 100, 1), 500),
    });
    res.json({ events: events.map(toPublicEvent) });
  });

  app.get('/api/files/:id/download', (req, res) => {
    const file = db.getFileById(Number(req.params.id));
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable' });
      return;
    }
    if (!mayProcess(file, req.user!.id)) {
      res.status(403).json({ error: 'Cette réunion est réservée aux participants invités.' });
      return;
    }
    res.download(path.join(uploadsDir, file.path), file.name);
  });

  const recordUpload = config.fileResources!.upload(uploadsDir, config.RECORDING_MAX_MB, { timeoutMs: 900_000 });
  const finalizingTakes = new Set<string>();
  const trackTask = (task: Promise<unknown>) => {
    commandTasks.add(task as Promise<void>);
    void task.finally(() => commandTasks.delete(task as Promise<void>)).catch(() => {});
  };
  function liveChanged(callId: number) {
    if (activeCall?.row.id !== callId) return;
    for (const id of activeCall.participants) notifyUser(id, { type: 'callLiveChanged', callId });
  }

  const callAssistant = new CallAssistant(db, config, (callId, text) => {
    const publication = db.transaction(() => saveUserMessage(db.getBot().id, text));
    db.recordingSegments.linkMessage(callId, publication.row.id, 'question');
    publishUserMessage(publication);
  }, liveChanged, id => activeCall?.row.id === id ? activeCall.recording?.id : undefined);
  const recordingSegments = new RecordingSegments(config, db, uploadsDir, async (recording) => {
    const status = recordingSegments.status(recording.id);
    liveChanged(recording.call_id);
    notifyUser(recording.user_id, { type: 'callTranscript', callId: recording.call_id, recordingId: recording.id, ...status });
    const fileId = db.getRecording(recording.id)?.file_id;
    if (fileId) processor.updateSegments(fileId, status.transcribed);
    if (activeCall?.recording?.id === recording.id) trackTask(callAssistant.consider(recording.call_id));
  }, callId => {
    if (activeCall?.row.id !== callId) return;
    for (const id of activeCall.participants) notifyUser(id, { type: 'callSttChanged', callId });
  });

  const fileNoticeChanged = (userId: number) => notifyUser(userId, { type: 'fileNotificationsChanged' });
  const fileNotices = new FileNotices(db, (callId) => {
    if (callId === null) return [...new Set([...directory.listMembers(roomId).map(m => m.id), ...online.keys()])];
    const call = db.getCallById(callId);
    if (!call) return [];
    const ids = new Set([call.started_by, ...db.fileNotices.attendees(callId)]);
    if (call.meeting_id !== null) {
      for (const member of db.agenda.attendees(call.meeting_id)) ids.add(member.id);
    }
    return [...ids].filter(id => mayReadCall(call, id));
  }, fileNoticeChanged);

  const processor = new RecordingProcessor({
    db, config, uploadsDir, segments: recordingSegments, notices: fileNotices,
    changed: () => broadcast({ type: 'transcriptionsChanged' }),
    saved: (userId, source, result, status) => {
      const proof = !status ? '' : ' · ' + (status.source === 'audio' ? 'Lecture de l’audio' : 'Assemblage des parties')
        + ' · ' + status.completed + ' partie(s)' + (status.durationSeconds ? ' · ' + Math.round(status.durationSeconds) + ' s' : '');
      logDocEvent(userId, { fileId: result.id, folderId: result.folder_id,
        action: result.meeting_artifact === 'transcript' ? 'file_transcribed' : 'file_derived',
        detail: '« ' + result.name + ' » produit depuis « ' + source.name + ' »' + proof });
      docsChanged();
    },
  });

  function mayReadCall(call: CallRow | undefined, userId: number) {
    if (!call) return false;
    const account = directory.getAccount(userId);
    return !!account && !!directory.accessRoom(account, roomId)
      && (call.meeting_id === null || canEnterMeeting(db, call.meeting_id, userId, directory.role(account)));
  }

  const plane = mountPlane(app, { config, roomId, db, directory, analyzer, mayReadCall, track: trackTask,
    notify(callId, viewer) {
      for (const id of online.keys()) {
        if ((!viewer || viewer === id) && mayReadCall(db.getCallById(callId), id)) notifyUser(id, { type: 'planeChanged' });
      }
    } });

  function mayProcess(file: FileRow, userId: number) {
    return file.call_id === null || mayReadCall(db.getCallById(file.call_id), userId);
  }

  app.get('/api/file-notifications', (req, res) => {
    const user = req.user!.id;
    const items = db.fileNotices.list(user).flatMap(({ resultId, ...row }) => {
      if (row.callId !== null && !mayReadCall(db.getCallById(row.callId), user)) return [];
      const result = resultId && db.getFileById(resultId);
      return [{ ...row, name: row.name ?? 'Enregistrement de l’appel n°' + row.callId,
        result: result && result.meeting_artifact && mayProcess(result, user)
          ? { id: result.id, name: result.name, size: result.size, kind: result.meeting_artifact, mime: result.mime } : null }];
    });
    res.set('Cache-Control', 'no-store').json({ items });
  });

  app.patch('/api/file-notifications/read', (req, res) => {
    const body = z.object({ ids: z.array(positiveId).min(1).max(100) }).strict().safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: 'Notifications à lire requises.' }); return; }
    const user = req.user!.id;
    db.transaction(() => db.fileNotices.markRead(user, body.data.ids));
    fileNoticeChanged(user);
    res.json({ ok: true });
  });

  function ownedRecording(req: express.Request, writing = false) {
    const recording = db.getRecording(String(req.params.recordingId));
    if (!recording || recording.call_id !== Number(req.params.id)) throw new DocumentError(404, 'Prise introuvable dans ce salon.');
    if (recording.user_id !== req.user?.id) throw new DocumentError(403, 'Seul l’auteur de la prise peut en déposer les segments.');
    if (writing && db.recordingSegments.serverTake(recording.id)) throw new DocumentError(409, 'Prise gérée par le serveur.');
    return recording;
  }

  app.get('/api/calls/recordings/recent', (req, res) => {
    const userId = req.user!.id;
    const recordings = db.recordingSegments.recent().flatMap(({ id, ownerId, fileId, ...take }) => {
      const call = db.getCallById(take.callId);
      if (!call || !mayReadCall(call, userId)) return [];
      const file = fileId && db.getFileById(fileId);
      const info = file ? fs.lstatSync(path.join(uploadsDir, file.path), { throwIfNoEntry: false }) : undefined;
      const available = file && info?.isFile() && info.size > 0 && info.size === file.size;
      const state = fileId ? (available ? 'ready' : 'missing') : finalizingTakes.has(id) ? 'assembling' : 'pending';
      return [{
        ...take, title: call.title, meetingId: call.meeting_id, state,
        file: file && available ? { id: file.id, name: file.name, size: file.size } : null,
        copyId: state === 'pending' && ownerId === userId ? id : null,
      }];
    });
    res.set('Cache-Control', 'no-store').json({ recordings });
  });

  // La copie ne clôture pas la prise et n'entraîne ni publication, ni appel au STT.
  const copying = new Set<string>();
  app.post('/api/calls/:id/recording/:recordingId/copy', async (req, res) => {
    let active: string | undefined;
    let temporary: string | undefined;
    try {
      const take = ownedRecording(req);
      const call = db.getCallById(take.call_id);
      if (!call || !mayReadCall(call, take.user_id)) throw new DocumentError(403, 'Accès à la réunion refusé.');
      if (!call.ended_at || take.file_id || finalizingTakes.has(take.id) || copying.has(take.id)) {
        throw new DocumentError(409, 'Prise en cours, déjà sauvegardée ou occupée. Actualisez les enregistrements.');
      }
      const body = z.object({ segments: z.number().int().min(1).max(100000) }).safeParse(req.body);
      if (!body.success) throw new DocumentError(400, 'Le nombre de segments est requis.');
      active = take.id;
      copying.add(active);
      const audio = await recordingSegments.assemble(take, body.data.segments, 'copy');
      const source = path.join(uploadsDir, audio.path);
      if (audio.temporary) temporary = source;
      if (res.destroyed) return;
      if (!mayReadCall(call, take.user_id)) throw new DocumentError(403, 'Accès à la réunion refusé.');
      if (db.getRecording(take.id)?.file_id || recordingSegments.status(take.id).segments !== body.data.segments) {
        throw new DocumentError(409, 'La prise a changé pendant la copie. Actualisez les enregistrements.');
      }
      res.set('Cache-Control', 'no-store').type(audio.mime);
      const name = `appel-${take.call_id}-copie-${take.created_at}.${audio.ext}`;
      await new Promise<void>((resolve, reject) => {
        res.download(source, name, (error) => error ? reject(error) : resolve());
      });
    } catch (error) {
      if (!res.headersSent && !res.destroyed) res.status(error instanceof DocumentError ? error.statusCode : 500)
        .json({ error: error instanceof DocumentError ? error.message : 'Copie impossible. Les segments restent conservés.' });
    } finally {
      if (temporary) fs.rm(temporary, { force: true }, () => {});
      if (active) copying.delete(active);
    }
  });

  app.put('/api/calls/:id/recording/:recordingId/segments/:index', async (req, res) => {
    try {
      const recording = ownedRecording(req, true);
      if (recording.file_id || finalizingTakes.has(recording.id)) throw new DocumentError(409, 'Cette prise est déjà finalisée ou en cours de finalisation.');
      if (!/^\d+$/.test(String(req.params.index))) throw new DocumentError(400, 'Numéro de segment invalide.');
      const status = await recordingSegments.append(req, recording, Number(req.params.index));
      fileNotices.received(recording.id);
      if (!status.duplicate) liveChanged(recording.call_id);
      trackTask(recordingSegments.transcribe(recording));
      res.status(status.duplicate ? 200 : 201).json(status);
    } catch (error) {
      if (!res.destroyed) res.status(error instanceof DocumentError ? error.statusCode : 500).json({ error: error instanceof DocumentError ? error.message : 'Envoi du segment interrompu. Réessayer.' });
    }
  });

  app.get('/api/calls/:id/recording/:recordingId', (req, res) => {
    try { const recording = ownedRecording(req); res.json({ ...recordingSegments.status(recording.id), fileId: recording.file_id }); }
    catch (error) { res.status(error instanceof DocumentError ? error.statusCode : 500).json({ error: error instanceof Error ? error.message : 'Prise introuvable.' }); }
  });

  // La socket transporte uniquement un signal de mise à jour. Même après une
  // reconnexion, chaque lecture ou correction repasse par les droits du salon.
  const liveMember: express.RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!activeCall || activeCall.row.id !== Number(req.params.id)
        || !activeCall.participants.has(req.user!.id) || !canUseCall(activeCall.row, req)) {
      res.status(403).json({ error: 'Rejoindre cet appel pour accéder au direct.' });
      return;
    }
    next();
  };

  // L'écran d'appel peut suivre REC sans télécharger la transcription.
  app.get('/api/calls/:id/stt', liveMember, (req, res) => {
    const usage = activeCall?.recording ? db.sttUsage.read(activeCall.recording.id) : db.sttUsage.latest(Number(req.params.id));
    res.json({ configured: sttConfigured(config), rateUsdPerMinute: config.STT_COST_PER_AUDIO_MIN ?? null, usage: usage ?? null });
  });

  app.get('/api/calls/:id/live', liveMember, (req, res) => {
    const id = Number(req.params.id);
    const store = db.recordingSegments;
    const state = store.assistance(id);
    const draft = readNotes(state?.notes);
    res.json({
      passages: store.livePassages(id, references(draft)), draft, stats: store.liveStats(id),
      documents: activeCall?.recording ? [] : store.liveDocuments(id),
      stt: sttConfigured(config), llm: !!config.LLM_MODEL, enabled: !!state?.enabled,
      status: callAssistant.status(id), question: state?.last_question ?? null,
    });
  });

  app.patch('/api/calls/:id/live', liveMember, (req, res) => {
    const id = Number(req.params.id);
    if (!activeCall?.recording) {
      res.status(409).json({ error: 'La prise est terminée. Le brouillon est en lecture seule.' });
      return;
    }
    const change = editSchema.safeParse(req.body);
    if (!change.success) { res.status(400).json({ error: 'Correction invalide.' }); return; }
    const state = db.recordingSegments.assistance(id);
    const draft = editNotes(readNotes(state?.notes), change.data, req.user!.name, req.user!.id);
    if (!draft) { res.status(409).json({ error: 'Le brouillon a changé. Relisez la dernière version avant de corriger.' }); return; }
    db.recordingSegments.saveEdit(id, JSON.stringify(draft));
    liveChanged(id);
    res.json({ draft });
  });

  app.post('/api/calls/:id/assistant', liveMember, (req, res) => {
    const body = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: 'enabled requis.' }); return; }
    const id = Number(req.params.id);
    db.recordingSegments.enable(id, req.user!.id, body.data.enabled);
    liveChanged(id);
    if (body.data.enabled && activeCall?.recording) trackTask(callAssistant.consider(id));
    broadcastCall(); res.json({ call: serializeCall() });
  });

  async function publishRecording(recording: RecordingRow, count: number) {
    fileNotices.assembly(recording, 'running');
    const assembled = await recordingSegments.assemble(recording, count);
    const server = db.recordingSegments.serverTake(recording.id);
    const warning = server?.warning;
    const callRow = db.getCallById(recording.call_id)!;
    const file = db.transaction(() => {
      const title = callRow.title ? ` « ${callRow.title} »` : '';
      const alert = warning ? ' · ⚠️ Enregistrement partiel. ' + warning : '';
      const message = db.insertMessage(recording.user_id, `🎙️ Enregistrement de l’appel${title}${alert}`);
      const row = db.insertFile(recording.user_id, message.id, `appel-${recording.call_id}-${recording.created_at}.${assembled.ext}`, assembled.mime, assembled.size, assembled.path, recording.call_id, null, 'recording');
      db.setRecordingFile(recording.id, row.id);
      return row;
    });
    broadcast({ type: 'message', message: serializeRoomMessage(db, db.getMessageById(file.message_id!)!) });
    docsChanged();
    trackTask(processAudio(file, true));
    if (server || !sttConfigured(config)) recordingSegments.removeSources(recording.id, assembled.path);
    return file;
  }

  async function finalizeServer(take: RecordingRow, warning?: string) {
    if (finalizingTakes.has(take.id)) return;
    finalizingTakes.add(take.id);
    try {
      if (warning) db.recordingSegments.warn(take.id, warning);
      const { segments } = recordingSegments.status(take.id);
      if (!segments) {
        fileNotices.assembly(take, 'failed');
        postBotMessage(`Enregistrement de l’appel #${take.call_id} impossible. ${warning || 'Aucun son reçu. Vérifiez le microphone et rechargez la page.'}`);
        return;
      }
      await publishRecording(take, segments);
    } catch (error) {
      if (!db.getRecording(take.id)?.file_id) {
        fileNotices.assembly(take, 'failed');
        postBotMessage(`Assemblage de l’appel #${take.call_id} interrompu. Les segments restent sur le serveur. ${error instanceof DocumentError ? error.message : ''}`);
      }
    } finally { finalizingTakes.delete(take.id); }
  }

  function stopServerRecording(reason?: string) {
    if (!recorder) return;
    const current = recorder;
    recorder = undefined;
    if (activeCall) activeCall.recording = null;
    const warning = current.stop(reason);
    trackTask(finalizeServer(current.take, warning));
  }

  app.post('/api/calls/:id/recording/:recordingId/complete', async (req, res) => {
    let id: string | undefined;
    try {
      const recording = ownedRecording(req, true);
      if (recording.file_id) { res.json({ file: toPublicFile(db.getFileById(recording.file_id)!), duplicate: true, transcriptPending: false }); return; }
      const body = z.object({ segments: z.number().int().min(1).max(100000) }).safeParse(req.body);
      if (!body.success) throw new DocumentError(400, 'Le nombre de segments est requis.');
      if (finalizingTakes.has(recording.id)) throw new DocumentError(409, 'Assemblage en cours. Réessayer dans quelques secondes.');
      id = recording.id; finalizingTakes.add(id);
      const file = await publishRecording(recording, body.data.segments);
      res.status(201).json({ file: toPublicFile(file), transcriptPending: sttConfigured(config) });
    } catch (error) {
      const take = id && db.getRecording(id);
      if (take && !take.file_id) fileNotices.assembly(take, 'failed');
      res.status(error instanceof DocumentError ? error.statusCode : 500).json({ error: error instanceof DocumentError ? error.message : 'Finalisation impossible. Les segments restent conservés ; réessayer.' });
    }
    finally { if (id) finalizingTakes.delete(id); }
  });

  app.post('/api/calls/:id/recording/start', (req, res) => {
    if (!activeCall || activeCall.row.id !== Number(req.params.id)) {
      res.status(404).json({ error: 'Aucun appel en cours' });
      return;
    }
    if (!activeCall.participants.has(req.user!.id)) {
      res.status(403).json({ error: 'Rejoindre cet appel pour piloter l’enregistrement.' }); return;
    }
    if (!canUseCall(activeCall.row, req)) { res.status(403).json({ error: 'Cet appel est réservé aux participants invités.' }); return; }
    if (activeCall.recording) {
      res.status(409).json({ error: 'Enregistrement déjà en cours', call: serializeCall() });
      return;
    }
    // Les clients antérieurs à la négociation du mode déposent encore leurs propres segments.
    const server = req.body?.mode === 'server' && config.CALL_RECORDING_MODE === 'server';
    if (server && activeCall.participants.size > config.CALL_RECORDING_MICS) {
      res.status(409).json({ error: `Enregistrement limité à ${config.CALL_RECORDING_MICS} micros simultanés sur ce serveur.` });
      return;
    }
    const callId = activeCall.row.id;
    const take = db.transaction(() => {
      const id = randomUUID();
      db.insertRecording({ id, callId, userId: req.user!.id, fileId: null });
      if (server) db.recordingSegments.startServer(id);
      return db.getRecording(id)!;
    });
    activeCall.recording = { id: take.id, startedBy: take.user_id, startedAt: take.created_at };
    if (server) recorder = new ServerRecorder(take, config, db, uploadsDir, {
      changed: broadcastCall,
      saved() {
        if (recorder?.take.id === take.id) {
          liveChanged(callId);
          trackTask(recordingSegments.transcribe(take));
        }
      },
      interrupted(reason) { stopServerRecording(reason); broadcastCall(); },
    });
    if (recorder) for (const id of activeCall.participants) recorder.expectMicrophone(id);
    if (!db.recordingSegments.assistance(activeCall.row.id)) db.recordingSegments.enable(activeCall.row.id, activeCall.recording.startedBy, true);
    broadcastCall();
    res.json({ call: serializeCall(), recordingId: activeCall.recording.id, maxBytes: config.RECORDING_MAX_MB * MiB, segmentBytes: RECORDING_SEGMENT_BYTES });
  });

  app.post('/api/calls/:id/recording/stop', (req, res) => {
    if (!activeCall || activeCall.row.id !== Number(req.params.id)) {
      res.status(404).json({ error: 'Aucun appel en cours' });
      return;
    }
    if (!activeCall.participants.has(req.user!.id)) {
      res.status(403).json({ error: 'Rejoindre cet appel pour piloter l’enregistrement.' }); return;
    }
    if (!canUseCall(activeCall.row, req)) { res.status(403).json({ error: 'Cet appel est réservé aux participants invités.' }); return; }
    const body = z.object({ recordingId: z.string().optional() }).safeParse(req.body ?? {});
    if (!body.success || (recorder && !body.data.recordingId)
      || (body.data.recordingId && activeCall.recording && body.data.recordingId !== activeCall.recording.id)) {
      res.status(409).json({ error: 'recordingId ne correspond pas à la prise en cours', call: serializeCall() });
      return;
    }
    stopServerRecording();
    activeCall.recording = null;
    broadcastCall();
    res.json({ call: serializeCall() });
  });

  app.post('/api/calls/:id/recording', recordUpload, (req, res) => {
    const call = db.getCallById(Number(req.params.id));
    if (!call) {
      discardUploadedFile(req.file);
      res.status(404).json({ error: 'Appel introuvable' });
      return;
    }
    const userId = req.user?.id ?? -1;
    const recordingId = typeof req.body.recordingId === 'string' && req.body.recordingId ? req.body.recordingId : null;
    const recording = recordingId ? db.getRecording(recordingId) : undefined;
    const ownsTake = recording?.call_id === call.id && recording.user_id === userId;
    if (!canUseCall(call, req) && !ownsTake) {
      discardUploadedFile(req.file);
      res.status(403).json({ error: 'Cet appel est réservé aux participants invités.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'Champ "file" requis' });
      return;
    }
    if (recordingId) {
      if (!recording || recording.call_id !== call.id) {
        discardUploadedFile(req.file);
        res.status(400).json({ error: 'recordingId inconnu' });
        return;
      }
      if (db.recordingSegments.serverTake(recording.id)) {
        discardUploadedFile(req.file);
        res.status(409).json({ error: 'Prise gérée par le serveur.' });
        return;
      }
      if (!ownsTake) {
        discardUploadedFile(req.file);
        res.status(403).json({ error: "Seul l'auteur de la prise peut déposer son fichier" });
        return;
      }
      if (recording.file_id) {
        discardUploadedFile(req.file);
        const file = db.getFileById(recording.file_id);
        const messageRow = file?.message_id ? db.getMessageById(file.message_id) : undefined;
        res.status(200).json({
          file: file ? toPublicFile(file) : null,
          message: messageRow ? serializeRoomMessage(db, messageRow) : null,
          duplicate: true,
          transcriptPending: false,
        });
        return;
      }
    }
    const uploaded = req.file;
    const displayName = Buffer.from(uploaded.originalname, 'latin1').toString('utf8');
    const label = call.title ? ` « ${call.title} »` : '';
    const messageRow = db.insertMessage(req.user?.id ?? -1, `🎙️ Enregistrement de l'appel${label}`);
    const fileRow = db.insertFile(
      req.user?.id ?? -1,
      messageRow.id,
      displayName,
      uploaded.mimetype || 'audio/webm',
      uploaded.size,
      uploaded.filename,
      call.id,
      null,
      'recording',
    );
    if (recordingId) db.setRecordingFile(recordingId, fileRow.id);
    // Certains anciens clients déposent directement le mix sans identifiant REC.
    else db.insertRecording({ id: randomUUID(), callId: call.id, userId, fileId: fileRow.id });
    logDocEvent(req.user?.id ?? -1, { fileId: fileRow.id, folderId: fileRow.folder_id ?? null, action: 'file_created', detail: `enregistrement d'appel « ${displayName} » déposé` });
    docsChanged();
    const message = serializeRoomMessage(db, messageRow);
    broadcast({ type: 'message', message });

    trackTask(processAudio(fileRow));

    res.status(201).json({ file: toPublicFile(fileRow), message, transcriptPending: sttConfigured(config), recordingId });
  });

  const deriveSchema = z.object({ kind: z.enum(['resume', 'cr']) });

  app.post('/api/files/:id/derive', async (req, res) => {
    const file = db.getFileById(Number(req.params.id));
    if (!file) {
      res.status(404).json({ error: 'Fichier introuvable' });
      return;
    }
    const parsed = deriveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'kind requis : "resume" ou "cr"' });
      return;
    }
    const userId = req.user?.id ?? -1;
    if (!mayProcess(file, userId)) {
      res.status(403).json({ error: 'Cette réunion est réservée aux participants invités.' }); return;
    }
    try {
      const row = await processor.derive(file, parsed.data.kind, userId);
      res.status(201).json({ file: { ...toPublicFile(row), messageId: row.message_id, user: toPublicUser(db.getUserById(row.user_id)!) } });
    } catch (err) {
      const error = processingError(err);
      res.status(error.statusCode).json({ error: error.message });
    }
  });

  // L’événement WebSocket ne contient aucune donnée du fichier. Les autorisations
  // sont revérifiées à chaque lecture, y compris après un changement de réunion.
  app.get('/api/transcriptions', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const jobs = processor.active().flatMap((job) => {
      const file = db.getFileById(job.sourceId);
      return file && mayProcess(file, req.user?.id ?? -1) ? [{ ...job, name: file.name }] : [];
    });
    res.json({ jobs });
  });

  const transcribeOptions = z.object({ force: z.boolean().optional(), background: z.boolean().optional() });
  app.get('/api/files/:id/transcribe/:job', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const source = db.getFileById(Number(req.params.id));
    if (!source) { res.status(404).json({ error: 'Enregistrement introuvable.' }); return; }
    if (!mayProcess(source, req.user?.id ?? -1)) {
      res.status(403).json({ error: 'Cette réunion est réservée aux participants invités.' }); return;
    }
    const job = processor.status(source.id, String(req.params.job));
    if (!job) { res.status(404).json({ error: 'Suivi expiré. Vérifiez les fichiers du salon avant de relancer.' }); return; }
    if (job.state === 'failed') { res.status(job.statusCode ?? 502).json({ error: job.error }); return; }
    if (job.state === 'running') { res.status(202).json({ job }); return; }
    const row = db.getFileById(job.transcriptId!);
    if (!row) { res.status(404).json({ error: 'La transcription a été supprimée.' }); return; }
    res.json({ job, file: { ...toPublicFile(row), messageId: row.message_id, user: toPublicUser(db.getUserById(row.user_id)!) } });
  });

  app.post('/api/files/:id/transcribe', async (req, res) => {
    const file = db.getFileById(Number(req.params.id));
    if (!file) { res.status(404).json({ error: 'Fichier introuvable' }); return; }
    if (!isAudioMime(file.mime, file.name)) {
      res.status(400).json({ error: "Ce fichier n'est pas un fichier audio" }); return;
    }
    const userId = req.user?.id ?? -1;
    if (!mayProcess(file, userId)) {
      res.status(403).json({ error: 'Cette réunion est réservée aux participants invités.' }); return;
    }
    try {
      const body = transcribeOptions.safeParse(req.body ?? {});
      if (!body.success) throw new HttpError(400, 'Options de transcription invalides.');
      const task = processor.start(file, userId, body.data.force ? 'fresh' : 'normal');
      if (body.data.background && task.info.state === 'running') {
        trackTask(task.result);
        res.status(202).json({ job: task.info });
        return;
      }
      const row = await task.result;
      res.status(201).json({ job: task.info, file: { ...toPublicFile(row), messageId: row.message_id, user: toPublicUser(db.getUserById(row.user_id)!) } });
    } catch (err) {
      const error = processingError(err);
      res.status(error.statusCode).json({ error: error.message });
    }
  });

  app.get('/api/admin/stats', adminOnly, (req, res) => {
    const overview = db.statsOverview();
    const model = config.LLM_MODEL ?? '';
    res.json({
      users: { total: directory.listMembers(roomId).length, online: onlineUserIds().length },
      messages: overview.messages,
      files: { count: overview.files, bytes: overview.fileBytes },
      calls: { total: overview.calls, active: activeCall ? activeCall.participants.size : 0 },
      llm: {
        calls: overview.llmCalls,
        errors: overview.llmErrors,
        promptTokens: overview.promptTokens,
        completionTokens: overview.completionTokens,
        totalTokens: overview.totalTokens,
        costUsd: overview.costUsd,
        priceKnown: pricesFor(model, config).known,
        byCommand: db.usageByCommand(),
        byModel: db.usageByModel(),
        byDay: db.usageByDay(),
      },
    });
  });

  function connect(ws: WebSocket, user: UserRow, authorized: () => boolean): void {
    clients.add(ws);
    let sockets = online.get(user.id);
    if (!sockets) {
      sockets = new Set();
      online.set(user.id, sockets);
    }
    sockets.add(ws);
    const person = toPublicUser(user);
    ws.send(JSON.stringify({ type: 'hello', user: person }));
    ws.send(JSON.stringify(conversationActivity()));
    broadcastPresence();

    const inboundSchema = z.object({
      type: z.string(),
      content: z.string().optional(),
      before: z.number().optional(),
      limit: z.number().optional(),
      to: z.number().optional(),
      data: z.unknown().optional(),
      callId: z.number().optional(),
      active: z.boolean().optional(),
    });

    ws.on('message', (data, binary) => {
      if (!authorized()) {
        ws.close(4003, 'Accès au salon révoqué');
        return;
      }
      if (binary) {
        if (recorder && activeCall?.participants.has(user.id) && Buffer.isBuffer(data)) {
          recorder.receive(user.id, ws, data);
        }
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        return;
      }
      const msg = inboundSchema.safeParse(parsed);
      if (!msg.success) return;
      if (msg.data.type === 'message' && typeof msg.data.content === 'string') {
        const content = msg.data.content.trim();
        if (!content || content.length > 4000) return;
        stopTyping(ws);
        postMessage(user.id, content);
      } else if (msg.data.type === 'typing' && msg.data.active !== undefined) {
        setTyping(ws, person, msg.data.active);
      } else if (msg.data.type === 'history') {
        const limit = Math.min(Math.max(Math.trunc(msg.data.limit ?? 50), 1), 200);
        const rows = db.listMessages(limit, typeof msg.data.before === 'number' ? msg.data.before : undefined);
        ws.send(JSON.stringify({ type: 'history', messages: rows.reverse().map((r) => serializeRoomMessage(db, r, user.id)) }));
      } else if (msg.data.type === 'signal' && typeof msg.data.to === 'number') {
        if (
          (msg.data.callId !== undefined || activeCall?.row.meeting_id != null) &&
          (!activeCall ||
            activeCall.row.id !== msg.data.callId ||
            !activeCall.participants.has(user.id) ||
            !activeCall.participants.has(msg.data.to))
        ) {
          return;
        }
        const target = online.get(msg.data.to);
        if (target) {
          const payload = JSON.stringify({ type: 'signal', from: user.id, callId: msg.data.callId ?? null, data: msg.data.data });
          for (const c of target) {
            if (c.readyState === WebSocket.OPEN) c.send(payload);
          }
        }
      }
    });
    const onClose = () => {
      clients.delete(ws);
      stopTyping(ws);
      const set = online.get(user.id);
      if (set?.delete(ws)) {
        const lostTrack = recorder?.detach(user.id, ws);
        if (recorder && activeCall?.participants.has(user.id) && (lostTrack || !set.size)) {
          const call = activeCall;
          clearDisconnect(user.id);
          disconnectTimers.set(user.id, setTimeout(() => {
            disconnectTimers.delete(user.id);
            if (activeCall === call && !recorder?.microphones.includes(user.id)) dropCallParticipant(user.id);
          }, 6000).unref());
        }
        if (set.size === 0) {
          online.delete(user.id);
          broadcastPresence();
          if (!recorder && activeCall?.recording?.startedBy === user.id) {
            activeCall.recording = null;
            broadcastCall();
          }
        }
      }
    };
    ws.on('close', onClose);
    ws.on('error', onClose);
  }

  function disconnect(ws: WebSocket, reason: string): void {
    clients.delete(ws);
    stopTyping(ws);
    if (ws.readyState === WebSocket.OPEN) {
      ws.close(4003, reason);
    }
  }

  function removeMember(accountId: number): void {
    guard.cancelUser(accountId);
    const sockets = online.get(accountId);
    online.delete(accountId);
    if (sockets) {
      for (const ws of sockets) disconnect(ws, 'Accès au salon révoqué');
      broadcastPresence();
    }
    db.agenda.removeContact(accountId);
    dropCallParticipant(accountId);
    broadcast({ type: 'membersChanged' });
    broadcast({ type: 'agendaChanged' });
  }

  function revokeSessions(accountId: number): void {
    guard.cancelUser(accountId);
    const sockets = online.get(accountId);
    online.delete(accountId);
    if (sockets) for (const ws of sockets) disconnect(ws, 'Mot de passe réinitialisé. Reconnectez-vous.');
    dropCallParticipant(accountId);
    broadcastPresence();
  }

  function archive(): void {
    guard.cancelAll();
    if (activeCall) {
      stopServerRecording();
      db.endCall(activeCall.row.id);
      activeCall = null;
    }
    online.clear();
    for (const ws of clients) disconnect(ws, 'Ce salon est archivé');
  }

  const pendingContacts = db.agenda.linkedInvitationIds();
  for (const { id, accountId } of directory.acceptedInvitations(roomId, pendingContacts)) {
    const account = directory.getAccount(accountId);
    if (account) activateContact(id, account);
  }
  config.documents!.register(db, uploadsDir, (id) => {
    const file = db.getFileById(id);
    if (file) fileNotices.document(file);
    if (file) broadcast({ type: 'documentAnalysis', file: toPublicFile(file) });
    docsChanged();
  });
  // Au premier accès au salon, reprendre uniquement les prises serveur scellées sur disque.
  const interrupted = directory.getRoom(roomId)?.archived_at === null ? db.recordingSegments.interrupted() : [];
  if (interrupted.length) trackTask((async () => {
    for (const { id } of interrupted) {
      const take = db.getRecording(id);
      if (take && !take.file_id) await finalizeServer(take, 'Reprise après interruption du serveur. La fin peut manquer.');
    }
  })());
  return { app, db, broadcast, connect, onlineUserIds, activateContact, removeMember, revokeSessions, archive, guard, integrationNotification,
    saveBeforeShutdown() {
      plane?.stop();
      // Ne pas attendre le fournisseur vocal pour conserver la dernière fenêtre.
      // L'assemblage est repris à la prochaine ouverture du salon.
      for (const id of disconnectTimers.keys()) clearDisconnect(id);
      if (recorder) {
        const current = recorder;
        recorder = undefined;
        if (activeCall) activeCall.recording = null;
        current.stop();
      }
    },
    commandsDone: async () => {
      fileNotices.close();
      while (commandTasks.size) await Promise.allSettled([...commandTasks]);
      await recordingSegments.close();
    } };
}

export function createServer(config: Config, dataDir: string, analyzer?: AnalyzerFactory): ServerContext {
  const db = new DB(dataDir);
  const resources = new FileResources(dataDir, config.FILE_STORAGE_MAX_MB * MiB, config.FILE_STORAGE_MIN_FREE_MB * MiB);
  const documents = new DocumentQueue(config.TIKA_URL, config.RAG_CHUNK_SIZE, resources);
  config = { ...config, fileResources: resources, documents, mediaTasks: new MediaTasks(), miniApps: { store: db.miniApps, generation: new MiniAppGeneration(), zipImporter: new ZipSiteImporter(db.miniApps, resources) } };
  db.miniApps.expire();
  const miniAppsCleanup = setInterval(() => db.miniApps.expire(), 60_000);
  miniAppsCleanup.unref();
  const directory = new RoomDirectory(dataDir, db, config.ADMIN_NAMES, config.SUPERADMIN_NAMES);
  directory.bootstrapSuperadmin(hashPassword, config.SUPERADMIN_PASSWORD ?? '');
  const runtimes = new Map<number, ReturnType<typeof createRoomRuntime>>();

  // Le salon historique conserve ses chemins et ses identifiants.
  function runtimeFor(roomId: number) {
    const existing = runtimes.get(roomId);
    if (existing) return existing;
    const roomDir = roomId === LEGACY_ROOM_ID ? dataDir : path.join(dataDir, 'rooms', String(roomId));
    const roomDb = roomId === LEGACY_ROOM_ID ? db : new DB(roomDir, -1);
    const runtime = createRoomRuntime(config, roomDir, roomDb, roomId, directory, analyzer);
    runtimes.set(roomId, runtime);
    return runtime;
  }

  const app = express();
  app.post('/api/documents/batch', express.json({ limit: '1mb' }));
  app.use(express.json({ limit: '64kb' }));
  const { auth, resolveAccount, manageRoom } = mountRoomAdmin(app, config, directory, {
    sessionsRevoked(accountId) {
      for (const runtime of runtimes.values()) runtime.revokeSessions(accountId);
    },
    memberChanged(roomId, account, invitationId) {
      const runtime = runtimes.get(roomId);
      if (!runtime) return;
      if (invitationId === undefined) runtime.db.ensureActor(account);
      else runtime.activateContact(invitationId, account);
      runtime.broadcast({ type: 'membersChanged' });
    },
    invitationsChanged(roomId) {
      runtimes.get(roomId)?.broadcast({ type: 'agendaChanged' });
    },
    memberRemoved(roomId, accountId) {
      runtimeFor(roomId).removeMember(accountId);
    },
    roomArchived(roomId) {
      runtimes.get(roomId)?.archive();
    },
  });

  const zipPreview = new ZipSitePreview(db.miniApps, (token, roomId, userId) => {
    const account = resolveAccount(token);
    return Boolean(account && account.id === userId && directory.accessRoom(account, roomId));
  });
  config.miniApps!.zipPreview = zipPreview;
  app.use('/_mini-sites', zipPreview.proxy);

  mountIntegrationApi(app, { directory, resources, auth, manageRoom,
    send: (roomId, token, body, key, hash) => runtimeFor(roomId).integrationNotification(token, body, key, hash) });

  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/')) {
      next();
      return;
    }
    auth(req, res, () => {
      const account = res.locals.account as Account;
      const selector = req.get('X-Chat-Room');
      const room = directory.accessRoom(account, selector === undefined ? undefined : parseRoomId(selector));
      if (!room) {
        res.status(403).json({ error: 'Accès au salon indisponible' });
        return;
      }
      const runtime = runtimeFor(room.id);
      runtime.db.ensureActor(account);
      runtime.app(req, res, next);
    });
  });

  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') {
        next();
        return;
      }
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const token = url.searchParams.get('token');
    const account = resolveAccount(token);
    if (!account) {
      ws.close(4001, 'Session invalide ou révoquée');
      return;
    }
    const selector = url.searchParams.get('room');
    const room = directory.accessRoom(account, selector === null ? undefined : parseRoomId(selector));
    if (!room) {
      ws.close(4003, 'Accès au salon indisponible');
      return;
    }
    const runtime = runtimeFor(room.id);
    runtime.connect(ws, runtime.db.ensureActor(account), () => {
      const current = resolveAccount(token);
      return Boolean(current && directory.accessRoom(current, room.id));
    });
  });

  runtimeFor(LEGACY_ROOM_ID);
  const planeRoomId = Number(config.PLANE_ROOM_ID);
  if (Number.isSafeInteger(planeRoomId) && planeRoomId > 0 && directory.getRoom(planeRoomId)?.archived_at === null) runtimeFor(planeRoomId);
  return {
    config,
    db,
    broadcast: (payload) => runtimeFor(LEGACY_ROOM_ID).broadcast(payload),
    server,
    onlineUserIds: () => runtimes.get(LEGACY_ROOM_ID)?.onlineUserIds() ?? [],
    close: async () => {
      clearInterval(miniAppsCleanup);
      for (const runtime of runtimes.values()) runtime.saveBeforeShutdown();
      await documents.close();
      await Promise.all([...runtimes.values()].map((runtime) => runtime.guard.close()));
      await Promise.all([...runtimes.values()].map((runtime) => runtime.commandsDone()));
      await zipPreview.close();
      await new Promise<void>((resolve) => setImmediate(resolve));
      return new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close();
        server.close(() => {
          for (const runtime of runtimes.values()) {
            if (runtime.db !== db) runtime.db.close();
          }
          db.close();
          directory.close();
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}
