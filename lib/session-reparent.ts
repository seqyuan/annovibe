/**
 * Reparenting a deleted session's children — pure logic + a bounded head read.
 *
 * `DELETE /api/sessions/[id]` re-attaches direct children to the deleted
 * session's own parent by rewriting their first JSONL line. That is display
 * metadata (`parentSession` has no effect on chat content), but the rewrite used
 * to be `writeFileSync(childPath, wholeFile)` — `open("w")` truncates first, so a
 * crash mid-write left a truncated session file and an append landing between our
 * read and write was lost.
 *
 * Two rules this module encodes:
 * - **Inspect cheaply, write rarely.** Almost every sibling is *not* a child, so
 *   the scan reads a bounded head (first line only) and the full content is read
 *   only for the few candidates that actually need a rewrite.
 * - **Decide purely.** `reparentSessionContent()` returns `null` when nothing has
 *   to change, so the caller never rewrites a file it did not have to touch.
 *
 * Kept free of SDK imports so `npm test` can load it directly.
 */

import { closeSync, openSync, readSync } from "node:fs";

/** Session headers are one short line; 64 KB is generous and bounded. */
export const SESSION_HEADER_HEAD_BYTES = 64 * 1024;

export interface SessionHeaderLine {
  type?: string;
  cwd?: string;
  parentSession?: string;
}

/** Session file names are `<timestamp>_<uuid>.jsonl`; the uuid is the session id. */
export function sessionIdFromFilePath(filePath: string): string | null {
  const match = filePath.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
  return match?.[1] ?? null;
}

/** POSIX-ish comparison: headers store absolute posix paths from pi. */
export function sameSessionPath(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false;
  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalize(left) === normalize(right);
}

/**
 * Read at most `maxBytes` and return the first complete line.
 * `null` means "cannot tell" (empty file, half-written header, unreadable) —
 * callers must skip rather than guess.
 */
export function readSessionHeaderLine(
  filePath: string,
  maxBytes: number = SESSION_HEADER_HEAD_BYTES,
): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buffer = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buffer, 0, maxBytes, 0);
    const head = buffer.toString("utf-8", 0, bytesRead);
    const newline = head.indexOf("\n");
    if (newline === -1) return null; // header longer than the window / half-write
    const line = head.slice(0, newline).trim();
    return line || null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function parseSessionHeaderLine(line: string): SessionHeaderLine | null {
  try {
    const parsed = JSON.parse(line) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const header = parsed as Record<string, unknown>;
    return {
      type: typeof header.type === "string" ? header.type : undefined,
      cwd: typeof header.cwd === "string" ? header.cwd : undefined,
      parentSession: typeof header.parentSession === "string" ? header.parentSession : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Returns the file content with its header repointed at `newParentPath`, or
 * `null` when the file does not point at `deletedPath` and needs no write.
 *
 * Only the first line changes; every other byte is preserved verbatim (including
 * a trailing newline or the lack of one).
 */
export function reparentSessionContent(
  content: string,
  deletedPath: string,
  newParentPath: string | undefined,
): string | null {
  const newline = content.indexOf("\n");
  const firstLine = (newline === -1 ? content : content.slice(0, newline)).trim();
  const rest = newline === -1 ? "" : content.slice(newline);
  const header = firstLine ? parseSessionHeaderLine(firstLine) : null;
  if (!header || header.type !== "session") return null;
  if (!sameSessionPath(header.parentSession, deletedPath)) return null;

  const parsed = JSON.parse(firstLine) as Record<string, unknown>;
  if (newParentPath) {
    parsed.parentSession = newParentPath;
  } else {
    // The deleted session was a root: the children become roots too. Leaving a
    // dangling `parentSession` would keep them buried under a file that no longer
    // exists.
    delete parsed.parentSession;
  }
  return `${JSON.stringify(parsed)}${rest}`;
}
