export type Role = 'superadmin' | 'admin' | 'member';
export interface RoomApiToken { id: string; name: string; prefix: string; roomId: number; createdBy: number; createdAt: number; expiresAt: number; revokedAt: number | null; lastUsedAt: number | null; scopes: string[] }

export interface MiniAppSummary {
  id: string; kind: 'site' | 'form' | 'availability' | 'zip-site'; title: string; description: string; creatorId: number;
  createdAt: number; expiresAt: number; state: 'active' | 'closed' | 'expired' | 'deleted'; responseCount: number;
}
export type MiniAppAnswers = Record<string, string | string[] | number | null>;
export interface MiniAppQuestion { id: string; label: string; type: 'text' | 'long-text' | 'single-choice' | 'multiple-choice' | 'date' | 'number'; required: boolean; options: string[] }
export interface MiniAppSlot { id: string; startsAt: number; durationMinutes: number }
export interface MiniAppDetail {
  app: MiniAppSummary;
  spec: { kind: MiniAppSummary['kind']; title: string; description: string; accent: string; questions?: MiniAppQuestion[]; slots?: MiniAppSlot[]; timeZone?: string; archive?: { entryPoint: string; files: number; bytes: number } };
  canManage: boolean; ownAnswers: MiniAppAnswers | null;
  results: { selectedSlot: string | null; slots: (MiniAppSlot & { yes: number; maybe: number; no: number })[];
    responses: { userId: number; name: string; answers: MiniAppAnswers; updatedAt: number }[] };
}

export interface User {
  id: number;
  name: string;
  isBot: boolean;
  role?: Role;
  avatar?: string | null;
  online?: boolean;
  mentionable?: boolean;
}

export interface Room {
  id: number;
  name: string;
  archivedAt: number | null;
}

export interface RoomSession {
  user: User & { role: Role };
  roomId: number | null;
  rooms: Room[];
}

export interface RoomMember extends User {
  email: string | null;
  role: Role;
  temporaryPasswordExpiresAt?: number | null;
}

export interface PasswordChangeChallenge {
  passwordChangeRequired: true;
  changeToken: string;
  expiresAt: number;
}

export interface TemporaryPassword {
  member: RoomMember;
  login: string;
  temporaryPassword: string;
  expiresAt: number;
}

export interface RoomInvitation {
  id: number;
  email: string;
  role: 'member' | 'admin';
  expiresAt: number;
}

export interface MessageFile {
  callId?: number | null;
  sourceFileId?: number | null;
  artifact?: MeetingArtifact['kind'] | null;
  id: number;
  name: string;
  size: number;
  mime: string;
  createdAt: string;
  analysis?: FileItem['analysis'];
}

export interface Message {
  calendarSuggested?: boolean;
  id: number;
  content: string;
  createdAt: string;
  user: User;
  files: MessageFile[];
  apps?: MiniAppSummary[];
  mentions?: Mention[];
}

export interface CalendarInput {
  title: string;
  description: string;
  kind: 'event' | 'deadline';
  localStart: string;
  allDay: boolean;
  timeZone: string;
  durationMinutes: number;
}

export interface CalendarItem extends CalendarInput {
  id: string;
  startsAt: number;
  endsAt: number;
  sourceMessageId: number | null;
  sourceUrl: string | null;
  createdBy: number;
  canEdit: boolean;
}

export interface CalendarDraft extends CalendarInput {
  id: string;
  startsAt: number;
  sourceUrl?: string;
  sourceText: string;
  warnings: string[];
  existing: CalendarItem | null;
}

export interface CalendarHistoryDraft extends Omit<CalendarDraft, 'existing'> {
  messageId: number;
  senderName: string;
  messageCreatedAt: number;
  groupKey: string;
}

export interface CalendarHistoryPage {
  proposals: CalendarHistoryDraft[];
  scanned: number;
  duplicates: number;
  through: number;
  nextBefore: number;
  hasMore: boolean;
}

export interface CalendarHistoryResult {
  draftId: string;
  status: 'created' | 'existing' | 'meeting';
  item?: CalendarItem;
  meetingId?: number;
}

export interface MessageReceipt {
  messageId: number;
  received: number;
  read: number;
}

export interface UnreadMessages {
  count: number;
  firstId: number | null;
}

export interface SecurityPolicy {
  detection: 'block' | 'anonymize' | 'ask';
  modelErrors: 'fail-closed' | 'fail-open';
  version: number;
}

export interface SecurityReview {
  id: string;
  expiresAt: number;
  policyVersion: number;
  types: string[];
  count: number;
  maxScore: number | null;
  sources: { kind: 'question' | 'history' | 'documents' | 'agenda' | 'instructions' | 'context'; count: number }[];
  rememberedCount: number;
}

export interface SecurityState {
  policy: SecurityPolicy;
  health: { available: boolean; error: string | null };
  reviews: SecurityReview[];
  remembered: number;
}

export interface ConversationActivity {
  typing: Pick<User, 'id' | 'name'>[];
  assistantResponding: boolean;
}

export interface Mention {
  start: number;
  end: number;
  userId: number | null;
}

export interface MentionNotification {
  id: number;
  messageId: number;
  kind: 'member' | 'room';
  senderName: string;
  preview: string;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationPage {
  notifications: MentionNotification[];
  unread: number;
  nextBefore: number | null;
}

export interface FileNotice {
  id: number;
  fileId: number | null;
  callId: number | null;
  name: string;
  state: 'running' | 'done' | 'failed';
  stage: 'added' | 'queued' | 'analysis' | 'upload' | 'assembly' | 'transcription' | 'report' | 'summary';
  updatedAt: number;
  readAt: number | null;
  result: MeetingArtifact | null;
}

export interface FileItem {
  callId?: number | null;
  sourceFileId?: number | null;
  artifact?: MeetingArtifact['kind'] | null;
  id: number;
  name: string;
  size: number;
  mime: string;
  createdAt: string;
  updatedAt: string | null;
  messageId: number | null;
  folderId: number | null;
  user: { id: number; name: string };
  analysis?: { status: 'media' | 'pending' | 'processing' | 'ready' | 'blocked'; error: string | null; issue?: DocumentIssue | null };
}

export interface DocumentIssue {
  stage: 'extraction';
  category: 'service' | 'document' | 'limit' | 'unsupported' | 'unknown';
  code: string;
  title: string;
  message: string;
  action: string;
  retryable: boolean;
  diagnostic?: { httpStatus?: number; networkCode?: string };
}

export interface DocumentServiceHealth {
  available: boolean;
  checkedAt: string;
  version: string | null;
  issue: DocumentIssue | null;
}

export type FileColumn = 'name' | 'date' | 'size';

export interface FileSort {
  column: FileColumn;
  direction: 'asc' | 'desc';
}

export interface FileFilters {
  name?: string;
  dateFrom?: string;
  dateTo?: string;
  minSizeKiB?: number;
  maxSizeKiB?: number;
}

export interface DocumentIds {
  fileIds: number[];
  folderIds: number[];
}

type MoveItem = { kind: 'file' | 'folder'; id: number };

export type MoveDecision = MoveItem & (
  { action: 'skip' } | { action: 'rename'; name: string } | { action: 'replace'; token: string; name?: string }
);

export type MoveConflict = MoveItem & {
  sourceName: string;
  name: string;
  existing: number;
  reason: 'destination' | 'planned' | 'selection';
  replaceToken: string | null;
  changed: boolean;
};

export interface Folder {
  id: number;
  name: string;
  parentId: number | null;
  createdAt: string;
  updatedAt: string | null;
  createdBy: User;
}

export interface FileEvent {
  id: number;
  fileId: number | null;
  folderId: number | null;
  action: string;
  detail: string;
  createdAt: string;
  user: User;
}

export interface CallParticipant {
  id: number;
  name: string;
  isBot: boolean;
}

export interface SttCounters {
  sent: number;
  completed: number;
  running: number;
  failed: number;
  bytes: number;
  seconds: number;
  missingDuration: number;
  costLabel: string;
  costUsd: number | null;
}

export interface CallStt {
  configured: boolean;
  rateUsdPerMinute: number | null;
  usage: {
    recordingId: string;
    total: SttCounters;
    streams: (SttCounters & { microphone: number; name: string })[];
  } | null;
}

export interface CallRecording {
  mode?: 'server' | 'browser';
  microphones?: number[];
  microphoneLimit?: number;
  segmentSeconds?: number;
  id: string;
  startedBy: CallParticipant;
  startedAt: number;
}

export interface RecentRecording {
  callId: number;
  title: string;
  meetingId: number | null;
  createdAt: number;
  owner: string;
  segments: number;
  bytes: number;
  state: 'ready' | 'pending' | 'assembling' | 'missing';
  file: { id: number; name: string; size: number } | null;
  copyId: string | null;
}

export interface CallInfo {
  id: number;
  title: string;
  meetingId: number | null;
  startedBy: CallParticipant;
  participants: CallParticipant[];
  active: boolean;
  recording: CallRecording | null;
  assistantEnabled?: boolean;
}

export type MeetingResponse = 'pending' | 'accepted' | 'tentative' | 'declined';

export interface MeetingArtifact {
  callId?: number | null;
  sourceFileId?: number | null;
  id: number;
  name: string;
  mime: string;
  size: number;
  kind: 'recording' | 'transcript' | 'report' | 'summary';
}

export interface MeetingInput {
  title: string;
  agenda: string;
  startsAt: number;
  durationMinutes: number;
  timeZone: string;
  participantIds: number[];
}

export interface MeetingContactInvitation {
  id: number;
  email?: string;
  expiresAt: number;
}

export interface Meeting extends Omit<MeetingInput, 'participantIds'> {
  id: number;
  organizerId: number;
  participants: { id: number; name: string; response: MeetingResponse }[];
  pendingContacts: MeetingContactInvitation[];
  present: { id: number; name: string }[];
  artifacts: MeetingArtifact[];
  status: 'scheduled' | 'live' | 'held' | 'past' | 'cancelled';
  canEdit: boolean;
  canManageParticipants: boolean;
  canEnter: boolean;
}

export interface MeetingDraft extends Pick<MeetingInput, 'title' | 'agenda' | 'durationMinutes' | 'participantIds'> {
  localStart: string | null;
}

export type AgendaAssistantResponse =
  | { kind: 'draft'; draft: MeetingDraft; unresolved: string[] }
  | { kind: 'results'; meetings: Meeting[]; total: number; answer: string }
  | { kind: 'clarify'; answer: string };

export interface AdminStats {
  calls?: { total: number; active: number };
  users: { total: number; online: number };
  messages: number;
  files: { count: number; bytes: number };
  llm: {
    calls: number;
    errors: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd: number;
    priceKnown: boolean;
    byCommand: { command: string; calls: number; tokens: number; costUsd: number }[];
    byModel: { model: string; calls: number; tokens: number; costUsd: number }[];
    byDay: { day: string; calls: number; tokens: number; costUsd: number }[];
  };
}

export interface LivePassage {
  microphones?: number;
  id: string;
  at: number;
  author: string | null;
  text: string | null;
  failed: number;
}

export interface LiveDecision {
  texte: string;
  source: string;
  confirme: boolean;
  editedBy?: string;
}

export interface LiveAction extends Omit<LiveDecision, 'texte'> {
  action: string;
  responsable: string | null;
  echeance: string | null;
}

export interface LiveMeeting {
  passages: LivePassage[];
  documents: MeetingArtifact[];
  stats: { segments: number; transcribed: number; failed: number };
  draft: {
    revision: number;
    updatedAt: number;
    synthese: string;
    decisions: LiveDecision[];
    actions: LiveAction[];
  };
  question: string | null;
  enabled: boolean;
  stt: boolean;
  llm: boolean;
  status: 'waiting' | 'updating' | 'blocked' | 'error';
}

export interface LiveEdit {
  revision: number;
  section: 'decisions' | 'actions';
  index: number;
  text: string;
  claim?: boolean;
  deadline?: string;
}
