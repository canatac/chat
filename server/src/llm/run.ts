import type { Config } from '../config.js';
import type { DB } from '../db.js';
import { askLLM, llmConfigured } from './index.js';
import { handleLinkCommand } from './link.js';
import { COMMAND_HELP } from './commands.js';
import { buildDocumentUserMessage, buildSystemPrompt, buildUserMessage, formatContext, parseCommand, supportsDocuments } from './commands.js';
import { buildDocsSection, retrieveRelevantChunks } from './rag.js';
import { costUsd, type Usage } from './pricing.js';
import type { ChatMessage } from './providers.js';
import { DOCUMENT_LIMITS, DocumentError } from '../documents/limits.js';
import { SecurityBlocked } from '../security/ai-guard.js';
import { MiniAppError } from '../miniapps/schema.js';
import { wantsMiniApp } from '../miniapps/generate.js';

export interface CommandDeps {
  db: DB;
  config: Config;
  uploadsDir: string;
  userId: number;
  liveCallId?: number;
  postBot: (content: string) => void;
  onResponseActivity?: (active: boolean) => void;
  createMiniApp?: (prompt: string, documents: string) => Promise<void>;
}

export async function handleCommand(
  deps: CommandDeps,
  msg: { id: number; content: string },
): Promise<void> {
  const cmd = parseCommand(msg.content);
  if (!cmd) return;
  if (/^(aide|help)\s*$/i.test(cmd.arg)) { deps.postBot(COMMAND_HELP); return; }
  const media = /^(?:importe|télécharge)\s+(https?:\/\/\S+)([\s\S]*)$/i.exec(cmd.arg);
  if (media) { await handleLinkCommand(deps, msg, media[1] + media[2]); return; }
  if (!llmConfigured(deps.config)) {
    deps.postBot('LLM non configuré côté serveur : définir LLM_PROVIDER, LLM_MODEL et LLM_API_KEY/LLM_BASE_URL dans le .env.');
    return;
  }
  const baseUsage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const record = (usage: Usage, error: string | null) => {
    deps.db.insertUsage({
      userId: deps.userId,
      messageId: msg.id,
      command: cmd.name,
      provider: deps.config.LLM_PROVIDER,
      model: deps.config.LLM_MODEL ?? '',
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      costUsd: costUsd(usage, deps.config.LLM_MODEL ?? '', deps.config),
      error,
    });
  };
  deps.onResponseActivity?.(true);
  try {
    const attached = deps.db.listFilesByMessage(msg.id);
    if (attached.length && supportsDocuments(cmd)) {
      const documents: string[] = [];
      let chars = 0;
      for (const file of attached) {
        await deps.config.documents?.waitReady(deps.db, file.id);
        const current = deps.db.getFileById(file.id);
        if (!current) throw new DocumentError(404, 'Le document sélectionné a été supprimé.');
        if (current.document_status !== 'ready') throw new DocumentError(422, current.document_error ?? 'Le document doit être extrait avant l’envoi à l’IA. Réessayer son analyse.');
        const text = deps.db.documentText(file.id);
        if (!text) throw new DocumentError(422, 'Le texte du document est indisponible. Réessayer son analyse.');
        const document = `--- ${current.name} ---\n${text}`;
        chars += document.length;
        if (chars > DOCUMENT_LIMITS.textChars) throw new DocumentError(413, 'Les documents sélectionnés dépassent 200 000 caractères. Réduire la sélection ou scinder les fichiers.');
        documents.push(document);
      }
      if (deps.createMiniApp && wantsMiniApp(cmd.arg)) { await deps.createMiniApp(cmd.arg, documents.join('\n\n')); return; }
      const messages: ChatMessage[] = [
        { role: 'system', content: buildSystemPrompt() },
        buildDocumentUserMessage(cmd, documents.join('\n\n')),
      ];
      const { text, usage } = await askLLM(deps.config, messages, { timeoutMs: 90000, userId: deps.userId });
      record(usage, null);
      deps.postBot(text);
      return;
    }
    if (deps.createMiniApp && wantsMiniApp(cmd.arg)) { await deps.createMiniApp(cmd.arg, ''); return; }
    const rows = deps.db.listMessagesJoined(deps.config.LLM_CONTEXT_MESSAGES, msg.id).reverse();
    const context = formatContext(rows);
    let docs = '';
    docs = buildDocsSection(retrieveRelevantChunks(deps.db, cmd.arg, deps.config.RAG_TOP_K));
    const call = deps.db.getActiveCall();
    if (call && call.id === deps.liveCallId) docs += '\n\n' + deps.db.recordingSegments.context(call.id);
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt() },
      buildUserMessage(cmd, context, docs),
    ];
    const { text, usage } = await askLLM(deps.config, messages, { timeoutMs: 90000, userId: deps.userId });
    record(usage, null);
    deps.postBot(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    record(baseUsage, message);
    if (err instanceof DocumentError) {
      deps.postBot(`Extraction du document — ${err.issue.title}\n\n${message}\n\nAction : ${err.issue.action}\n\nLe contrôle LinGuard n’a pas pu être effectué. Aucun contenu n’a été envoyé au fournisseur IA pour cette demande.`);
    } else if (err instanceof SecurityBlocked) {
      deps.postBot(`Contrôle LinGuard — envoi à l’IA interrompu\n\n${message}`);
    } else if (err instanceof MiniAppError) deps.postBot(`Mini-app — ${message}`);
    else deps.postBot(`Erreur lors de l'appel au LLM : ${message}`);
  } finally {
    deps.onResponseActivity?.(false);
  }
}
