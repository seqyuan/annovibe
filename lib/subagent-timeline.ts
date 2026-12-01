/**
 * Subagent timeline projection — the read side of one child session's JSONL.
 *
 * A child session (`<parentBase>/<runId>/run-<N>/session.jsonl`) is a full pi
 * session file: the real sample on this machine is 734,545 B / 159 lines, with
 * single `toolResult` lines of 26 KB and `thinking` blocks of 4 KB. Feeding that
 * through `getSessionEntries()` / `resolveSessionTailPage()` is the wrong read:
 * the tail page is turn-aligned (`ALIGN_MAX_EXTRA = 40`) so `limit=50` returned
 * 90 messages / 348,887 B, and the skeleton cache (`MAX_SKELETON_FILES = 16`)
 * would be evicted by subagent browsing. So this module walks the file backwards
 * line by line and keeps only a bounded projection.
 *
 * Three invariants:
 *
 * 1. **Bounded read, not bounded file.** `readLinesBackwardSync()` reads 256 KB
 *    chunks from the tail (the sync variant: same chunk loop, no yield points —
 *    this projection stops inside the first chunk or two); the projection stops at the first of: enough items,
 *    `MAX_TIMELINE_CHARS` of preview text, `MAX_TIMELINE_BYTES_READ` of consumed
 *    lines. A 40-item page of an 734 KB child session costs one chunk.
 *    Limitation, deliberately not hidden: a single line larger than the chunk
 *    cannot be skipped without locating its start, so a 6 MB line *inside* the
 *    page costs a 6 MB walk backwards. `MAX_TIMELINE_BYTES_READ` is checked at
 *    line boundaries only. A budget stop is reported, never hidden: the
 *    projection carries `degraded: "budget"` and `hasEarlier: true`, and an
 *    empty page in that state still says earlier entries exist.
 * 2. **No payload bytes.** `text` comes from `text` / `thinking` strings only.
 *    An `image` block sets `hasMedia` and nothing else — `data` / `source.data`
 *    are never read, so base64 can never leak into a timeline response. A line
 *    over 64 KB has no text at all: `scanTopLevelFields()` gives `type` / `id` /
 *    `message.role` from the prefix and the item is flagged `truncated`.
 * 3. **Never throw on a half-written file.** A child session is written while we
 *    read it, so an unparsable line means "skip it", not "fail the request". The
 *    only throw is a programmer error: a non-absolute path.
 *
 * Classification table (`entry.type` / `message.role` → `kind`):
 *
 * | entry.type     | message.role | content                          | kind                 |
 * |----------------|--------------|----------------------------------|----------------------|
 * | session        | —            | —                                | (file head: stop)    |
 * | message        | user         | text / image blocks, or a string  | user                 |
 * | message        | assistant    | ≥1 toolCall, no text block        | toolCall (+toolName) |
 * | message        | assistant    | only thinking, no text/toolCall   | thinking             |
 * | message        | assistant    | any text block                    | assistant            |
 * | message        | toolResult   | text / image blocks               | toolResult (+isError)|
 * | message        | other        | `bashExecution`, `custom`, …      | entry                |
 * | custom_message | —            | string / blocks at entry level    | custom               |
 * | anything else  | —            | `model_change`, `compaction`, …   | entry                |
 *
 * Over-64 KB lines are classified from `type` / `message.role` only (no content
 * is available), so an assistant huge line is `assistant`, never `toolCall`.
 * "No text" means the collapsed preview is empty, not that the block is missing:
 * an assistant turn with whitespace-only text plus one toolCall is `toolCall`.
 *
 * Kept free of SDK imports (only `node:*` + `./session-tail.ts`) so `npm test`
 * can load it with node's type stripping.
 */

import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { readLinesBackwardSync, scanTopLevelFields } from "./session-tail.ts";
import type { BackwardLine, BackwardReadStats, ScanResult } from "./session-tail.ts";

/** Default preview length, in characters, after whitespace collapsing. */
export const TIMELINE_PREVIEW_CHARS = 240;
/** Budget for the summed preview text of one page. */
export const MAX_TIMELINE_CHARS = 64 * 1024;
/** Byte budget for the lines consumed by one page (checked at line boundaries). */
export const MAX_TIMELINE_BYTES_READ = 4 * 1024 * 1024;
/** Hard cap on `limit`; callers may ask for fewer, never for more. */
export const MAX_TIMELINE_ITEMS = 100;

export type SubagentTimelineKind =
  | "user"
  | "assistant"
  | "toolCall"
  | "toolResult"
  | "thinking"
  | "custom"
  | "entry";

export interface SubagentTimelineItem {
  entryId: string;
  kind: SubagentTimelineKind;
  toolName?: string;
  isError?: boolean;
  ts?: number;
  /**
   * Whitespace-collapsed preview, at most `previewChars` characters. Never
   * carries base64 and never carries the `data` / `source.data` of an image.
   */
  text?: string;
  /** The raw line exceeded 64 KB, so only the prefix scan is available. */
  truncated?: boolean;
  /** The entry holds an image block; the payload was dropped, only the flag is kept. */
  hasMedia?: boolean;
  /** Raw line size in bytes. */
  bytes: number;
}

export interface TimelineProjection {
  /** Oldest first — a UI can `map()` it directly. */
  items: SubagentTimelineItem[];
  hasEarlier: boolean;
  bytesRead: number;
  fileBytes: number;
  /**
   * Degraded signal. `items` is empty for the first two; `budget` says the page
   * is short (sometimes empty) because a read budget stopped the walk before the
   * file head — earlier entries exist, they are just not fetchable this way.
   * Closed set, mutually exclusive, priority `unreadable` > `empty` > `budget`.
   */
  degraded?: "unreadable" | "empty" | "budget";
}

export interface ProjectTimelineOptions {
  /** Clamped to `[1, MAX_TIMELINE_ITEMS]`. */
  limit: number;
  /** Pages counted back from the newest entry (0 = newest page). */
  offset?: number;
  /** Clamped to `[1, MAX_TIMELINE_CHARS]`; defaults to `TIMELINE_PREVIEW_CHARS`. */
  previewChars?: number;
}

type JsonRecord = Record<string, unknown>;

interface ContentScan {
  text: string;
  thinking: string;
  toolNames: string[];
  /** One readable target per tool call (`read src/a.ts`), from a field whitelist. */
  toolHints: string[];
  hasMedia: boolean;
}

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  const floored = Math.floor(value);
  if (floored < min) return min;
  if (floored > max) return max;
  return floored;
}

/**
 * Collapse whitespace and cut to `previewChars`. The ellipsis is inside the
 * budget, so `text.length <= previewChars` always holds.
 */
function toPreview(text: string, previewChars: number): string | undefined {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return undefined;
  if (collapsed.length <= previewChars) return collapsed;
  if (previewChars <= 1) return "…".slice(0, previewChars);
  return `${collapsed.slice(0, previewChars - 1)}…`;
}

/**
 * Collect `text` / `thinking` / tool-call names from a message content value.
 *
 * Only `type`, `text`, `thinking`, `name` and `toolName` are read. An `image`
 * block contributes the boolean `hasMedia` and nothing else: `data` and
 * `source.data` are never touched, which is what keeps base64 out of a response.
 */
/**
 * The fields worth naming for a tool call, in preference order.
 *
 * Same rule as `lib/subagent-widget.ts` and Halo's audit rows: a tool input can
 * carry a whole file, so only the *target* is ever read — never the payload. A
 * timeline of forty rows that all read `toolCall read` is not a timeline.
 */
const TOOL_HINT_FIELDS = [
  "file_path",
  "path",
  "notebook_path",
  "command",
  "pattern",
  "url",
  "query",
  "description",
] as const;

/** One collapsed line naming what a tool call was aimed at, or "" when unknown. */
function toolCallHint(args: unknown): string {
  const record = asRecord(args);
  if (!record) return "";
  for (const field of TOOL_HINT_FIELDS) {
    const value = asString(record[field]);
    if (!value) continue;
    const collapsed = value.replace(/\s+/g, " ").trim();
    if (collapsed) return collapsed;
  }
  return "";
}

function scanContent(content: unknown): ContentScan {
  if (typeof content === "string") {
    return { text: content, thinking: "", toolNames: [], toolHints: [], hasMedia: false };
  }
  const text: string[] = [];
  const thinking: string[] = [];
  const toolNames: string[] = [];
  const toolHints: string[] = [];
  let hasMedia = false;
  if (Array.isArray(content)) {
    for (const raw of content) {
      const block = asRecord(raw);
      if (!block) continue;
      const type = asString(block.type);
      if (type === "text") {
        const value = asString(block.text);
        if (value) text.push(value);
      } else if (type === "thinking") {
        const value = asString(block.thinking);
        if (value) thinking.push(value);
      } else if (type === "toolCall") {
        // The file format uses `name`; in-memory `ToolCallContent` uses
        // `toolName` (see `lib/normalize.ts`). Accept both, never guess.
        toolNames.push(asString(block.name) ?? asString(block.toolName) ?? "");
        // File format uses `arguments`; in-memory `ToolCallContent` uses `input`
        // (same split as `name` / `toolName` above). Accept both, never guess.
        const hint = toolCallHint(block.arguments ?? block.input);
        if (hint) toolHints.push(hint);
      } else if (type === "image") {
        hasMedia = true;
      }
    }
  }
  return {
    text: text.join("\n"),
    thinking: thinking.join("\n"),
    toolNames,
    toolHints,
    hasMedia,
  };
}

function entryTimestamp(entry: JsonRecord, message: JsonRecord | null): number | undefined {
  const iso = asString(entry.timestamp);
  if (iso) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return parsed;
  }
  return message ? asNumber(message.timestamp) : undefined;
}

/** `type` / `message.role` → kind, with no knowledge of the content blocks. */
function kindFromTypeAndRole(type: string, role: string | undefined): SubagentTimelineKind {
  if (type === "custom_message") return "custom";
  if (type !== "message") return "entry";
  if (role === "user") return "user";
  if (role === "assistant") return "assistant";
  if (role === "toolResult") return "toolResult";
  return "entry";
}

function projectParsedEntry(
  entry: JsonRecord,
  bytes: number,
  previewChars: number,
): SubagentTimelineItem {
  const entryId = asString(entry.id) ?? "";
  const type = asString(entry.type) ?? "";
  const message = asRecord(entry.message);
  const item: SubagentTimelineItem = { entryId, kind: "entry", bytes };

  const ts = entryTimestamp(entry, message);
  if (ts !== undefined) item.ts = ts;

  if (type === "custom_message") {
    const scan = scanContent(entry.content);
    item.kind = "custom";
    if (scan.hasMedia) item.hasMedia = true;
    const text = toPreview(scan.text, previewChars);
    if (text !== undefined) item.text = text;
    return item;
  }
  if (type !== "message" || message === null) return item;

  const scan = scanContent(message.content);
  if (scan.hasMedia) item.hasMedia = true;
  const role = asString(message.role) ?? "";

  if (role === "user") {
    item.kind = "user";
    const text = toPreview(scan.text, previewChars);
    if (text !== undefined) item.text = text;
    return item;
  }

  if (role === "assistant") {
    const text = toPreview(scan.text, previewChars);
    if (text === undefined && scan.toolNames.length > 0) {
      // Pure tool-use turn: the tool name plus what it was aimed at.
      item.kind = "toolCall";
      const toolName = scan.toolNames[0];
      if (toolName) item.toolName = toolName;
      const hint = toPreview(scan.toolHints[0] ?? "", previewChars);
      // One entry is one row, but a message can carry several calls: say how many
      // are not named rather than pretending there was only one.
      const extra = scan.toolNames.length - 1;
      const more = extra > 0 ? ` · +${extra} more` : "";
      if (hint !== undefined) item.text = `${hint}${more}`;
      else if (more) item.text = more.replace(/^ · /, "");
      return item;
    }
    if (text === undefined) {
      const thinking = toPreview(scan.thinking, previewChars);
      item.kind = "thinking";
      if (thinking !== undefined) item.text = thinking;
      return item;
    }
    item.kind = "assistant";
    item.text = text;
    return item;
  }

  if (role === "toolResult") {
    item.kind = "toolResult";
    const toolName = asString(message.toolName);
    if (toolName) item.toolName = toolName;
    if (message.isError === true) item.isError = true;
    const text = toPreview(scan.text, previewChars);
    if (text !== undefined) item.text = text;
    return item;
  }

  return item;
}

/** A line over 64 KB: only the prefix scan exists, so no text is ever guessed. */
function projectTruncatedLine(scan: ScanResult, bytes: number): SubagentTimelineItem {
  const type = scan.fields.type ?? "";
  const role = scan.message.role;
  return {
    entryId: scan.fields.id ?? "",
    kind: kindFromTypeAndRole(type, role ?? undefined),
    bytes,
    truncated: true,
  };
}

function parseEntryObject(bytes: Buffer): JsonRecord | null {
  try {
    return asRecord(JSON.parse(bytes.toString("utf8")));
  } catch {
    return null;
  }
}

function degradedProjection(reason: "unreadable" | "empty"): TimelineProjection {
  return { items: [], hasEarlier: false, bytesRead: 0, fileBytes: 0, degraded: reason };
}

/**
 * Project the newest `offset + limit` entries of a child session file.
 *
 * - Walks backwards from the file tail, stops at the `type: "session"` header.
 * - Unparsable lines are skipped (a child session can be read mid-write).
 * - `offset` counts back from the newest entry: `0` is the newest page.
 */
export function projectTimeline(
  filePath: string,
  options: ProjectTimelineOptions,
): TimelineProjection {
  if (!isAbsolute(filePath)) {
    // Programmer error, same contract as `lib/subagent-artifacts.ts`: callers
    // resolve a child session path on the server, they never pass a caller value.
    throw new Error(`projectTimeline requires an absolute path, got "${filePath}"`);
  }
  const limit = clampInt(options.limit, 1, MAX_TIMELINE_ITEMS);
  const offset = clampInt(options.offset ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const previewChars = clampInt(
    options.previewChars ?? TIMELINE_PREVIEW_CHARS,
    1,
    MAX_TIMELINE_CHARS,
  );

  let fileBytes = 0;
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) return degradedProjection("unreadable");
    fileBytes = stats.size;
  } catch {
    return degradedProjection("unreadable");
  }
  if (fileBytes === 0) return degradedProjection("empty");

  const wanted = offset + limit + 1;
  const collected: SubagentTimelineItem[] = [];
  let consumedBytes = 0;
  let previewUsed = 0;
  let skippedLines = 0;
  let reachedHead = false;
  let budgetStopped = false;

  const stateAfterLine = (): "stop" | "continue" => {
    if (consumedBytes > MAX_TIMELINE_BYTES_READ || previewUsed > MAX_TIMELINE_CHARS) {
      budgetStopped = true;
      return "stop";
    }
    return collected.length >= wanted ? "stop" : "continue";
  };

  const onLine = (line: BackwardLine): "stop" | "continue" => {
    // +1 for the newline that `readLinesBackwardSync` does not count. This is the
    // data consumed by the page; `stats.bytesRead` additionally includes the
    // unused head of the last chunk, so it can only be larger.
    consumedBytes += line.byteLength + 1;

    if (line.bytes) {
      const entry = parseEntryObject(line.bytes);
      if (entry === null) {
        // Half-written or corrupt line: skip and count, never throw.
        skippedLines += 1;
        return stateAfterLine();
      }
      if (asString(entry.type) === "session") {
        reachedHead = true;
        return "stop";
      }
      const item = projectParsedEntry(entry, line.byteLength, previewChars);
      collected.push(item);
      previewUsed += item.text?.length ?? 0;
      return stateAfterLine();
    }

    // Over 64 KB: `readLinesBackwardSync` handed us a bounded prefix instead.
    const scan = scanTopLevelFields(line.prefix ?? "");
    if ((scan.fields.type ?? "") === "session") {
      reachedHead = true;
      return "stop";
    }
    collected.push(projectTruncatedLine(scan, line.byteLength));
    return stateAfterLine();
  };

  let stats: BackwardReadStats;
  try {
    stats = readLinesBackwardSync(filePath, onLine);
  } catch {
    // Permission change, short read, file removed mid-scan: degrade, never throw.
    return degradedProjection("unreadable");
  }

  // A non-empty file where every line failed to parse is not "empty", it is
  // unreadable — and the counter is what tells the two apart.
  if (collected.length === 0 && skippedLines > 0) return degradedProjection("unreadable");

  const page = collected.slice(offset, offset + limit).reverse();

  // Two facts about an unfinished walk, deliberately stated separately:
  //
  // - `budgetBlocked` is the *mechanism*: a read budget stopped us before the
  //   file head, so older lines are still sitting there unread.
  // - `underReached` is the *symptom* the old rule got wrong: this walk never
  //   even reached `offset` (one line larger than `MAX_TIMELINE_BYTES_READ`
  //   fills a whole page by itself). With `page.length > 0` as the only way to
  //   report `earlier`, that page came back empty **and** `hasEarlier: false`,
  //   so the UI dropped "load earlier" and 200 older entries became unreachable
  //   with no explanation (`docs/tech-debt.md` §20 item 2).
  //
  // `underReached` cannot be true without `budgetBlocked` today (every other stop
  // either reaches the head or collects a full `offset + limit + 1`), but it is
  // the invariant a caller reasons about, so it is not left implicit.
  const budgetBlocked = budgetStopped && !reachedHead;
  const underReached = collected.length <= offset && !reachedHead;

  const projection: TimelineProjection = {
    items: page,
    // Keep an empty page from claiming `hasEarlier` when we simply ran out of
    // file: that is what `reachedHead` is for. The re-request loop this used to
    // guard against is handled on the client (`stalled`, `hooks/useSubagentRuns.ts`),
    // which is the only place that knows an offset was already asked for.
    hasEarlier: collected.length > offset + limit || budgetBlocked || underReached,
    bytesRead: stats.bytesRead,
    fileBytes: stats.fileSize,
  };
  // `unreadable` / `empty` returned earlier, so the priority order holds.
  if (budgetBlocked) projection.degraded = "budget";
  return projection;
}
