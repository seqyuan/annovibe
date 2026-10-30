/**
 * Small LRU for fully-parsed session entries. Tail mounts no longer fill the
 * full context cache, but /context /media /shadowed still need the real
 * entries — caching a couple of SessionManager.open results by realpath+mtime
 * keeps those routes from re-parsing a 50MB file on every expand.
 *
 * Only stores SessionManager results (never skeleton stubs).
 */
// Keep the plain (lexical) `fs.realpathSync` here on purpose. The cache key
// must describe the file `SessionManager.open()` is about to read, and that call
// resolves its path with `resolvePath()` (a lexical `path.resolve`).
// `realpathForSecurity()` / `realpathSync.native` use kernel semantics, so for a
// `..` spelling in front of a symlink the key would name a different file than
// the one the SDK actually opened — a stale-but-plausible cache hit. The catch
// below keeps a path whose realpath failed out of the cache entirely, so a
// lexically-folded non-existent path is simply not cached.
import { realpathSync, statSync } from "fs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { SessionEntry } from "./types";

const ENTRIES_LRU_MAX = 2;

type EntriesLruItem = {
  key: string;
  entries: SessionEntry[];
};

function entriesLru(): { items: EntriesLruItem[] } {
  const g = globalThis as { __annovibeSessionEntriesLru?: { items: EntriesLruItem[] } };
  if (!g.__annovibeSessionEntriesLru) g.__annovibeSessionEntriesLru = { items: [] };
  return g.__annovibeSessionEntriesLru;
}

/** Test helper: drop the entries LRU so fixtures cannot leak across cases. */
export function clearSessionEntriesCacheForTests(): void {
  const g = globalThis as { __annovibeSessionEntriesLru?: { items: EntriesLruItem[] } };
  g.__annovibeSessionEntriesLru = { items: [] };
}

export function getSessionEntries(filePath: string): SessionEntry[] {
  let realPath = filePath;
  let mtimeMs = 0;
  let size = 0;
  try {
    realPath = realpathSync(filePath);
    const st = statSync(realPath);
    mtimeMs = st.mtimeMs;
    size = st.size;
  } catch {
    // Fall through to an uncached open when stat/realpath fails.
  }
  const key = `${realPath}\0${mtimeMs}\0${size}`;
  const cache = entriesLru();
  const hitIdx = cache.items.findIndex((item) => item.key === key);
  if (hitIdx >= 0) {
    const hit = cache.items.splice(hitIdx, 1)[0];
    cache.items.push(hit);
    return hit.entries;
  }
  const entries = SessionManager.open(filePath).getEntries() as unknown as SessionEntry[];
  if (mtimeMs > 0 || size > 0) {
    cache.items.push({ key, entries });
    while (cache.items.length > ENTRIES_LRU_MAX) cache.items.shift();
  }
  return entries;
}
