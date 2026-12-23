import type { Review, Submission, Options, Setup, Notice, Plan } from './plane';
import type { CallStt, LiveMeeting, LiveEdit, AdminStats, CallInfo, DocumentIds, FileEvent, FileFilters, FileItem, FileSort, Folder, Mention, MentionNotification, Message, MessageFile, MoveConflict, MoveDecision, NotificationPage, Room, RoomInvitation, RoomMember, RoomSession, User } from './types';
import type { AgendaAssistantResponse, Meeting, MeetingInput, MeetingResponse, RecentRecording } from './types';
import type { FileNotice, MessageReceipt, UnreadMessages } from './types';
import type { SecurityPolicy, SecurityState } from './types';
import type { DocumentServiceHealth } from './types';
import type { MiniAppSummary, MiniAppDetail, MiniAppAnswers } from './types';
import type { RoomApiToken } from './types';
import type { PasswordChangeChallenge, TemporaryPassword } from './types';
import type { CalendarInput, CalendarItem, CalendarDraft } from './types';
import type { CalendarHistoryPage, CalendarHistoryResult } from './types';

import { transcriptionNotice, type TranscriptionStatus } from './transcription';

interface FileListRequest {
  query: string;
  folderId?: number | null;
  limit: number;
  before?: number;
  recentSince?: number;
  sort: FileSort;
  filters: FileFilters;
}

function fileListParams({ query, folderId, limit, before, recentSince, sort, filters }: FileListRequest): URLSearchParams | null {
  const params = new URLSearchParams({ limit: String(limit), sort: sort.column, direction: sort.direction });
  if (before !== undefined) params.set('before', String(before));
  if (query) params.set('query', query);
  if (folderId !== undefined) params.set('folder', folderId === null ? 'root' : String(folderId));
  if (filters.name) params.set('name', filters.name);
  const dateFrom = filters.dateFrom ? new Date(filters.dateFrom + 'T00:00:00').getTime() : undefined;
  const activityFrom = recentSince === undefined ? dateFrom : Math.max(recentSince, dateFrom ?? recentSince);
  if (activityFrom !== undefined) params.set('activityFrom', String(activityFrom));
  if (filters.dateTo) {
    const nextDay = new Date(filters.dateTo + 'T00:00:00');
    nextDay.setDate(nextDay.getDate() + 1);
    if (activityFrom !== undefined && activityFrom >= nextDay.getTime()) return null;
    params.set('activityBefore', String(nextDay.getTime()));
  }
  if (filters.minSizeKiB !== undefined) params.set('minBytes', String(filters.minSizeKiB * 1024));
  if (filters.maxSizeKiB !== undefined) params.set('maxBytes', String(filters.maxSizeKiB * 1024));
  return params;
}

const TOKEN_KEY = 'chat.token';
let sessionToken = localStorage.getItem(TOKEN_KEY);
export const selectedRoom = new URLSearchParams(location.search).get('room');

export function openRoom(roomId: number): void {
  const url = new URL(location.href);
  url.searchParams.set('room', String(roomId));
  url.searchParams.delete('notification');
  url.hash = '';
  location.assign(url);
}

export function invitationUrl(token: string): string {
  const url = new URL(location.pathname, location.origin);
  url.hash = 'invitation=' + token;
  return url.href;
}

function sessionHeaders(): Record<string, string> {
  const token = getToken();
  return {
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...(selectedRoom !== null ? { 'X-Chat-Room': selectedRoom } : {}),
  };
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly conflicts?: MoveConflict[]) {
    super(message);
  }
}

export function getToken(): string | null {
  return sessionToken;
}

export function setToken(token: string | null): void {
  sessionToken = token;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...sessionHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = res.statusText;
    let conflicts: MoveConflict[] | undefined;
    try {
      const body = (await res.json()) as { error?: string; conflicts?: MoveConflict[] };
      if (body.error) message = body.error;
      if (res.status === 409 && Array.isArray(body.conflicts)) conflicts = body.conflicts;
    } catch {
      // garder statusText
    }
    throw new ApiError(message, res.status, conflicts);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

async function miniAppDownload(id: string, kind: 'page' | 'export', signal?: AbortSignal): Promise<Response> {
  const response = await fetch(`/api/mini-apps/${encodeURIComponent(id)}/${kind}`, { headers: sessionHeaders(), signal });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new ApiError(body.error ?? 'Mini-app indisponible.', response.status);
  }
  return response;
}

const planeCall = (id: number) => '/api/plane/calls/' + id;
const postPlane = <T>(url: string, value: unknown) => req<T>(url, { method: 'POST', body: JSON.stringify(value) });

export const api = {
  plane: {
    notices: (signal: AbortSignal) => req<Notice[]>('/api/plane/notices', { signal }),
    seen: (items: Notice[]) => postPlane<Notice[]>('/api/plane/notices', items.map(({ batch, revision }) => ({ batch, revision }))),
    plan: (id: number, payload: Plan) => postPlane<Review>(planeCall(id) + '/plan', payload),
    status: (signal: AbortSignal) => req<{ enabled: boolean }>('/api/plane', { signal }),
    setup: () => req<Setup>('/api/plane/setup'),
    map: (version: number, links: Record<number, string>) => postPlane<Pick<Setup, 'links' | 'version'>>('/api/plane/setup', { version, links }),
    read: (id: number) => req<Review>(planeCall(id)),
    options: (id: number) => req<Options>(planeCall(id) + '/options'),
    save: (id: number, payload: Submission) => postPlane<Review>(planeCall(id), payload),
    scan: (id: number, revision: number) => postPlane<Review>(planeCall(id) + '/scan', { revision }),
    retry: (call: number, revision: number, id: string) => postPlane<Review>(planeCall(call) + '/retry', { revision, id }),
    createCycle: (id: number, value: { name: string; start: string; end: string }) =>
      postPlane<{ id: string }>(planeCall(id) + '/cycles', value),
  },
  calendar: {
    scanHistory: (input: { before?: number; through?: number; draftLimit?: number }, signal?: AbortSignal) =>
      req<CalendarHistoryPage>('/api/calendar/history/scan', { method: 'POST', body: JSON.stringify(input), signal }),
    importHistory: (items: { messageId: number; draftId: string; changes: Omit<CalendarInput, 'description'> }[]) =>
      req<{ results: CalendarHistoryResult[] }>('/api/calendar/history/import', { method: 'POST', body: JSON.stringify({ items }) }),
    drafts: (messageId: number, signal?: AbortSignal) =>
      req<{ drafts: CalendarDraft[] }>('/api/messages/' + messageId + '/calendar-drafts', { signal }),
    list: (from: number, until: number, signal?: AbortSignal) =>
      req<{ items: CalendarItem[] }>('/api/calendar/items?from=' + from + '&until=' + until, { signal }),
    add: (messageId: number, draftId: string, input: CalendarInput) =>
      req<{ item: CalendarItem; created: boolean }>('/api/messages/' + messageId + '/calendar-items',
        { method: 'POST', body: JSON.stringify({ ...input, draftId }) }),
    edit: (id: string, input: CalendarInput) =>
      req<{ item: CalendarItem }>('/api/calendar/items/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify(input) }),
    delete: (id: string) => req<void>('/api/calendar/items/' + encodeURIComponent(id), { method: 'DELETE' }),
  },
  miniApps: {
    importZip: (file: File, ttlHours: number) => {
      const body = new FormData(); body.append('file', file); body.append('ttlHours', String(ttlHours));
      return req<{ app: MiniAppSummary }>('/api/mini-apps/import-zip', { method: 'POST', body });
    },
    startTest: (id: string, javascript: boolean) => req<{ ticket: string; url: string; expiresAt: number; javascript: boolean }>(`/api/mini-apps/${encodeURIComponent(id)}/test/start`, { method: 'POST', body: JSON.stringify({ javascript, origin: location.origin }) }),
    stopTest: (id: string, ticket: string) => req<void>(`/api/mini-apps/${encodeURIComponent(id)}/test/stop`, { method: 'POST', body: JSON.stringify({ ticket }) }),
    list: (signal?: AbortSignal) => req<{ apps: MiniAppSummary[]; defaultTtlHours: number }>('/api/mini-apps', { signal }),
    get: (id: string, signal?: AbortSignal) => req<MiniAppDetail>('/api/mini-apps/' + encodeURIComponent(id), { signal }),
    generate: (prompt: string, ttlHours: number) => req<{ app?: MiniAppSummary; question?: string }>('/api/mini-apps/generate', { method: 'POST', body: JSON.stringify({ prompt, ttlHours }) }),
    respond: (id: string, answers: MiniAppAnswers) => req<MiniAppDetail>(`/api/mini-apps/${encodeURIComponent(id)}/response`, { method: 'PUT', body: JSON.stringify({ answers }) }),
    close: (id: string, slotId?: string) => req<MiniAppDetail>(`/api/mini-apps/${encodeURIComponent(id)}/close`, { method: 'POST', body: JSON.stringify(slotId ? { slotId } : {}) }),
    renew: (id: string, ttlHours: number) => req<MiniAppDetail>(`/api/mini-apps/${encodeURIComponent(id)}/renew`, { method: 'POST', body: JSON.stringify({ ttlHours }) }),
    delete: (id: string) => req<void>(`/api/mini-apps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    page: async (id: string, signal?: AbortSignal) => (await miniAppDownload(id, 'page', signal)).text(),
    export: async (id: string) => (await miniAppDownload(id, 'export')).blob(),
    agenda: (id: string) => req<{ title: string; agenda: string; startsAt: number; timeZone: string; durationMinutes: number; participantIds: number[] }>(`/api/mini-apps/${encodeURIComponent(id)}/agenda-draft`),
  },
  security: {
    get: (signal?: AbortSignal) => req<SecurityState>('/api/security', { signal }),
    check: () => req<{ health: SecurityState['health'] }>('/api/security/check', { method: 'POST' }),
    save: (policy: SecurityPolicy) => req<{ policy: SecurityPolicy }>('/api/security/policy', { method: 'PUT', body: JSON.stringify(policy) }),
    decide: (id: string, action: 'cancel' | 'anonymize', remember = false) =>
      req<void>('/api/security/reviews/' + id, { method: 'POST', body: JSON.stringify({ action, remember }) }),
    forgetMasking: () => req<void>('/api/security/masking', { method: 'DELETE' }),
  },
  register: (name: string, email: string, password: string, roomName: string) =>
    req<RoomSession & { token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password, roomName }),
    }),
  login: (name: string, password: string) =>
    req<(RoomSession & { token: string }) | PasswordChangeChallenge>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ name, password }),
    }),
  completeTemporaryPassword: (changeToken: string, password: string) =>
    req<void>('/api/auth/password/complete', { method: 'POST', body: JSON.stringify({ changeToken, password }) }),
  previewInvitation: (token: string, signal: AbortSignal) =>
    req<{ room: Room; email: string; expiresAt: number }>('/api/auth/invitations/preview', {
      method: 'POST',
      body: JSON.stringify({ token }),
      signal,
    }),
  acceptInvitation: (token: string, alias: string, password: string) =>
    req<RoomSession & { token: string }>('/api/auth/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ token, alias, password }),
    }),
  me: (signal?: AbortSignal) => req<RoomSession>('/api/me', { signal }),
  rooms: {
    temporaryPassword: (roomId: number, memberId: number) => req<TemporaryPassword>(
      '/api/rooms/' + roomId + '/members/' + memberId + '/temporary-password', { method: 'POST', body: '{}' }),
    apiTokens: (roomId: number, signal?: AbortSignal) => req<{ tokens: RoomApiToken[] }>(`/api/rooms/${roomId}/api-tokens`, { signal }),
    createApiToken: (roomId: number, name: string, expiresInDays: number) => req<{ token: string; integration: RoomApiToken }>(`/api/rooms/${roomId}/api-tokens`, { method: 'POST', body: JSON.stringify({ name, expiresInDays }) }),
    revokeApiToken: (roomId: number, tokenId: string) => req<void>(`/api/rooms/${roomId}/api-tokens/${encodeURIComponent(tokenId)}`, { method: 'DELETE' }),
    list: (signal: AbortSignal) => req<{ rooms: Room[] }>('/api/rooms', { signal }),
    create: (name: string) => req<{ room: Room }>('/api/rooms', { method: 'POST', body: JSON.stringify({ name }) }),
    rename: (id: number, name: string) => req<{ room: Room }>('/api/rooms/' + id, { method: 'PATCH', body: JSON.stringify({ name }) }),
    archive: (id: number, archived: boolean) =>
      req<{ room: Room }>('/api/rooms/' + id + '/archive', { method: 'PUT', body: JSON.stringify({ archived }) }),
    members: (id: number, signal: AbortSignal) => req<{ members: RoomMember[] }>('/api/rooms/' + id + '/members', { signal }),
    updateMember: (id: number, memberId: number, changes: { alias?: string; email?: string; avatar?: string | null }) =>
      req<{ member: RoomMember }>('/api/rooms/' + id + '/members/' + memberId, { method: 'PATCH', body: JSON.stringify(changes) }),
    removeMember: (id: number, memberId: number) =>
      req<void>('/api/rooms/' + id + '/members/' + memberId, { method: 'DELETE' }),
    invitations: (id: number, signal: AbortSignal) =>
      req<{ invitations: RoomInvitation[] }>('/api/rooms/' + id + '/invitations', { signal }),
    invite: (id: number, email: string, role: RoomInvitation['role']) =>
      req<{ invitation: RoomInvitation; token: string }>('/api/rooms/' + id + '/invitations', {
        method: 'POST',
        body: JSON.stringify({ email, role }),
      }),
    revoke: (id: number, invitationId: number) =>
      req<void>('/api/rooms/' + id + '/invitations/' + invitationId, { method: 'DELETE' }),
  },
  users: () => req<{ users: User[] }>('/api/users'),
  messages: (before?: number, limit = 50, signal?: AbortSignal) =>
    req<{ messages: Message[] }>(`/api/messages?limit=${limit}${before !== undefined ? `&before=${before}` : ''}`, { signal }),
  messageWindow: (id: number, signal: AbortSignal) =>
    req<{ messages: Message[]; hasMore: boolean; hasNewer: boolean }>('/api/messages/around/' + id, { signal }),
  messageActivity: (signal: AbortSignal, ids: number[] = []) =>
    req<{ unread: UnreadMessages; receipts: MessageReceipt[] }>('/api/messages/activity' + (ids.length ? '?ids=' + ids.join(',') : ''), { signal }),
  acknowledgeMessages: (receipts: { id: number; read: boolean }[], signal: AbortSignal) =>
    req<void>('/api/messages/activity', { method: 'PATCH', body: JSON.stringify({ receipts }), signal }),
  send: (content: string, mentions: Mention[] = [], fileIds: number[] = []) =>
    req<{ message: Message }>('/api/messages', { method: 'POST', body: JSON.stringify({ content, ...(mentions.length ? { mentions } : {}), ...(fileIds.length ? { fileIds } : {}) }) }),
  notifications: (before?: number, signal?: AbortSignal) =>
    req<NotificationPage>('/api/notifications' + (before === undefined ? '' : '?before=' + before), { signal }),
  fileNotifications: (signal: AbortSignal) =>
    req<{ items: FileNotice[] }>('/api/file-notifications', { signal, cache: 'no-store' }),
  readFileNotifications: (ids: number[]) =>
    req<{ ok: boolean }>('/api/file-notifications/read', { method: 'PATCH', body: JSON.stringify({ ids }) }),
  notification: (id: number, signal?: AbortSignal) =>
    req<{ notification: MentionNotification }>('/api/notifications/' + id, { signal }),
  readNotifications: (selection: { id: number } | { through: number }) =>
    req<{ unread: number }>('/api/notifications/read', { method: 'PATCH', body: JSON.stringify(selection) }),
  files: async (request: FileListRequest, signal?: AbortSignal) => {
    const params = fileListParams(request);
    return params ? req<{ files: FileItem[]; nextBefore: number | null }>('/api/files?' + params, { signal }) : { files: [], nextBefore: null };
  },
  documentIds: async (request: FileListRequest, signal: AbortSignal): Promise<DocumentIds> => {
    const params = fileListParams(request);
    if (!params) return { fileIds: [], folderIds: [] };
    params.set('select', 'all');
    return req<DocumentIds>('/api/files?' + params, { signal });
  },
  documentBatch: (operation: DocumentIds & ({ action: 'move'; destination: number | null; decisions?: MoveDecision[] } | { action: 'delete' })) =>
    req<{ files: number; folders: number; skipped?: number }>('/api/documents/batch', { method: 'POST', body: JSON.stringify(operation) }),
  uploadFile: async (file: File, message: string, post: boolean, folderId?: number | null, mentions: Mention[] = []) => {
    const fd = new FormData();
    fd.append('file', file);
    if (message) fd.append('message', message);
    if (post && mentions.length) fd.append('mentions', JSON.stringify(mentions));
    fd.append('post', String(post));
    if (folderId !== undefined && folderId !== null) fd.append('folderId', String(folderId));
    const res = await fetch('/api/files', {
      method: 'POST',
      headers: sessionHeaders(),
      body: fd,
    });
    if (!res.ok) {
      let messageText = res.statusText;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) messageText = body.error;
      } catch {
        // garder statusText
      }
      throw new Error(messageText);
    }
    return (await res.json()) as { file: FileItem; message: Message | null };
  },
  downloadFile: async (id: number, signal?: AbortSignal): Promise<Blob> => {
    const res = await fetch(`/api/files/${id}/download`, {
      headers: sessionHeaders(),
      signal,
    });
    if (!res.ok) throw new Error('Téléchargement impossible');
    return res.blob();
  },
  adminStats: () => req<AdminStats>('/api/admin/stats'),
  agenda: {
    list: (from: number, until: number, signal?: AbortSignal) =>
      req<{ meetings: Meeting[] }>(`/api/agenda?from=${from}&until=${until}`, { signal }),
    get: (id: number, signal?: AbortSignal) => req<{ meeting: Meeting }>(`/api/agenda/${id}`, { signal }),
    create: (input: MeetingInput) => req<{ meeting: Meeting }>('/api/agenda', { method: 'POST', body: JSON.stringify(input) }),
    edit: (id: number, input: Omit<MeetingInput, 'participantIds'> & { participantIds?: number[]; expectedParticipantIds?: number[] }) =>
      req<{ meeting: Meeting }>(`/api/agenda/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
    addParticipant: (id: number, contact: { userId: number } | { email: string }) =>
      req<{ meeting: Meeting; token?: string }>(`/api/agenda/${id}/participants`, { method: 'POST', body: JSON.stringify(contact) }),
    removeParticipant: (id: number, userId: number) =>
      req<{ meeting: Meeting }>(`/api/agenda/${id}/participants/${userId}`, { method: 'DELETE' }),
    removeContactInvitation: (id: number, invitationId: number) =>
      req<{ meeting: Meeting }>(`/api/agenda/${id}/contact-invitations/${invitationId}`, { method: 'DELETE' }),
    cancel: (id: number) => req<{ meeting: Meeting }>(`/api/agenda/${id}`, { method: 'DELETE' }),
    respond: (id: number, response: Exclude<MeetingResponse, 'pending'>) =>
      req<{ meeting: Meeting }>(`/api/agenda/${id}/response`, { method: 'PATCH', body: JSON.stringify({ response }) }),
    invitations: (signal?: AbortSignal) => req<{ pending: number }>('/api/agenda/invitations', { signal }),
    pending: (signal?: AbortSignal) => req<{ meetings: Meeting[] }>('/api/agenda/invitations?details=1', { signal }),
    assistant: (prompt: string, timeZone: string) =>
      req<AgendaAssistantResponse>('/api/agenda/assistant', { method: 'POST', body: JSON.stringify({ prompt, timeZone }) }),
    calendar: async (id: number) => {
      const response = await fetch(`/api/agenda/${id}/ics`, { headers: sessionHeaders() });
      if (!response.ok) throw new Error('Export du calendrier impossible.');
      return response.blob();
    },
  },
  calls: {
    stt: (id: number, signal: AbortSignal) => req<CallStt>(`/api/calls/${id}/stt`, { signal, cache: 'no-store' }),
    live: (id: number, signal: AbortSignal) => req<LiveMeeting>(`/api/calls/${id}/live`, { signal, cache: 'no-store' }),
    editLive: (id: number, change: LiveEdit) => req<{ draft: LiveMeeting['draft'] }>(`/api/calls/${id}/live`,
      { method: 'PATCH', body: JSON.stringify(change) }),
    recentRecordings: (signal?: AbortSignal) =>
      req<{ recordings: RecentRecording[] }>('/api/calls/recordings/recent', { signal }),
    downloadCopy: async (callId: number, id: string, segments: number) => {
      const res = await fetch(`/api/calls/${callId}/recording/${encodeURIComponent(id)}/copy`, {
        method: 'POST', headers: { ...sessionHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ segments }), signal: AbortSignal.timeout(900_000),
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => null);
        throw new Error(detail?.error || 'Impossible de récupérer la copie.');
      }
      const name = /filename="?([\w.-]+)/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
      saveBlob(await res.blob(), name ?? 'appel-' + callId + '-copie.audio');
    },
    active: () => req<{ call: CallInfo | null }>('/api/calls/active'),
    start: (title: string, meetingId?: number) =>
      req<{ call: CallInfo }>('/api/calls/start', { method: 'POST', body: JSON.stringify({ title, meetingId }) }),
    join: (callId?: number, meetingId?: number) =>
      req<{ call: CallInfo }>('/api/calls/join', { method: 'POST', body: JSON.stringify({ callId, meetingId }) }),
    leave: (callId?: number) =>
      req<{ call: CallInfo | null }>('/api/calls/leave', { method: 'POST', body: JSON.stringify({ callId }) }),
    end: (callId?: number) =>
      req<{ ok: boolean }>('/api/calls/end', { method: 'POST', body: JSON.stringify({ callId }) }),
    recordingStart: (callId: number) =>
      req<{ call: CallInfo; recordingId: string }>(`/api/calls/${callId}/recording/start`, { method: 'POST', body: JSON.stringify({ mode: 'server' }) }),
    recordingStop: (callId: number, recordingId?: string) =>
      req<{ call: CallInfo | null }>(`/api/calls/${callId}/recording/stop`, {
        method: 'POST',
        body: JSON.stringify(recordingId ? { recordingId } : {}),
      }),
    assistant: (callId: number, enabled: boolean) => req<{ call: CallInfo }>(`/api/calls/${callId}/assistant`, { method: 'POST', body: JSON.stringify({ enabled }) }),
    recordingSegment: (callId: number, id: string, index: number, blob: Blob) => req<{ segments: number; bytes: number; transcribed: number }>(
      `/api/calls/${callId}/recording/${id}/segments/${index}`, { method: 'PUT', body: blob, headers: { 'Content-Type': blob.type || 'audio/webm' }, signal: AbortSignal.timeout(120_000) }),
    recordingStatus: (callId: number, id: string) => req<{ segments: number; transcribed: number; fileId: number | null }>(`/api/calls/${callId}/recording/${id}`),
    recordingComplete: (callId: number, id: string, segments: number) => req<{ file: FileItem; transcriptPending: boolean; duplicate?: boolean }>(
      `/api/calls/${callId}/recording/${id}/complete`, { method: 'POST', body: JSON.stringify({ segments }), signal: AbortSignal.timeout(900_000) }),
  },
  uploadRecording: async (callId: number, blob: Blob, filename: string, recordingId?: string) => {
    const fd = new FormData();
    fd.append('file', blob, filename);
    if (recordingId) fd.append('recordingId', recordingId);
    const res = await fetch(`/api/calls/${callId}/recording`, {
      method: 'POST',
      headers: sessionHeaders(),
      body: fd,
    });
    if (!res.ok) {
      let messageText = res.statusText;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) messageText = body.error;
      } catch {
        // garder statusText
      }
      throw new Error(messageText);
    }
    return (await res.json()) as { file: FileItem; transcriptPending: boolean; duplicate?: boolean; recordingId?: string };
  },
  derive: (fileId: number, kind: 'resume' | 'cr') =>
    req<{ file: FileItem }>(`/api/files/${fileId}/derive`, { method: 'POST', body: JSON.stringify({ kind }) }),
  activeTranscriptions: (signal: AbortSignal) =>
    req<{ jobs: (TranscriptionStatus & { name: string })[] }>('/api/transcriptions', { signal, cache: 'no-store' }),
  transcribe: async (fileId: number, force = false, onProgress?: (job: TranscriptionStatus) => void) => {
    const url = '/api/files/' + fileId + '/transcribe';
    type Result = { file?: FileItem; job?: TranscriptionStatus };
    let response = await req<Result>(url, { method: 'POST', body: JSON.stringify({ force, background: true }) });
    while (response.job?.state === 'running') {
      onProgress?.(response.job);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      response = await req<Result>(url + '/' + response.job.id, { cache: 'no-store' });
    }
    if (!response.file) throw new Error('Résultat indisponible. Vérifiez les fichiers du salon.');
    return { file: response.file, notice: response.job ? transcriptionNotice(response.job) : 'Transcription disponible' };
  },
  // explorateur de documents
  folders: (signal?: AbortSignal) => req<{ folders: Folder[] }>('/api/folders', { signal }),
  createFolder: (name: string, parentId: number | null) =>
    req<{ folder: Folder }>('/api/folders', { method: 'POST', body: JSON.stringify({ name, parentId }) }),
  groupFiles: (name: string, targetId: number, source: number | File) => {
    if (typeof source === 'number') {
      return req<{ folder: Folder }>('/api/files/group', { method: 'POST', body: JSON.stringify({ name, targetId, sourceId: source }) });
    }
    const body = new FormData();
    body.append('name', name);
    body.append('targetId', String(targetId));
    body.append('file', source);
    return req<{ folder: Folder }>('/api/files/group', { method: 'POST', body });
  },
  patchFolder: (id: number, patch: { name?: string; parentId?: number | null }) =>
    req<{ folder: Folder }>(`/api/folders/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteFolder: (id: number, recursive: boolean) =>
    req<{ ok: boolean; deletedFolders?: number; deletedFiles?: number }>(
      `/api/folders/${id}?recursive=${recursive ? '1' : '0'}`,
      { method: 'DELETE' },
    ),
  patchFile: (id: number, patch: { name?: string; folderId?: number | null }) =>
    req<{ file: FileItem }>(`/api/files/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteFile: (id: number) => req<{ ok: boolean }>(`/api/files/${id}`, { method: 'DELETE' }),
  fileDetail: (id: number) => req<{ file: FileItem; folderPath: Folder[]; history: FileEvent[] }>(`/api/files/${id}`),
  analyzeFile: (id: number) => req<{ file: FileItem }>(`/api/files/${id}/analyze`, { method: 'POST' }),
  documentResources: () => req<{ usedBytes: number; limits: { uploadBytes: number; audioUploadBytes: number; storageBytes: number }; queue: { pending: number; concurrency: number } }>('/api/documents/resources'),
  documentService: () => req<DocumentServiceHealth>('/api/documents/service'),
  events: (limit = 100) => req<{ events: FileEvent[] }>(`/api/events?limit=${limit}`),
  rtcConfig: () => req<{ iceServers: RTCIceServer[] }>('/api/rtc-config'),
};


export async function saveFile(file: Pick<MessageFile, 'id' | 'name'>): Promise<void> {
  saveBlob(await api.downloadFile(file.id), file.name);
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
