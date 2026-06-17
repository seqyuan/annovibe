/**
 * Composer prompt history browsing.
 * Allows ↑/↓ in ChatInput to browse past prompts from the current session.
 */

export interface SessionBrowseState {
  cursor: number;
  draftSnapshot: string;
}

const browseStateBySession = new Map<string, SessionBrowseState>();

function ensure(sessionId: string): SessionBrowseState {
  let state = browseStateBySession.get(sessionId);
  if (!state) {
    state = { cursor: -1, draftSnapshot: "" };
    browseStateBySession.set(sessionId, state);
  }
  return state;
}

export function derivePromptHistory(messages: readonly { role: string; text: string }[]): string[] {
  const out: string[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user") continue;
    const text = message.text.trim();
    if (!text) continue;
    out.push(text);
  }
  return out;
}

export function browsePromptHistoryBackward(
  sessionId: string | null | undefined,
  currentDraft: string,
  history: readonly string[],
): string | null {
  if (!sessionId || history.length === 0) return null;

  const state = ensure(sessionId);
  if (state.cursor === -1) {
    state.draftSnapshot = currentDraft;
    state.cursor = 0;
  } else if (state.cursor < history.length - 1) {
    state.cursor += 1;
  } else {
    return null;
  }

  return history[state.cursor] ?? null;
}

export function browsePromptHistoryForward(
  sessionId: string | null | undefined,
  history: readonly string[],
): { text: string; returnedToPresent: boolean } | null {
  if (!sessionId) return null;

  const state = browseStateBySession.get(sessionId);
  if (!state || state.cursor === -1) return null;

  if (state.cursor > 0) {
    state.cursor -= 1;
    return { text: history[state.cursor] ?? "", returnedToPresent: false };
  }

  const text = state.draftSnapshot;
  state.cursor = -1;
  state.draftSnapshot = "";
  return { text, returnedToPresent: true };
}

export function isBrowsingPromptHistory(sessionId: string | null | undefined): boolean {
  if (!sessionId) return false;
  const state = browseStateBySession.get(sessionId);
  return (state?.cursor ?? -1) >= 0;
}

export function resetPromptHistoryBrowse(sessionId: string | null | undefined): void {
  if (!sessionId) return;
  browseStateBySession.set(sessionId, { cursor: -1, draftSnapshot: "" });
}
