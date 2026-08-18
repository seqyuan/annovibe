import type { SessionInfo } from "./types";
import {
  currentGeneration,
  getLatestStable,
  subscribeIndexChanges,
  type IndexTarget,
} from "./session-index-watch";

/**
 * Server-side per-cwd session list cache, keyed by *canonical* cwd and guarded
 * by a stable `(revision, generation)` pair.
 *
 * - Hits require both the revision and generation to match the before snapshot
 *   the caller is about to install.
 * - Writes are CAS (compare-and-swap): a candidate is only stored if the index
 *   is still at the same generation AND the latest stable revision matches.
 * - The cache self-clears on index invalidation (subscription), so an explicit
 *   bump never leaves a stale entry addressable.
 */

interface SessionListCacheEntry {
  revision: string;
  generation: string;
  sessions: SessionInfo[];
  cachedAt: number;
}

declare global {
  var __piSessionListCache: Map<string, SessionListCacheEntry> | undefined;
}

function getCache(): Map<string, SessionListCacheEntry> {
  if (!globalThis.__piSessionListCache) {
    globalThis.__piSessionListCache = new Map();
  }
  return globalThis.__piSessionListCache;
}

let subscribed = false;
function ensureSubscription(): void {
  if (subscribed) return;
  subscribed = true;
  subscribeIndexChanges((event) => {
    const cache = getCache();
    if (event.scope === "all-cwds") {
      cache.clear();
    } else if (event.scope === "cwd" && event.cwd) {
      cache.delete(event.cwd);
    }
    // project-scope invalidation does not affect per-cwd session lists
  });
}
ensureSubscription();

export interface SessionListSnapshot {
  revision: string;
  generation: string;
}

/**
 * Get a cached session list for a canonical cwd, hit only when both the
 * revision and generation match the caller's stable before snapshot.
 */
export function getCachedSessionList(cwd: string, snapshot: SessionListSnapshot): SessionInfo[] | null {
  const entry = getCache().get(cwd);
  if (!entry) return null;
  if (entry.revision !== snapshot.revision || entry.generation !== snapshot.generation) return null;
  return entry.sessions;
}

/**
 * CAS write. Returns true only when the candidate was committed. An older
 * request resuming after a newer one can never overwrite the newer cache.
 */
export function setCachedSessionListIfCurrent(
  cwd: string,
  candidate: SessionListSnapshot,
  sessions: SessionInfo[],
): boolean {
  const target: IndexTarget = { kind: "cwd", cwd };
  if (currentGeneration(target) !== candidate.generation) return false;
  const latest = getLatestStable(target);
  if (!latest || latest.revision !== candidate.revision) return false;
  getCache().set(cwd, { revision: candidate.revision, generation: candidate.generation, sessions, cachedAt: Date.now() });
  return true;
}

export function clearSessionListCache(cwd?: string): void {
  const cache = getCache();
  if (cwd) cache.delete(cwd);
  else cache.clear();
}

/** Legacy alias kept for remaining call sites (clears cache only — no bump). */
export function invalidateSessionListCache(cwd?: string): void {
  clearSessionListCache(cwd);
}
