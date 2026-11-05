/**
 * The first user message in a session file — parsed from a *bounded* head read.
 *
 * The sidebar and the top bar label a session with its first user message. That
 * was read from a 5 KB head window, which fails two ways:
 *
 * - the window cuts the line in half, so `JSON.parse` throws and the message is
 *   silently skipped (a long first prompt, or any prompt with a big attachment);
 * - the message simply starts past 5 KB (sessions with many `model_change` /
 *   `custom_message` entries before the first prompt).
 *
 * Both produced the literal string `"(no messages)"` in the session list. On the
 * maintainer's own 614 sessions that was **103** rows (17%): 15 with the message
 * beyond the window, 33 truncated mid-line, 55 genuinely message-less (metadata
 * plus `custom_message` only).
 *
 * This module is the pure half: it scans text the caller already read and only
 * accepts *complete* lines. `lib/session-reader.ts` retries with a bigger window
 * when the small one finds nothing.
 *
 * Dependency-free so `npm test` can load it.
 */

/** Hard cap for the retry read. A first prompt longer than this stays unnamed. */
export const FIRST_MESSAGE_SCAN_BYTES = 256 * 1024;

/** What the API substitutes when a session has no user message at all. */
export const NO_MESSAGES_PLACEHOLDER = "(no messages)";

function textFromContent(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const typed = block as { type?: unknown; text?: unknown };
    if (typed.type === "text" && typeof typed.text === "string") return typed.text;
  }
  return null;
}

/**
 * First non-empty user message in `text`, or `null`.
 *
 * `completeTail` must be false when `text` ends mid-line (a bounded read): the
 * final fragment is then dropped instead of being treated as malformed.
 */
export function firstUserMessageFromText(text: string, completeTail = true): string | null {
  if (typeof text !== "string" || text === "") return null;
  const lines = text.split("\n");
  const lastIndex = lines.length - 1;
  for (let i = 0; i < lines.length; i++) {
    // The header is line 0; messages start after it.
    if (i === 0) continue;
    const line = lines[i].trim();
    if (!line) continue;
    if (!completeTail && i === lastIndex) return null; // fragment, not a line
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as { type?: unknown; message?: unknown };
    if (record.type !== "message") continue;
    const message = record.message as { role?: unknown; content?: unknown } | undefined;
    if (!message || message.role !== "user") continue;
    const text = textFromContent(message.content);
    const trimmed = text?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

/**
 * True when a session-list `firstMessage` is the API's placeholder rather than
 * real content. The UI must not print it as a session name.
 */
export function isPlaceholderFirstMessage(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === "" || value.trim() === NO_MESSAGES_PLACEHOLDER;
}
