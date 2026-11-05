/**
 * Tail read of a `*_output.md` artifact written by pi-subagents.
 *
 * The drill-down route can show a child's final output, but an output file is
 * *not* bounded by the extension: `DEFAULT_MAX_OUTPUT` is 200 KB (and it is a
 * configuration knob). Returning one in full would put a caller-controlled
 * payload in a JSON response whose whole point is to stay small, so this module
 * reads a **tail window** instead — one `open` + `fstat` + a single positioned
 * `readSync`, never `readFileSync`.
 *
 * Two boundaries matter and both are handled here, not at the call site:
 *
 * 1. **Bytes are not characters.** A window that starts in the middle of a
 *    multi-byte UTF-8 sequence would decode to a leading U+FFFD — a visible
 *    replacement glyph at the top of every truncated page. The window start is
 *    advanced past continuation bytes (`10xxxxxx`) instead.
 * 2. **The file is written while we read it.** A child that is still running can
 *    be mid-`write()`, so the tail of the buffer may hold a partial sequence.
 *    A trailing incomplete sequence is dropped rather than decoded to U+FFFD.
 *
 * `bytes` is always the **whole file's** size, so a caller can render
 * "showing the last 32 KB of 210 KB" from the response alone.
 *
 * Kept free of SDK / route imports (only `node:*`) so `npm test` can load it.
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isAbsolute } from "node:path";

/** Smallest tail window the route accepts. */
export const OUTPUT_TAIL_MIN_BYTES = 4096;
/** Largest tail window the route accepts, and the hard read ceiling. */
export const OUTPUT_TAIL_MAX_BYTES = 64 * 1024;
/** Default tail window: enough for a report, small enough for a detail page. */
export const OUTPUT_TAIL_DEFAULT_BYTES = 32 * 1024;

export interface OutputTail {
  text: string;
  /** The window did not start at byte 0, so the head of the file is missing. */
  truncated: boolean;
  /** Whole-file size in bytes (not the window size). */
  bytes: number;
}

/** The server-side facts needed to name an output artifact. */
export interface OutputArtifactKey {
  runId: string;
  agent: string;
  childIndex: number;
}

const OUTPUT_SUFFIX = "_output.md";

/**
 * Read at most `maxBytes` from the end of a file.
 *
 * Returns `null` when the path is missing, is not a regular file, or cannot be
 * opened — the caller degrades to "no output", it never fails the request. The
 * only throw is a programmer error: a non-absolute path (a caller value must
 * never reach a path builder; see `lib/subagent-artifacts.ts` for the same rule).
 *
 * `maxBytes` is clamped into `[1, OUTPUT_TAIL_MAX_BYTES]`: the route validates it
 * against `OUTPUT_TAIL_MIN_BYTES..OUTPUT_TAIL_MAX_BYTES` first, so the clamp is a
 * backstop, not the boundary.
 */
export function readOutputTail(filePath: string, maxBytes: number): OutputTail | null {
  if (!isAbsolute(filePath)) {
    throw new Error(`readOutputTail requires an absolute path, got "${filePath}"`);
  }
  const budget = clampBytes(maxBytes);

  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const stats = fstatSync(fd);
    if (!stats.isFile()) return null;

    const size = stats.size;
    if (size === 0) return { text: "", truncated: false, bytes: 0 };

    const start = Math.max(0, size - budget);
    const window = Buffer.allocUnsafe(size - start);
    const filled = readFully(fd, window, start);
    const buffer = filled === window.length ? window : window.subarray(0, filled);

    // A short read at `start === 0` would silently lose the tail, so only a
    // window that really begins past byte 0 claims to be truncated.
    const truncated = start > 0 || filled < window.length;
    return { text: decodeWindow(buffer), truncated, bytes: size };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Candidate file names for a child's output artifact, most specific first.
 *
 * Both are built **only** from values the server read out of
 * `*_meta.json` — a client never supplies a name fragment, so nothing here can
 * be steered at a different file. `_<idx>_output.md` is tried before the
 * index-less form because `childIndex` defaults to `0` when the name carries no
 * index (see `parseChildIndex()` in `lib/subagent-artifacts.ts`).
 */
export function outputArtifactCandidates(key: OutputArtifactKey): string[] {
  if (!key || typeof key.runId !== "string" || !key.runId) return [];
  if (!Number.isInteger(key.childIndex) || key.childIndex < 0) return [];
  const agent = typeof key.agent === "string" ? key.agent : "";
  // Defensive only: the caller compares these against real directory entries,
  // so a separator could not escape anywhere — but a name with one is never a
  // real artifact name either, and `..` must not silently match something.
  if (/[/\\]/.test(agent) || agent.includes("..")) return [];

  const stems: string[] = [];
  if (agent) {
    stems.push(`${key.runId}_${agent}_${key.childIndex}`);
    // The index-less form is child 0's name (`parseChildIndex()` reports 0 for a
    // name without an index), so it is never a candidate for a later child.
    if (key.childIndex === 0) stems.push(`${key.runId}_${agent}`);
  } else if (key.childIndex === 0) {
    stems.push(key.runId);
  }
  const names = stems.map((stem) => `${stem}${OUTPUT_SUFFIX}`);
  return [...new Set(names)];
}

/**
 * Pick the artifact name out of a directory listing.
 *
 * Equality against the listing — never a path join of caller data — so a
 * `runId`/`agent` that does not correspond to a real file simply yields `null`.
 */
export function matchOutputArtifactName(
  fileNames: readonly string[],
  key: OutputArtifactKey,
): string | null {
  const candidates = outputArtifactCandidates(key);
  if (candidates.length === 0) return null;
  for (const candidate of candidates) {
    if (fileNames.includes(candidate)) return candidate;
  }
  return null;
}

/** An output artifact this child's meta matches must end with `_output.md`. */
export function isOutputArtifactName(fileName: string): boolean {
  return fileName.endsWith(OUTPUT_SUFFIX);
}

function clampBytes(maxBytes: number): number {
  if (!Number.isFinite(maxBytes)) return OUTPUT_TAIL_DEFAULT_BYTES;
  const floored = Math.floor(maxBytes);
  if (floored < 1) return 1;
  if (floored > OUTPUT_TAIL_MAX_BYTES) return OUTPUT_TAIL_MAX_BYTES;
  return floored;
}

/** A single `readSync` may return less than asked even for a regular file. */
function readFully(fd: number, buffer: Buffer, position: number): number {
  let total = 0;
  while (total < buffer.length) {
    const read = readSync(fd, buffer, total, buffer.length - total, position + total);
    if (read <= 0) break;
    total += read;
  }
  return total;
}

/**
 * Decode a byte window that may start and end mid-character.
 *
 * Leading continuation bytes are dropped (the character they belonged to started
 * before the window); a trailing incomplete sequence is dropped too (the writer
 * has not finished it yet). Invalid bytes *inside* the window still decode to
 * U+FFFD — that is a real corruption in the file, not an artifact of windowing.
 */
function decodeWindow(buffer: Buffer): string {
  let start = 0;
  while (start < buffer.length && start < 3 && (buffer[start] & 0xc0) === 0x80) start += 1;

  let end = buffer.length;
  let walked = 0;
  while (walked < 3 && end - 1 - walked >= start) {
    const byte = buffer[end - 1 - walked];
    if ((byte & 0xc0) === 0x80) {
      walked += 1;
      continue;
    }
    const needed = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    if (needed > walked + 1) end = end - 1 - walked;
    break;
  }

  return buffer.toString("utf8", start, end);
}
