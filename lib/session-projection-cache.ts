import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "fs";
import { join } from "path";
import { randomUUID } from "crypto";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { FileIdentity } from "./file-identity";

/**
 * Persistent per-session listing projection cache (schema v2).
 *
 * Stores the handful of fields the session LISTING path derives from a raw
 * `.jsonl` head (id, cwd, title, first message, message count) keyed by path,
 * together with the full {@link FileIdentity} at the time of derivation.
 *
 * A projection is only ever authoritative when its stored identity exactly
 * matches the current on-disk file identity. A v1 entry, a missing identity or
 * any identity mismatch is a MISS (the caller re-reads the head and rewrites).
 * Reverse id lookups return candidates only — callers must still verify the
 * file exists and its identity matches before trusting the path.
 */

export interface SessionProjectionV2 {
  identity: FileIdentity;
  id: string;
  cwd: string; // canonical
  created: string;
  parentSession?: string;
  title?: string;
  messageCount: number;
  /** Absent on older projections; the reader treats a large file as approximate. */
  messageCountApproximate?: boolean;
  firstMessage: string;
}

/**
 * Bump this when a stored field changes meaning. v3: `title` for sessions
 * created with a name but scanned before the head fallback existed was stored
 * as `""`; discarding v2 projections makes the scan re-read those sessions.
 */
interface ProjectionIndex {
  version: 3;
  entries: Record<string, SessionProjectionV2>;
}

const PROJ_DIR = join(getAgentDir(), "session-projections");
const INDEX_PATH = join(PROJ_DIR, "index.json");
const WRITE_DEBOUNCE_MS = 2000;

/**
 * How many `existsSync` calls one rewrite may spend on pruning. The index is
 * rebuilt on every write anyway, so the check rides along for free — but a
 * 5000-entry index must not do 5000 stats on the request path.
 */
const MAX_PRUNE_CHECKS_PER_WRITE = 256;

let cachedIndex: ProjectionIndex | null = null;
let dirty = false;
let writeTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Derived `sessionId → paths` index. Never persisted: `entries` stays the only
 * source of truth, so a stale map is one assignment away from being rebuilt.
 * `findProjectionPathsById()` used to scan every entry on each cold lookup.
 */
let byId: Map<string, string[]> | null = null;
/** Rotating start offset so repeated writes eventually cover the whole index. */
let pruneCursor = 0;

function loadIndex(): ProjectionIndex {
  if (cachedIndex) return cachedIndex;
  try {
    if (existsSync(INDEX_PATH)) {
      const raw = JSON.parse(readFileSync(INDEX_PATH, "utf-8")) as Partial<ProjectionIndex> & { entries?: unknown };
      if (raw && raw.version === 3 && typeof raw.entries === "object" && raw.entries !== null) {
        cachedIndex = { version: 3, entries: raw.entries as Record<string, SessionProjectionV2> };
        return cachedIndex;
      }
    }
  } catch {
    // Corrupt or legacy (v1) index — start empty; a later write repairs it.
  }
  cachedIndex = { version: 3, entries: {} };
  return cachedIndex;
}

function identityEqual(a: FileIdentity | undefined, b: FileIdentity): boolean {
  return !!a
    && a.size === b.size
    && a.mtime === b.mtime
    && a.ctime === b.ctime
    && a.ino === b.ino
    && a.dev === b.dev;
}

function isUsableEntry(entry: Partial<SessionProjectionV2> | undefined): entry is SessionProjectionV2 {
  if (!entry) return false;
  const identity = entry.identity as Partial<FileIdentity> | undefined;
  if (!identity) return false;
  return typeof identity.size === "string"
    && typeof identity.mtime === "string"
    && typeof identity.ctime === "string"
    && typeof identity.ino === "string"
    && typeof identity.dev === "string"
    && typeof entry.id === "string"
    && typeof entry.cwd === "string";
}

/** Return a cached projection only when its identity matches the current file. */
export function getCachedProjection(filePath: string, identity: FileIdentity): SessionProjectionV2 | null {
  const entry = loadIndex().entries[filePath];
  if (isUsableEntry(entry) && identityEqual(entry.identity, identity)) return entry;
  return null;
}

/** Store (or refresh) one projection. The write is debounced. */
export function setCachedProjection(filePath: string, projection: SessionProjectionV2): void {
  loadIndex().entries[filePath] = projection;
  byId = null;
  scheduleWrite();
}

/** Drop one projection after its session file changed (fork/delete). */
export function invalidateProjection(filePath: string): void {
  const index = loadIndex();
  if (Object.hasOwn(index.entries, filePath)) {
    delete index.entries[filePath];
    byId = null;
    scheduleWrite();
  }
}

/**
 * Reverse-lookup candidate session-id → file paths. Returns ALL candidates (an
 * id may appear under multiple paths after forks/migrations); the caller must
 * verify the file still exists and its identity matches before trusting it.
 */
export function findProjectionPathsById(sessionId: string): string[] {
  return [...(byIdIndex().get(sessionId) ?? [])];
}

function byIdIndex(): Map<string, string[]> {
  if (byId) return byId;
  const map = new Map<string, string[]>();
  for (const [path, entry] of Object.entries(loadIndex().entries)) {
    if (!isUsableEntry(entry)) continue;
    const list = map.get(entry.id);
    if (list) list.push(path);
    else map.set(entry.id, [path]);
  }
  byId = map;
  return map;
}

/** Single-path convenience for the common case (keeps legacy call sites simple). */
export function findProjectionPathById(sessionId: string): string | null {
  return findProjectionPathsById(sessionId)[0] ?? null;
}

function scheduleWrite(): void {
  dirty = true;
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    if (!dirty) return;
    dirty = false;
    writeIndex();
  }, WRITE_DEBOUNCE_MS);
}

function writeIndex(): void {
  if (!cachedIndex) return;
  try {
    if (!existsSync(PROJ_DIR)) mkdirSync(PROJ_DIR, { recursive: true });
    // Prune first: entries are only dropped by DELETE / fork today, so a session
    // removed by the `pi` CLI, by a manual `rm`, or on another machine stays in
    // the index for ever (measured: 757 entries / 833 KB with a file that no
    // longer existed). Bounded + rotating so this never becomes a directory
    // scan on the request path.
    const removed = pruneMissingEntries(cachedIndex);
    if (removed > 0) byId = null;
    const tmp = `${INDEX_PATH}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(cachedIndex));
    renameSync(tmp, INDEX_PATH);
  } catch {
    // Best-effort: a lost write only costs a longer next listing.
  }
}

/**
 * Test seam: run the debounced write now (never used by production paths).
 *
 * The prune lives in `writeIndex()`, and waiting 2s in a unit test is worse
 * than exporting one flush (`clearSessionEntriesCacheForTests` is the same
 * trade in `lib/session-entries-cache.ts`).
 */
export function flushProjectionCacheForTests(): void {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!dirty) return;
  dirty = false;
  writeIndex();
}

/** Drop entries whose file no longer exists, bounded by MAX_PRUNE_CHECKS_PER_WRITE. */
function pruneMissingEntries(index: ProjectionIndex): number {
  const paths = Object.keys(index.entries);
  if (paths.length === 0) return 0;
  const checks = Math.min(MAX_PRUNE_CHECKS_PER_WRITE, paths.length);
  let removed = 0;
  for (let i = 0; i < checks; i += 1) {
    const path = paths[(pruneCursor + i) % paths.length]!;
    if (!existsSync(path)) {
      delete index.entries[path];
      removed += 1;
    }
  }
  pruneCursor = (pruneCursor + checks) % paths.length;
  return removed;
}
