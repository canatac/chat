import { z } from 'zod';

export interface Passage {
  id: string;
  at: number;
  author: string | null;
  text: string | null;
  failed: number;
}

const label = z.string().trim().min(1).max(400);
const source = z.string().regex(/^[sm]\d+$/);
const decision = z.object({ texte: label, confirme: z.boolean(), source });
const action = z.object({ action: label, responsable: z.string().max(100).nullable(), echeance: z.string().max(100).nullable(),
  confirme: z.boolean(), source });
export const responseSchema = z.object({
  contexteCompris: z.boolean(),
  synthese: z.string().trim().max(2400),
  decisions: z.array(decision).max(12),
  actions: z.array(action).max(12),
  question: z.string().max(500).nullable(),
  commentaire: z.string().max(500).nullable(),
});

// Les champs d'édition ne sont jamais lus dans une réponse du fournisseur.
const correction = { editedBy: z.string().optional() };
const notes = z.object({
  revision: z.number(), updatedAt: z.number(), publishedAt: z.number(), lastAnswer: z.number(), lastSegment: z.number(),
  synthese: z.string(), decisions: z.array(decision.extend(correction)),
  actions: z.array(action.extend({ ...correction, claimedBy: z.number().int().positive().optional() })),
});
export type Notes = z.infer<typeof notes>;

export function readNotes(json?: string): Notes {
  try {
    const saved = notes.safeParse(JSON.parse(json || '{}'));
    if (saved.success) return saved.data;
  } catch { /* Ancien brouillon illisible, l'audio reste disponible. */ }
  return { revision: 0, updatedAt: 0, publishedAt: 0, lastAnswer: 0, lastSegment: 0,
    synthese: '', decisions: [], actions: [] };
}

export function references(draft: Notes) {
  return [...draft.decisions, ...draft.actions].map(row => row.source);
}

export const editSchema = z.object({
  revision: z.number().int().positive(), section: z.enum(['decisions', 'actions']),
  index: z.number().int().min(0).max(11), text: label,
  claim: z.boolean().optional(), deadline: z.string().trim().max(100).optional(),
}).strict();

export function editNotes(draft: Notes, change: z.infer<typeof editSchema>, name: string, userId?: number): Notes | undefined {
  if (change.revision !== draft.revision) return;
  const next = { ...draft, revision: draft.revision + 1, updatedAt: Date.now() };
  if (change.section === 'decisions') {
    const row = draft.decisions[change.index];
    if (!row) return;
    next.decisions = draft.decisions.slice();
    next.decisions[change.index] = { ...row, texte: change.text, confirme: true, editedBy: name };
  } else {
    const row = draft.actions[change.index];
    if (!row) return;
    next.actions = draft.actions.slice();
    next.actions[change.index] = { ...row, action: change.text, echeance: change.deadline || null,
      responsable: change.claim ? name : null, confirme: !!change.claim, editedBy: name };
    if (change.claim && userId) next.actions[change.index].claimedBy = userId;
    else delete next.actions[change.index].claimedBy;
  }
  return next;
}

function preserve<T extends { source: string; editedBy?: string }>(before: T[], suggested: T[], key: (row: T) => string) {
  const locked = before.filter(row => row.editedBy);
  const added = suggested.filter(row => !locked.some(edit => edit.source === row.source || key(edit) === key(row)));
  return [...locked, ...added].slice(0, 12);
}

export function reviseNotes(before: Notes, value: z.infer<typeof responseSchema>, evidence: Passage[]): Notes {
  const byId = new Map(evidence.filter(row => row.text).map(row => [row.id, row]));
  const valid = (row: { source: string }) => byId.has(row.source);
  const actions = value.actions.filter(valid).map(row => {
    const quote = byId.get(row.source)!;
    // Même une piste individuelle peut provenir d’un micro partagé. Une mention, un nom inventé ou une sollicitation
    // ne constituent pas une acceptation, même si le modèle affirme le contraire.
    const accepted = quote.author && row.confirme && quote.author === row.responsable
      && value.actions.filter(item => item.source === row.source).length === 1
      && /^@assistant[,\s]+je (?:m['’]en charge|prends (?:en charge |la |le |les )|vais m['’]en occuper)/iu.test(quote.text!.trim())
      && !/[?]|\b(?:si|sauf|mais)\b/iu.test(quote.text!);
    return { ...row, responsable: accepted ? quote.author : null, confirme: !!accepted };
  });
  return { ...before, revision: before.revision + 1, updatedAt: Date.now(), synthese: value.synthese,
    decisions: preserve(before.decisions, value.decisions.filter(valid), row => row.texte),
    actions: preserve(before.actions, actions, row => row.action) };
}
