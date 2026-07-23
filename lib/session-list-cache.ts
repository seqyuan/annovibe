import type { SessionInfo } from "./types";

/**
 * Server-side session list cache for per-project session listings.
 *
 * Caches listSessionsByCwds results in globalThis to survive hot-reload.
 * Short TTL (10s) ensures data is fresh enough while avoiding repeated
 * directory scans when the user rapidly expands/collapses projects or
 * switches between them.
 *
 * Invalidation: explicit on session create/fork/delete, or after TTL.
 */

declare global {
  // eslint-disable-next-line no-var
  var __piSessionListCache: Map<
    string,
    { sessions: SessionInfo[]; cachedAt: number }
  > | undefined;
}

const LIST_CACHE_TTL_MS = 10_000;

function getListCache(): Map<string, { sessions: SessionInfo[]; cachedAt: number }> {
  if (!globalThis.__piSessionListCache) {
    globalThis.__piSessionListCache = new Map();
  }
  return globalThis.__piSessionListCache;
}

/**
 * Get cached session list for a cwd, or null if expired/missing.
 */
export function getCachedSessionList(cwd: string): SessionInfo[] | null {
  const cache = getListCache();
  const entry = cache.get(cwd);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > LIST_CACHE_TTL_MS) {
    cache.delete(cwd);
    return null;
  }
  return entry.sessions;
}

/**
 * Store session list for a cwd in cache.
 */
export function setCachedSessionList(cwd: string, sessions: SessionInfo[]): void {
  getListCache().set(cwd, { sessions, cachedAt: Date.now() });
}

/**
 * Invalidate cache for one or all cwds.
 */
export function invalidateSessionListCache(cwd?: string): void {
  const cache = getListCache();
  if (cwd) {
    cache.delete(cwd);
  } else {
    cache.clear();
  }
}
