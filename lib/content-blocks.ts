/**
 * Content-block shape guard.
 *
 * A message's `content` array crosses three trust boundaries (the session JSONL,
 * the SSE payload, and extension-injected `message_end`), and the streaming
 * reducer can legitimately hand us a slot with no block at all: the wire format
 * is delta-only, so after a head-truncated replay the first delta arrives for a
 * `contentIndex` the client never saw a `*_start` for.
 *
 * Every consumer used to assume `block.type` was always readable, so one
 * malformed or hole slot threw `Cannot read properties of undefined (reading
 * 'type')` straight through the route error boundary and blanked the whole app
 * (`app/error.tsx` → "页面出错了"). Rendering must degrade to one message, never
 * to the shell.
 *
 * Dependency-free (type-only import) so `npm test` can load it directly.
 */

import type { AssistantContentBlock } from "./types";

/** True for any non-null object with a string discriminant. */
export function isContentBlock(value: unknown): value is AssistantContentBlock {
  return (
    typeof value === "object"
    && value !== null
    && typeof (value as { type?: unknown }).type === "string"
  );
}

/**
 * True for the placeholder the streaming reducer inserts over a skipped index.
 * It exists only to keep `content` dense (index alignment with the server's
 * `contentIndex`); renderers and text extraction drop it.
 */
export function isPaddingBlock(value: unknown): boolean {
  return isContentBlock(value) && (value as { padding?: unknown }).padding === true;
}
