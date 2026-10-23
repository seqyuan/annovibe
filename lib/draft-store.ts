export interface ChatDraft {
  value: string;
}

/**
 * Per-session composer drafts.
 *
 * ChatWindow is keyed by session, so switching sessions unmounts ChatInput and
 * would otherwise drop whatever the user typed. A module-level map survives
 * that remount (and Next.js hot reload keeps the module instance in dev).
 *
 * Text only: attachments (base64 images/documents) are intentionally not
 * retained — they are large and are restored explicitly after a failed send by
 * `useAgentSession` instead.
 */
const drafts = new Map<string, ChatDraft>();

export function getDraft(key: string | null | undefined): ChatDraft | null {
  if (!key) return null;
  const draft = drafts.get(key);
  return draft ? { ...draft } : null;
}

export function setDraft(key: string | null | undefined, draft: ChatDraft): void {
  if (!key) return;
  if (!draft.value) {
    drafts.delete(key);
    return;
  }
  drafts.set(key, { ...draft });
}

export function clearDraft(key: string | null | undefined): void {
  if (!key) return;
  drafts.delete(key);
}

/** Move a draft when a placeholder session key becomes a real session id. */
export function rekeyDraft(from: string | null | undefined, to: string | null | undefined): void {
  if (!from || !to || from === to) return;
  const draft = drafts.get(from);
  if (!draft) return;
  if (!drafts.has(to)) drafts.set(to, draft);
  drafts.delete(from);
}
