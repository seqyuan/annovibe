import {
  buildSessionContext as piBuildSessionContext,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { contextProducingIds, projectProducingMessages } from "./session-tail.ts";
import { FIRST_MESSAGE_SCAN_BYTES, firstUserMessageFromText } from "./first-user-message.ts";
import type { SessionEntry, SessionInfo, SessionContext, SessionTreeNode, AssistantMessage, CompactionShadowMeta } from "./types";
import type { SessionEntry as PiSessionEntry } from "@earendil-works/pi-coding-agent";
import { normalizeToolCalls } from "./normalize.ts";
import {
  applyContextDeferral,
  hasDeferredBlocks as hasDeferredMessages,
  type ContextDeferralOptions,
} from "./context-deferral.ts";
import { loadAllSessionMeta } from "./session-meta-store.ts";
import { getCachedProjection, setCachedProjection, findProjectionPathById, type SessionProjectionV2 } from "./session-projection-cache.ts";
import { readdirSync, openSync, readSync, closeSync, fstatSync, statSync } from "fs";
import { isSessionChildDirectory, isSessionFileInsideRoot } from "./session-list-guard.ts";
import { getSessionEntries as getSessionEntriesCached } from "./session-entries-cache.ts";
export { clearSessionEntriesCacheForTests } from "./session-entries-cache.ts";
import { join } from "path";
import { readFileIdentity, mtimeMillis } from "./file-identity.ts";
import { getSessionsDir, getSessionDirForCwd, canonicalizeCwd } from "./session-paths.ts";
import { classifySessionOrigin } from "./session-origin.ts";

const SESSION_LIST_HEAD_BYTES = 5120; // 5 KB — enough for header + ~10 messages
const SESSION_LIST_TAIL_BYTES = 8192; // 8 KB — enough to cover the latest session_info rename entry

export { getAgentDir };
export { getSessionsDir, getSessionDirForCwd, canonicalizeCwd } from "./session-paths.ts";
export type { SessionInfo, SessionEntry, SessionContext, SessionTreeNode, AssistantMessage } from "./types";

// ═══════════════════════════════════════════════════════════════════════════
// Fast session header parsing from head slice
// ═══════════════════════════════════════════════════════════════════════════

interface ParsedSessionHeader {
  id: string;
  cwd: string;
  timestamp: string;
  parentSession?: string;
  title?: string;
}

function parseSessionListHeader(headText: string): ParsedSessionHeader | null {
  const firstLine = headText.split("\n")[0]?.trim();
  if (!firstLine) return null;
  try {
    const header = JSON.parse(firstLine) as Record<string, unknown>;
    if (header.type !== "session" || typeof header.id !== "string") return null;
    return {
      id: header.id,
      cwd: typeof header.cwd === "string" ? header.cwd : "",
      timestamp: typeof header.timestamp === "string" ? header.timestamp : new Date().toISOString(),
      parentSession: typeof header.parentSession === "string" ? header.parentSession : undefined,
      title: typeof header.title === "string" ? header.title : undefined,
    };
  } catch {
    return null;
  }
}

/** Extract a UUID-looking session id from an absolute session file path. */
function sessionIdFromPath(filePath: string): string | undefined {
  const base = filePath.split("/").pop() ?? "";
  const match = base.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match?.[0];
}

/** Approximate message count from raw JSONL head text. */
function countMessageMarkers(text: string): number {
  let count = 0;
  let pos = -1;
  while ((pos = text.indexOf('"type":"message"', pos + 1)) !== -1) count++;
  return count;
}

/** Extract the first user-message text from parsed JSONL head lines. */

/** Read the last `maxBytes` of a file without loading the entire file into memory. */
function readFileTail(filePath: string, maxBytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const size = fstatSync(fd).size;
    const readBytes = Math.min(size, maxBytes);
    const buf = Buffer.alloc(readBytes);
    const bytesRead = readSync(fd, buf, 0, readBytes, size - readBytes);
    return buf.toString("utf-8", 0, bytesRead);
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Extract the latest session name from raw JSONL tail text.
 *
 * 名字是 append 在文件**末尾**的 `session_info` 条目（pi 的 `setSessionName`），所以只扫头部
 * 的快速路径永远看不到它。规则是「**最新**一条 `session_info` 决定」，**包括空白那一条**：
 * 空白 = 显式清掉标题（`getSessionName()` 对空名字返回 `undefined`），**不能**越过它去
 * 复活一个更早的标题 —— 旧版本在这里 `continue`，于是「清掉标题」在侧栏里看起来像「改回来了」。
 *
 * 它必须是这三个实现的**同一个规则**，不是三种意见：
 *  - `getSessionNameFromEntries()`（`lib/session-name.ts`，解析后的 entries）
 *  - SDK `SessionManager.getSessionName()`（真值来源，从后往前遇到第一条就返回）
 *  - 本函数（原始文本行）。
 * 改任一处的语义就要同时改另两处；`lib/session-name.test.mjs` 用同一个 fixture 交叉钉住它们。
 *
 * tail 的第一行可能被字节窗口截断，截断行 `JSON.parse` 会抛 —— 跳过即可。
 */
export function extractSessionNameFromTail(tailText: string): string | undefined {
  const lines = tailText.split("\n");
  for (let i = lines.length - 1; i >= 1; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      if (entry.type !== "session_info") continue;
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      return name || undefined;
    } catch {
      // skip malformed/truncated lines
    }
  }
  return undefined;
}

function readFileHead(filePath: string, maxBytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    return buf.toString("utf-8", 0, bytesRead);
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

interface ListSessionsOptions {
  /** Bypass the projection cache and re-read every session head. */
  force?: boolean;
  /** Canonical cwd to filter by (handles directory-encoding collisions). */
  filterCwd?: string;
}

/**
 * Fast session listing: scan directories, read only the head of each .jsonl.
 * Replaces {@link SessionManager.listAll} which reads and parses every file in full.
 */
function listSessionsFast(dirs: string[], opts: ListSessionsOptions = {}): SessionInfo[] {
  const sessionsRoot = getSessionsDir();
  const files: string[] = [];
  for (const dir of dirs) {
    if (!isSessionChildDirectory(sessionsRoot, dir)) continue;
    try {
      for (const entry of readdirSync(dir)) {
        if (!entry.endsWith(".jsonl")) continue;
        const candidate = join(dir, entry);
        if (!isSessionFileInsideRoot(sessionsRoot, candidate)) continue;
        files.push(candidate);
      }
    } catch {
      // skip inaccessible directories
    }
  }

  const metaBySessionId = loadAllSessionMeta({ force: opts.force === true });
  const pathCache = getPathCache();
  const result: SessionInfo[] = [];

  for (const filePath of files) {
    try {
      const identity = readFileIdentity(filePath);
      const cached: SessionProjectionV2 | null = opts.force ? null : getCachedProjection(filePath, identity);

      let header: ParsedSessionHeader | null;
      let messageCount: number;
      let messageCountApproximate: boolean;
      let firstMessage: string;
      const fileSize = Number(identity.size);
      if (cached) {
        header = {
          id: cached.id,
          cwd: cached.cwd,
          timestamp: cached.created,
          parentSession: cached.parentSession,
          title: cached.title,
        };
        messageCount = cached.messageCount;
        messageCountApproximate = cached.messageCountApproximate
          ?? fileSize > SESSION_LIST_HEAD_BYTES;
        firstMessage = cached.firstMessage;
        // A cached `"(no messages)"` can predate the wider first-message scan, so
        // it is treated as "not cached yet" — otherwise every existing projection
        // keeps the placeholder until the file itself changes.
        if (firstMessage === "(no messages)" && fileSize > SESSION_LIST_HEAD_BYTES) {
          const rescan = firstUserMessageFromText(
            readFileHead(filePath, FIRST_MESSAGE_SCAN_BYTES),
            fileSize <= FIRST_MESSAGE_SCAN_BYTES,
          );
          if (rescan) {
            firstMessage = rescan;
            setCachedProjection(filePath, { ...cached, identity, firstMessage });
          }
        }
        // Projections seeded before the tail-read existed (or for never-renamed
        // sessions) carry `title: undefined` while the file may have gained a
        // session_info entry since. Check the tail once and remember the result
        // (empty string = checked, no name) so later scans skip the read.
        if (cached.title === undefined) {
          // `/api/agent/new` appends `session_info` near the top, so a session
          // created with a name can outgrow the tail window before any rename
          // happens. The tail still wins (latest rename); the head is the
          // fallback for that early entry.
          const tailName = extractSessionNameFromTail(readFileTail(filePath, SESSION_LIST_TAIL_BYTES));
          const headName = tailName
            ? undefined
            : extractSessionNameFromTail(readFileHead(filePath, SESSION_LIST_HEAD_BYTES));
          header.title = tailName ?? headName ?? "";
          setCachedProjection(filePath, { ...cached, identity, title: header.title });
        }
      } else {
        const headText = readFileHead(filePath, SESSION_LIST_HEAD_BYTES);
        header = parseSessionListHeader(headText);
        if (!header) continue;
        // Session names live in `session_info` entries appended at the END of
        // the file (pi's appendSessionInfo), invisible to the head-only scan.
        // Fall back to a bounded tail read that mirrors getSessionName()'s
        // "latest session_info wins" semantics. Empty string = checked, none.
        if (!header.title) {
          // The newest `session_info` lives in the tail; an early one (written
          // at creation) may already be behind the tail window, so fall back to
          // the head bytes before giving up. Files smaller than the head window
          // are fully covered by `headText`, so skip the second read entirely.
          header.title = fileSize <= SESSION_LIST_HEAD_BYTES
            ? (extractSessionNameFromTail(headText) ?? "")
            : (extractSessionNameFromTail(readFileTail(filePath, SESSION_LIST_TAIL_BYTES))
              ?? extractSessionNameFromTail(headText)
              ?? "");
        }
        messageCount = countMessageMarkers(headText);
        messageCountApproximate = fileSize > SESSION_LIST_HEAD_BYTES;
        // The 5 KB head is enough for the header but not always for the first
        // prompt: it can start past the window or be cut mid-line by it. Retry
        // once with a bigger bounded read before giving up — the result is cached
        // with the rest of the projection, so this costs one extra read per file.
        firstMessage = firstUserMessageFromText(headText)
          ?? (fileSize > SESSION_LIST_HEAD_BYTES
            // The tail is only a fragment when the read stopped at the cap.
            ? firstUserMessageFromText(
              readFileHead(filePath, FIRST_MESSAGE_SCAN_BYTES),
              fileSize <= FIRST_MESSAGE_SCAN_BYTES,
            )
            : null)
          ?? "(no messages)";
        setCachedProjection(filePath, {
          identity,
          id: header.id,
          cwd: canonicalizeCwd(header.cwd),
          created: header.timestamp,
          parentSession: header.parentSession,
          title: header.title,
          messageCount,
          messageCountApproximate,
          firstMessage,
        });
      }

      const canonicalCwd = canonicalizeCwd(header.cwd);
      if (opts.filterCwd && canonicalCwd !== opts.filterCwd) continue;

      const sessionMeta = metaBySessionId[header.id] ?? null;

      pathCache.set(header.id, filePath);

      // Classified on every scan instead of being cached with the projection:
      // it is a pure function of `filePath`, while a new field in
      // `SessionProjectionV2` would invalidate every cached projection
      // (lib/session-projection-cache.ts version rules). Only top-level files
      // reach this point, so the expected answers are `root` and `fork`.
      const { origin } = classifySessionOrigin({
        filePath,
        sessionsRoot,
        parentSession: header.parentSession,
      });

      result.push({
        path: filePath,
        id: header.id,
        cwd: canonicalCwd,
        name: header.title,
        created: header.timestamp,
        modified: new Date(mtimeMillis(identity)).toISOString(),
        messageCount,
        messageCountApproximate,
        firstMessage,
        parentSessionId: header.parentSession ? sessionIdFromPath(header.parentSession) : undefined,
        origin,
        sessionKind: sessionMeta?.sessionKind as SessionInfo["sessionKind"],
        createdBy: sessionMeta?.createdBy as SessionInfo["createdBy"],
        sessionMeta,
      });
    } catch {
      // Skip broken files. The manifest probe establishes the strict revision
      // and flags scan-time changes, so a lenient skip here cannot corrupt a
      // stable snapshot.
    }
  }

  // Sort by modified time, newest first. Pagination lives in the route, which
  // slices the cached full snapshot — do not page here, or a page could be
  // installed in the per-cwd list cache as if it were the full list.
  result.sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime());
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════════════════════════════

/** Replace a head-only count once a full skeleton or entry list is known. */
export function rememberExactMessageCount(filePath: string, messageCount: number): void {
  try {
    const identity = readFileIdentity(filePath);
    const cached = getCachedProjection(filePath, identity);
    if (!cached) return;
    if (cached.messageCount === messageCount && cached.messageCountApproximate === false) return;
    setCachedProjection(filePath, {
      ...cached,
      messageCount,
      messageCountApproximate: false,
    });
  } catch {
    // Listing metadata is best-effort; a failed update leaves the tilde in place.
  }
}

export async function listAllSessions(opts: ListSessionsOptions = {}): Promise<SessionInfo[]> {
  const sessionsDir = getSessionsDir();
  const dirs: string[] = [];
  try {
    for (const entry of readdirSync(sessionsDir)) {
      const full = join(sessionsDir, entry);
      if (isSessionChildDirectory(sessionsDir, full)) dirs.push(full);
    }
  } catch { /* sessions dir missing */ }
  return listSessionsFast(dirs, opts);
}

/** List sessions for a single canonical cwd, filtered by canonical header cwd. */
export async function listSessionsForCwd(cwd: string, opts: ListSessionsOptions = {}): Promise<SessionInfo[]> {
  const canonical = canonicalizeCwd(cwd);
  return listSessionsFast([getSessionDirForCwd(canonical)], { ...opts, filterCwd: canonical });
}

/** List sessions only for specific CWDs (legacy batch helper). */
export async function listSessionsByCwds(cwds: string[]): Promise<SessionInfo[]> {
  const dirs = cwds.map((cwd) => getSessionDirForCwd(canonicalizeCwd(cwd)));
  return listSessionsFast(dirs);
}

// ============================================================================
// Session path cache: sessionId → absolute file path
// Stored in globalThis for hot-reload safety
// ============================================================================
declare global {
  var __piSessionPathCache: Map<string, string> | undefined;
  var __piSessionContextCache:
    | { map: Map<string, CachedSessionContext>; order: string[] }
    | undefined;
}

function getPathCache(): Map<string, string> {
  if (!globalThis.__piSessionPathCache) globalThis.__piSessionPathCache = new Map();
  return globalThis.__piSessionPathCache;
}

export async function resolveSessionPath(sessionId: string): Promise<string | null> {
  const cached = getPathCache().get(sessionId);
  if (cached) {
    // A deleted .jsonl must not be served from the cache: callers open it, get a
    // null header, and would re-create it (with a fresh header) under a cwd
    // fallback. Drop the stale entry and resolve again instead.
    try {
      statSync(cached);
      return cached;
    } catch {
      getPathCache().delete(sessionId);
    }
  }

  // Cold-start fast path: resolve from the persistent projection index (path →
  // session id) without a full directory scan. Verify the file still exists AND
  // its identity matches the projection (reverse lookup returns candidates only).
  const projectedPath = findProjectionPathById(sessionId);
  if (projectedPath) {
    try {
      const identity = readFileIdentity(projectedPath);
      const projection = getCachedProjection(projectedPath, identity);
      if (projection && projection.id === sessionId) {
        getPathCache().set(sessionId, projectedPath);
        return projectedPath;
      }
    } catch {
      // vanished or unreadable — fall through to the full scan
    }
  }

  // Cache miss: scan all sessions to populate cache, then retry
  await listAllSessions();
  return getPathCache().get(sessionId) ?? null;
}

export function cacheSessionPath(sessionId: string, filePath: string): void {
  getPathCache().set(sessionId, filePath);
}

export function invalidateSessionPathCache(sessionId: string): void {
  getPathCache().delete(sessionId);
}

/**
 * Open a session file and return its entries. Delegates to the entries LRU so
 * /context /media /shadowed can reuse a parse after a tail mount.
 */
export function getSessionEntries(filePath: string): SessionEntry[] {
  return getSessionEntriesCached(filePath);
}

export function buildTree(entries: SessionEntry[]): SessionTreeNode[] {
  const nodeMap = new Map<string, SessionTreeNode>();
  const labelsById = new Map<string, string>();

  for (const entry of entries) {
    if (entry.type === "label") {
      const l = entry as { type: "label"; targetId: string; label?: string };
      if (l.label) labelsById.set(l.targetId, l.label);
      else labelsById.delete(l.targetId);
    }
  }

  const roots: SessionTreeNode[] = [];
  for (const entry of entries) {
    nodeMap.set(entry.id, { entry, children: [], label: labelsById.get(entry.id) });
  }
  for (const entry of entries) {
    const node = nodeMap.get(entry.id)!;
    if (!entry.parentId) {
      roots.push(node);
    } else {
      const parent = nodeMap.get(entry.parentId);
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
  }

  const stack = [...roots];
  while (stack.length > 0) {
    const node = stack.pop()!;
    node.children.sort((a, b) => new Date(a.entry.timestamp).getTime() - new Date(b.entry.timestamp).getTime());
    stack.push(...node.children);
  }
  return roots;
}

export type SessionContextOptions = ContextDeferralOptions;

/** True when a cached context was built with deferred payloads. */
export function hasDeferredBlocks(context: SessionContext): boolean {
  return hasDeferredMessages(context.messages);
}

export function buildSessionContext(
  entries: SessionEntry[],
  leafId?: string | null,
  options: SessionContextOptions = {},
): SessionContext {
  const byId = new Map<string, SessionEntry>();
  for (const e of entries) byId.set(e.id, e);

  const piEntries = entries as unknown as PiSessionEntry[];
  const piCtx = piBuildSessionContext(piEntries, leafId, byId as unknown as Map<string, PiSessionEntry>);

  // active context entries + entryIds are derived from the same SDK list so a
  // custom_message / branch_summary / compaction can never shift the mapping.
  // `piCtx.messages` stays the source of thinkingLevel/model only.
  let targetLeaf: SessionEntry | undefined;
  if (leafId === null) {
    return { messages: [], entryIds: [], thinkingLevel: piCtx.thinkingLevel, model: piCtx.model };
  }
  if (leafId) targetLeaf = byId.get(leafId);
  if (!targetLeaf) targetLeaf = entries[entries.length - 1];
  if (!targetLeaf) {
    return { messages: [], entryIds: [], thinkingLevel: piCtx.thinkingLevel, model: piCtx.model };
  }

  const producingIds = contextProducingIds(piEntries, leafId);
  const ordered = producingIds
    .map((id) => byId.get(id))
    .filter((entry): entry is SessionEntry => !!entry);

  // Shadow metadata for the expand-on-demand endpoint. This still needs the
  // full leaf path: only message entries before firstKeptEntryId are foldable.
  const path: SessionEntry[] = [];
  let cur: SessionEntry | undefined = targetLeaf;
  while (cur) {
    path.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  let compactionId: string | undefined;
  let firstKeptEntryId: string | undefined;
  for (const e of path) {
    if (e.type === "compaction") {
      compactionId = e.id;
      firstKeptEntryId = (e as { firstKeptEntryId: string }).firstKeptEntryId;
    }
  }
  const compactions: CompactionShadowMeta[] = [];
  if (compactionId) {
    const compactionIdx = path.findIndex((e) => e.id === compactionId);
    const firstKeptIdx = firstKeptEntryId
      ? path.findIndex((e, i) => i < compactionIdx && e.id === firstKeptEntryId)
      : -1;
    const startIdx = firstKeptIdx >= 0 ? firstKeptIdx : compactionIdx;
    let shadowedCount = 0;
    for (let i = 0; i < startIdx; i++) {
      if (path[i].type === "message") shadowedCount++;
    }
    if (shadowedCount > 0) compactions.push({ entryId: compactionId, shadowedCount });
  }

  // Message text for compaction / branch summaries lives in projectProducingMessages
  // so the tail reader cannot drift from this full-context path.
  const projected = projectProducingMessages(ordered as never, (message) => (
    applyContextDeferral(normalizeToolCalls(message as AssistantMessage), options) as typeof message
  ));
  const entryIds = projected.entryIds;
  const messages = projected.messages as SessionContext["messages"];

  return {
    messages,
    entryIds,
    thinkingLevel: piCtx.thinkingLevel,
    model: piCtx.model,
    compactions: compactions.length > 0 ? compactions : undefined,
  };
}

/**
 * Re-exported from a dependency-free module so the pure fold-away logic is
 * unit-testable under `node --test`.
 */
export { buildShadowedGroups } from "./session-shadowed.ts";

export function getLeafId(entries: SessionEntry[]): string | null {
  if (entries.length === 0) return null;
  return entries[entries.length - 1].id;
}

// ============================================================================
// Session context LRU cache — avoid re-parsing large JSONL files on every load
// ============================================================================

interface CachedSessionContext {
  entries: SessionEntry[];
  tree: SessionTreeNode[];
  leafId: string | null;
  context: SessionContext;
  filePath: string;
  mtime: number;
  header?: { id?: string; cwd?: string; timestamp?: string; [key: string]: unknown };
}

const MAX_CACHED_SESSIONS = 16;

function getContextCache(): { map: Map<string, CachedSessionContext>; order: string[] } {
  if (!globalThis.__piSessionContextCache) {
    globalThis.__piSessionContextCache = { map: new Map(), order: [] };
  }
  return globalThis.__piSessionContextCache;
}

/** Get cached session context if file hasn't changed on disk */
export function getCachedSessionContext(
  sessionId: string,
  currentMtime: number,
): CachedSessionContext | null {
  const cache = getContextCache();
  const entry = cache.map.get(sessionId);
  if (!entry) return null;
  if (entry.mtime !== currentMtime) {
    // File changed on disk — evict stale entry
    cache.map.delete(sessionId);
    const idx = cache.order.indexOf(sessionId);
    if (idx > -1) cache.order.splice(idx, 1);
    return null;
  }
  // LRU touch: move to end
  const idx = cache.order.indexOf(sessionId);
  if (idx > -1) cache.order.splice(idx, 1);
  cache.order.push(sessionId);
  return entry;
}

/** Store session context in LRU cache */
export function setCachedSessionContext(
  sessionId: string,
  value: CachedSessionContext,
): void {
  const cache = getContextCache();

  // Evict LRU if at capacity
  const existing = cache.map.has(sessionId);
  if (!existing && cache.order.length >= MAX_CACHED_SESSIONS) {
    const oldestId = cache.order.shift();
    if (oldestId) cache.map.delete(oldestId);
  }

  cache.map.set(sessionId, value);
  if (!existing) {
    cache.order.push(sessionId);
  } else {
    // Move to end
    const idx = cache.order.indexOf(sessionId);
    if (idx > -1) cache.order.splice(idx, 1);
    cache.order.push(sessionId);
  }
}

/** Invalidate a cached session context */
export function invalidateCachedSessionContext(sessionId: string): void {
  const cache = getContextCache();
  cache.map.delete(sessionId);
  const idx = cache.order.indexOf(sessionId);
  if (idx > -1) cache.order.splice(idx, 1);
}



