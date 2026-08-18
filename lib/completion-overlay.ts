import type { AgentMessage } from "./types";

/**
 * Completion-time truncation guard (see docs/message-completion-truncation-fix-plan.md).
 *
 * The session file is the durable baseline, but it can momentarily hold a
 * partial assistant message while pi finishes flushing. The SSE `message_end`
 * event already carries the complete message; this overlay lets a file-backed
 * reload prefer that complete version for a short grace window instead of
 * clobbering it with the truncated file copy.
 *
 * Kept dependency-free (type-only imports) so it is unit-testable under
 * `node --test`.
 */

/** How long a just-completed SSE message stays authoritative over the file. */
export const COMPLETION_OVERLAY_GRACE_MS = 5_000;

export interface CompletionOverlayEntry {
  observedAt: number;
  message: AgentMessage;
}

/**
 * Stable key linking a just-completed assistant message to its (possibly
 * partial) file counterpart. The partial file version and the complete SSE
 * version belong to the same message and share the same role + timestamp, so
 * they resolve to the same key without depending on the file entry id.
 */
export function completionOverlayKey(message: AgentMessage): string | null {
  if (message.role !== "assistant") return null;
  const ts = (message as { timestamp?: unknown }).timestamp;
  if (typeof ts !== "number") return null;
  return `assistant:${ts}`;
}

function sameMessageValue(left: AgentMessage, right: AgentMessage): boolean {
  const lt = (left as { timestamp?: unknown }).timestamp;
  const rt = (right as { timestamp?: unknown }).timestamp;
  if (typeof lt !== "number" || typeof rt !== "number" || lt !== rt) return false;
  if (left.role !== right.role) return false;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

/**
 * Apply the completion overlay to a file-backed message list. For each message
 * whose key is in the overlay, the SSE-delivered complete message wins over a
 * (possibly truncated) file version during the grace window. Each entry is
 * cleared once the file catches up (equal content) or the window expires.
 *
 * Returns the same array reference when nothing changed.
 */
export function applyCompletionOverlay(
  messages: AgentMessage[],
  overlay: Map<string, CompletionOverlayEntry>,
  now: number,
): AgentMessage[] {
  if (overlay.size === 0) return messages;
  let changed = false;
  const next = messages.map((message) => {
    const key = completionOverlayKey(message);
    if (!key) return message;
    const entry = overlay.get(key);
    if (!entry) return message;
    if (now - entry.observedAt > COMPLETION_OVERLAY_GRACE_MS) {
      overlay.delete(key);
      return message;
    }
    if (sameMessageValue(entry.message, message)) {
      // File caught up — the complete version is now durable; drop the overlay.
      overlay.delete(key);
      return message;
    }
    // File version differs (likely truncated) — keep the complete SSE message.
    changed = true;
    return entry.message;
  });
  return changed ? next : messages;
}
