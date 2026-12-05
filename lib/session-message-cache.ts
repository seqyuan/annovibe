/**
 * In-memory session message cache — survives React remounts and session
 * switches via globalThis. Instant restore when switching back to a
 * recently-viewed session (including an expanded Load-earlier window).
 * Older pages are fetched on demand via limit/offset; there is no
 * background preload.
 *
 * Entries expire after CACHE_TTL_MS of inactivity, with a periodic
 * cleanup sweep every CLEANUP_INTERVAL_MS.
 */

import type { AgentMessage, SessionUsageWire } from "./types";

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

export interface CachedSessionEntry {
  sessionId: string;
  leafId: string | null;
  messages: AgentMessage[];
  entryIds: string[];
  totalMessages: number;
  hasMore: boolean;
  loadedMessagesCount: number;
  /**
   * True only after an explicit Load earlier (or equivalent). Alignment that
   * stretches the first page slightly past 50 must stay false so idle polls
   * replace the window instead of keep-appending.
   */
  loadedEarlier: boolean;
  /**
   * True when this snapshot is the file tip (no leaf pin). A missing flag is
   * not a file-tip hit: side-branch pages must not be restored as the tip.
   */
  followsFileTip?: boolean;
  /**
   * 用户点选的叶子。null 表示跟随文件尖。
   * followsFileTip === true 且此字段为 null 时，空闲刷新继续跟随文件尖。
   * 调用方必须先用 realEntryId，不能存放 pending: 或 :extra: id。
   */
  branchLeafPin: string | null;
  /** 全量 entry 用量快照（P2b）；随缓存恢复，避免切回会话时退回窗口求和。 */
  sessionUsage?: SessionUsageWire | null;
  loadedAt: number;       // Date.now() when last written
}

// ═══════════════════════════════════════════════════════════════════════════
// Config
// ═══════════════════════════════════════════════════════════════════════════

/** Entry is considered stale after 2 hours without being accessed. */
const CACHE_TTL_MS = 2 * 60 * 60_000;
/** Cleanup sweep interval. */
const CLEANUP_INTERVAL_MS = 60_000;

// ═══════════════════════════════════════════════════════════════════════════
// Global state
// ═══════════════════════════════════════════════════════════════════════════

const GLOBAL_KEY = "__annovibeSessionMessageCache__" as const;

interface CacheStore {
  entries: Map<string, CachedSessionEntry>;
  cleanupTimer: ReturnType<typeof setInterval> | null;
}

function getStore(): CacheStore {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_KEY]) {
    const store: CacheStore = { entries: new Map(), cleanupTimer: null };
    g[GLOBAL_KEY] = store;
    startCleanupTimer(store);
  }
  return g[GLOBAL_KEY] as CacheStore;
}

function startCleanupTimer(store: CacheStore): void {
  if (store.cleanupTimer) return;
    store.cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store.entries) {
      if (now - entry.loadedAt > CACHE_TTL_MS) {
        store.entries.delete(key);
      }
    }
  }, CLEANUP_INTERVAL_MS);
    store.cleanupTimer.unref?.();
}

// ═══════════════════════════════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════════════════════════════

/** Get a cached session entry.  Updates loadedAt to refresh TTL on hit. */
export function getCachedSession(sessionId: string): CachedSessionEntry | null {
  const store = getStore();
  const entry = store.entries.get(sessionId);
  if (!entry) return null;
  if (Date.now() - entry.loadedAt > CACHE_TTL_MS) {
    store.entries.delete(sessionId);
    return null;
  }
  // Refresh TTL on access
  entry.loadedAt = Date.now();
  return { ...entry, messages: [...entry.messages], entryIds: [...entry.entryIds] };
}

/** Store a session snapshot in the cache. */
export function setCachedSession(sessionId: string, data: Omit<CachedSessionEntry, "loadedAt">): void {
  const store = getStore();
  store.entries.set(sessionId, { ...data, loadedAt: Date.now() });
}

/** Merge additional older messages into an existing cache entry (prepend). */
export function prependCachedMessages(
  sessionId: string,
  olderMessages: AgentMessage[],
  olderEntryIds: string[],
  newHasMore: boolean,
  newLoadedCount: number,
): void {
  const store = getStore();
  const entry = store.entries.get(sessionId);
  if (!entry) return;
  // Deduplicate by entryId — only prepend messages whose entryIds aren't already present
  const existingIds = new Set(entry.entryIds);
  const newMessages: AgentMessage[] = [];
  const newEntryIds: string[] = [];
  for (let i = 0; i < olderMessages.length; i++) {
    const eid = olderEntryIds[i];
    if (eid && !existingIds.has(eid)) {
      existingIds.add(eid);
      newMessages.push(olderMessages[i]);
      newEntryIds.push(eid);
    }
  }
  if (newMessages.length === 0) return;
  const entryIds = [...newEntryIds, ...entry.entryIds];
  store.entries.set(sessionId, {
    ...entry,
    messages: [...newMessages, ...entry.messages],
    entryIds,
    hasMore: newHasMore,
    // Always settle from the merged id list — callers may pass a stale offset.
    loadedMessagesCount: entryIds.length || newLoadedCount,
    loadedEarlier: true,
    loadedAt: Date.now(),
  });
}

/** Remove a session from the cache (e.g. on fork). */
export function invalidateCachedSession(sessionId: string): void {
  getStore().entries.delete(sessionId);
}
