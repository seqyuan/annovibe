import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "fs";
import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "crypto";

/**
 * Persistent per-session listing projection cache.
 *
 * The session LISTING path only needs a handful of fields per session (id, cwd,
 * title, first message, message count). Extracting them from the raw `.jsonl`
 * requires an open + read + parse of every file's head. This sidecar caches
 * that derivation keyed by `(path, mtimeMs, size)` so unchanged sessions are
 * served from one index read instead of N head reads.
 *
 * Never authoritative: a `(mtimeMs, size)` mismatch recomputes; a missing or
 * corrupt index just falls back to the full head read. Writes are debounced
 * and best-effort (a lost write only costs a longer next listing).
 *
 * Stored under `~/.pi/agent/session-projections/index.json`.
 */

export interface SessionProjection {
  mtimeMs: number;
  size: number;
  id: string;
  cwd: string;
  created: string;
  parentSession?: string;
  title?: string;
  messageCount: number;
  firstMessage: string;
}

interface ProjectionIndex {
  entries: Record<string, SessionProjection>;
}

const PROJ_DIR = join(getAgentDir(), "session-projections");
const INDEX_PATH = join(PROJ_DIR, "index.json");
const WRITE_DEBOUNCE_MS = 2000;

let cachedIndex: ProjectionIndex | null = null;
let dirty = false;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

function loadIndex(): ProjectionIndex {
  if (cachedIndex) return cachedIndex;
  try {
    if (existsSync(INDEX_PATH)) {
      const raw = JSON.parse(readFileSync(INDEX_PATH, "utf-8")) as Partial<ProjectionIndex>;
      if (raw && typeof raw.entries === "object" && raw.entries !== null) {
        cachedIndex = { entries: raw.entries as Record<string, SessionProjection> };
        return cachedIndex;
      }
    }
  } catch {
    // Corrupt index — start empty; a later write repairs it.
  }
  cachedIndex = { entries: {} };
  return cachedIndex;
}

/** Return a cached projection only when the on-disk file is unchanged. */
export function getCachedProjection(filePath: string, mtimeMs: number, size: number): SessionProjection | null {
  const entry = loadIndex().entries[filePath];
  if (entry && entry.mtimeMs === mtimeMs && entry.size === size) return entry;
  return null;
}

/** Store (or refresh) one projection. The write is debounced. */
export function setCachedProjection(filePath: string, projection: SessionProjection): void {
  loadIndex().entries[filePath] = projection;
  scheduleWrite();
}

/** Drop one projection after its session file changed (fork/delete). */
export function invalidateProjection(filePath: string): void {
  const index = loadIndex();
  if (Object.hasOwn(index.entries, filePath)) {
    delete index.entries[filePath];
    scheduleWrite();
  }
}

/**
 * Reverse-lookup a session id → file path from the in-memory projection index.
 * Avoids a full directory scan on cold-start path resolution. O(N) over the
 * index but performs no filesystem I/O (the caller validates the file exists).
 */
export function findProjectionPathById(sessionId: string): string | null {
  const index = loadIndex();
  for (const [path, entry] of Object.entries(index.entries)) {
    if (entry.id === sessionId) return path;
  }
  return null;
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
    const tmp = `${INDEX_PATH}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(cachedIndex));
    renameSync(tmp, INDEX_PATH);
  } catch {
    // Best-effort: a lost write only costs a longer next listing.
  }
}
