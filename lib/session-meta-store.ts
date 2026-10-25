import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { randomUUID } from "crypto";
import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getSessionMetaDir, getSessionMetaPath } from "./session-paths";
import { isSafeSessionId } from "./safe-session-id";
import { bumpSessionIndex, bumpSessionIndexBySessionId } from "./session-index-watch";

/** `workbench` is legacy read compatibility — the Workbench UI was removed,
 *  but existing session metadata must keep loading (tool names, goal, etc.). */
export type SessionKind = "workbench" | "chat";
export type SessionCreatedBy = "launcher" | "fork" | "manual";

export interface SessionGoalState {
  id: string;
  objective: string;
  status: "active" | "paused" | "budget-limited" | "complete" | "dropped";
  tokenBudget?: number;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export interface SessionMeta {
  sessionKind: SessionKind;
  lastToolNames: string[];
  createdBy: SessionCreatedBy;
  createdAt: string;
  initialSourcePath?: string;
  initialKernel?: "r" | "python";
  initialKernelId?: string;
  initialKernelDisplayName?: string;
  goal?: SessionGoalState;
}

export interface SessionMetaWriteOptions {
  /** Known canonical cwd — enables a targeted (cheap) index bump. */
  cwd?: string;
}

// per-session meta files stored in `~/.pi/agent/session-meta/<sessionId>.json`
const LEGACY_META_PATH = join(getAgentDir(), "annovibe-session-meta.json");
const META_DIR = getSessionMetaDir();

// In-memory cache of the full meta scan, invalidated on every write/delete.
let cachedAllMeta: Record<string, SessionMeta> | null = null;

/**
 * Validate the id before it is joined into a filesystem path:
 * `getSessionMetaPath` is a plain `join`, so an unvalidated `../../x` would
 * escape the meta directory. Routes normally resolve the session first, but
 * that is an implicit invariant this module should not depend on.
 */
export { isSafeSessionId } from "./safe-session-id";

function metaPath(sessionId: string): string | null {
  return isSafeSessionId(sessionId) ? getSessionMetaPath(sessionId) : null;
}

function ensureMetaDir(): void {
  if (!existsSync(META_DIR)) mkdirSync(META_DIR, { recursive: true });
}

/** Atomic write: temp file + rename. No global lock needed — per-session isolation. */
function atomicWriteMeta(sessionId: string, meta: SessionMeta): void {
  const resolved = metaPath(sessionId);
  if (!resolved) return;
  ensureMetaDir();
  const target = resolved;
  const tmp = `${target}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(meta));
  renameSync(tmp, target);
  cachedAllMeta = null;
}

// ---- one-time migration from old single-file to per-session files ----

function migrateIfNeeded(): void {
  if (!existsSync(LEGACY_META_PATH)) return;
  try {
    ensureMetaDir();
    const raw = JSON.parse(readFileSync(LEGACY_META_PATH, "utf-8")) as Record<string, unknown>;
    for (const [sessionId, value] of Object.entries(raw)) {
      const meta = normalizeMeta(value);
      if (!meta) continue;
      const mp = metaPath(sessionId);
      if (mp && !existsSync(mp)) {
        atomicWriteMeta(sessionId, meta);
      }
    }
    // Rename to .migrated — keeps old data as backup, won't be re-migrated
    renameSync(LEGACY_META_PATH, `${LEGACY_META_PATH}.migrated`);
  } catch {
    // Migration failed — leave legacy file in place.  New per-session reads
    // will simply return null for unmigrated sessions (recreated on next write).
  }
}

// Run at import time — reads one file, O(1) after migration
migrateIfNeeded();

// ---- index bump helper (post-write invalidation) ----

function bumpAfterWrite(cwd: string | undefined, sessionId: string): void {
  if (cwd) {
    bumpSessionIndex(cwd);
  } else {
    // Unknown cwd → validated lookup via projection, falling back to all-cwds.
    // fire-and-forget by contract: any failure degrades to a full invalidation.
    void bumpSessionIndexBySessionId(sessionId);
  }
}

// ---- public API ----

/**
 * Load metadata for ALL sessions by scanning the per-session directory.
 * Used by session-listing paths. Pass `force` to bypass the aggregate cache.
 */
export function loadAllSessionMeta(options: { force?: boolean } = {}): Record<string, SessionMeta> {
  if (!options.force && cachedAllMeta) return cachedAllMeta;
  if (!existsSync(META_DIR)) {
    cachedAllMeta = {};
    return cachedAllMeta;
  }
  const result: Record<string, SessionMeta> = {};
  try {
    const files = readdirSync(META_DIR);
    for (const file of files) {
      if (!file.endsWith(".json") || file.endsWith(".tmp")) continue;
      const sessionId = file.slice(0, -5); // strip ".json"
      try {
        const raw = JSON.parse(readFileSync(join(META_DIR, file), "utf-8")) as unknown;
        const meta = normalizeMeta(raw);
        if (meta) result[sessionId] = meta;
      } catch {
        // skip malformed files
      }
    }
  } catch {
    // dir unreadable
  }
  cachedAllMeta = result;
  return result;
}

/** O(1) — reads exactly one per-session file. */
export function getSessionMeta(sessionId: string): SessionMeta | null {
  const mp = metaPath(sessionId);
  if (!mp || !existsSync(mp)) return null;
  try {
    const raw = JSON.parse(readFileSync(mp, "utf-8")) as unknown;
    return normalizeMeta(raw);
  } catch {
    return null;
  }
}

/** Atomic write — writes exactly one per-session file, then bumps the index. */
export async function setSessionMeta(sessionId: string, meta: SessionMeta, options: SessionMetaWriteOptions = {}): Promise<void> {
  atomicWriteMeta(sessionId, meta);
  bumpAfterWrite(options.cwd, sessionId);
}

/** Read-modify-write on one per-session file. Last-write-wins under contention. */
export async function updateSessionMeta(sessionId: string, patch: Partial<SessionMeta>, options: SessionMetaWriteOptions = {}): Promise<void> {
  const existing = getSessionMeta(sessionId);
  if (!existing) return;
  atomicWriteMeta(sessionId, { ...existing, ...patch });
  bumpAfterWrite(options.cwd, sessionId);
}

/** Delete one per-session file, then bumps the index. */
export async function removeSessionMeta(sessionId: string, options: SessionMetaWriteOptions = {}): Promise<void> {
  const mp = metaPath(sessionId);
  if (!mp || !existsSync(mp)) return;
  try {
    unlinkSync(mp);
    cachedAllMeta = null;
    bumpAfterWrite(options.cwd, sessionId);
  } catch {
    // already gone
  }
}

export async function setSessionGoal(sessionId: string, goal: SessionGoalState | undefined, options: SessionMetaWriteOptions = {}): Promise<void> {
  const existing = getSessionMeta(sessionId);
  if (!existing) {
    if (!goal) return;
    await setSessionMeta(sessionId, {
      sessionKind: "chat",
      lastToolNames: [],
      createdBy: "manual",
      createdAt: new Date().toISOString(),
      goal,
    }, options);
  } else {
    await setSessionMeta(sessionId, { ...existing, goal }, options);
  }
}

// ---- helpers ----

function normalizeMeta(value: unknown): SessionMeta | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const sessionKind = record.sessionKind === "workbench" || record.sessionKind === "chat" ? record.sessionKind : null;
  if (!sessionKind) return null;
  const createdBy = record.createdBy === "launcher" || record.createdBy === "fork" || record.createdBy === "manual" ? record.createdBy : "manual";
  const lastToolNames = Array.isArray(record.lastToolNames) ? record.lastToolNames.filter((name): name is string => typeof name === "string") : [];
  const createdAt = typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString();
  const initialSourcePath = typeof record.initialSourcePath === "string" && record.initialSourcePath ? record.initialSourcePath : undefined;
  const initialKernel = record.initialKernel === "r" || record.initialKernel === "python" ? record.initialKernel : undefined;
  const initialKernelId = typeof record.initialKernelId === "string" && record.initialKernelId ? record.initialKernelId : undefined;
  const initialKernelDisplayName = typeof record.initialKernelDisplayName === "string" && record.initialKernelDisplayName ? record.initialKernelDisplayName : undefined;
  let goal: SessionGoalState | undefined;
  if (record.goal && typeof record.goal === "object") {
    const g = record.goal as Record<string, unknown>;
    if (typeof g.id === "string" && typeof g.objective === "string" && typeof g.status === "string") {
      goal = {
        id: g.id,
        objective: g.objective,
        status: g.status as SessionGoalState["status"],
        tokenBudget: typeof g.tokenBudget === "number" ? g.tokenBudget : undefined,
        tokensUsed: typeof g.tokensUsed === "number" ? g.tokensUsed : 0,
        timeUsedSeconds: typeof g.timeUsedSeconds === "number" ? g.timeUsedSeconds : 0,
        createdAt: typeof g.createdAt === "number" ? g.createdAt : Date.now(),
        updatedAt: typeof g.updatedAt === "number" ? g.updatedAt : Date.now(),
      };
    }
  }
  return { sessionKind, lastToolNames, createdBy, createdAt, initialSourcePath, initialKernel, initialKernelId, initialKernelDisplayName, goal };
}
