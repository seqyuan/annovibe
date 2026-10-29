import {
  readdirSync,
  statSync,
  existsSync,
  openSync,
  readSync,
  closeSync,
  watch as fsWatch,
  type FSWatcher,
} from "fs";
import { join, dirname, basename } from "path";
import { randomUUID } from "crypto";
import { getSessionsDir, getSessionDirForCwd, getSessionMetaPath, canonicalizeCwd } from "./session-paths.ts";
import {
  readFileIdentity,
  readFileIdentityOrMissing,
  stableStringify,
  sha256Hex,
  isEnoent,
  type FileIdentity,
} from "./file-identity.ts";
import { getCachedProjection, findProjectionPathsById } from "./session-projection-cache.ts";
import {
  readProjectRegistryStrict,
  structuralRegistryView,
  emptyRegistry,
  getProjectsPath,
} from "./project-registry.ts";

/**
 * Generation-safe session/project index. This is the single source of truth for
 * *revisions* (opaque tokens that identify a stable filesystem snapshot) and
 * for *generations* (the in-process ordering primitive that prevents an old
 * probe/list from overwriting a newer stable state).
 *
 * It does NOT import `session-reader.ts` (which generates the full session list
 * from this module's revisions) nor `session-meta-store.ts` (whose writers call
 * back into the bump API below).
 */

// ── Types ────────────────────────────────────────────────────────────────────

export interface CwdTarget {
  kind: "cwd";
  cwd: string; // canonical
}
export interface ProjectTarget {
  kind: "projects";
}
export type IndexTarget = CwdTarget | ProjectTarget;
export type ProbeMode = "cached" | "fresh" | "force";

export interface ProbeResult {
  revision: string | null;
  generation: string;
  stale: boolean;
  error?: string;
}

export interface StableSnapshot {
  revision: string;
  generation: string;
}

export type SessionIndexScope = "cwd" | "projects" | "all-cwds";

export interface SessionIndexEvent {
  type: "index-invalidated";
  scope: SessionIndexScope;
  cwd?: string;
  invalidationId: string;
  revision?: string;
}

export interface CwdManifestEntry {
  fileName: string;
  session: FileIdentity;
  sessionId: string | null;
  metadata: FileIdentity | null;
}

interface SessionIndexState {
  stateVersion: 1;
  processEpoch: string;
  invalidationCounter: number;

  globalCwdGeneration: number;
  cwdGenerations: Map<string, number>;
  projectGeneration: number;

  latestStable: Map<string, StableSnapshot>;
  probeLocks: Map<string, Promise<ProbeResult>>;
  recentProbes: Map<string, { generation: string; result: ProbeResult; expiresAt: number }>;

  cwdsBySessionDir: Map<string, Set<string>>;
  dirty: Set<string>;
  lastRegistryDigest: string | null;
  listeners: Set<(event: SessionIndexEvent) => void>;
}

declare global {
  var __piSessionIndexState: SessionIndexState | undefined;
  var __piSessionIndexWatchStarted: boolean | undefined;
}

const RECENT_PROBE_TTL_MS = 2000;
const SESSION_DIR_HEAD_BYTES = 4096;

// ── State ────────────────────────────────────────────────────────────────────

function createState(): SessionIndexState {
  return {
    stateVersion: 1,
    processEpoch: randomUUID(),
    invalidationCounter: 0,
    globalCwdGeneration: 0,
    cwdGenerations: new Map(),
    projectGeneration: 0,
    latestStable: new Map(),
    probeLocks: new Map(),
    recentProbes: new Map(),
    cwdsBySessionDir: new Map(),
    dirty: new Set(),
    lastRegistryDigest: null,
    listeners: new Set(),
  };
}

function getState(): SessionIndexState {
  if (!globalThis.__piSessionIndexState || globalThis.__piSessionIndexState.stateVersion !== 1) {
    globalThis.__piSessionIndexState = createState();
  }
  return globalThis.__piSessionIndexState;
}

// ── Target keys & generations ───────────────────────────────────────────────

export function cwdTargetKey(canonicalCwd: string): string {
  return `cwd:${canonicalCwd}`;
}

export function projectTargetKey(): string {
  return "projects";
}

export function targetKey(target: IndexTarget): string {
  return target.kind === "projects" ? projectTargetKey() : cwdTargetKey(target.cwd);
}

export function currentGeneration(target: IndexTarget): string {
  const state = getState();
  if (target.kind === "projects") {
    return String(state.projectGeneration);
  }
  const per = state.cwdGenerations.get(target.cwd) ?? 0;
  return `${state.globalCwdGeneration}:${per}`;
}

export function getLatestStable(target: IndexTarget): StableSnapshot | null {
  return getState().latestStable.get(targetKey(target)) ?? null;
}

export function getLatestRevision(target: IndexTarget): string | null {
  return getLatestStable(target)?.revision ?? null;
}

// ── Bump / invalidation ─────────────────────────────────────────────────────

function nextInvalidationId(state: SessionIndexState): string {
  state.invalidationCounter += 1;
  return `${state.processEpoch}:${state.invalidationCounter}`;
}

function broadcast(state: SessionIndexState, event: SessionIndexEvent): void {
  for (const listener of state.listeners) {
    try {
      listener(event);
    } catch {
      // ignore listener errors
    }
  }
}

/** Invalidate the index for a single canonical cwd (session file/meta change). */
export function bumpSessionIndex(cwdInput: string): void {
  const cwd = canonicalizeCwd(cwdInput);
  if (!cwd) return;
  const state = getState();
  const key = cwdTargetKey(cwd);
  state.cwdGenerations.set(cwd, (state.cwdGenerations.get(cwd) ?? 0) + 1);
  state.recentProbes.delete(key);
  state.dirty.add(key);
  registerCwdForSessionDir(cwd);
  broadcast(state, {
    type: "index-invalidated",
    scope: "cwd",
    cwd,
    invalidationId: nextInvalidationId(state),
  });
}

/** Invalidate every cwd session index (e.g. after a bulk migration). */
export function bumpAllSessionIndexes(): void {
  const state = getState();
  state.globalCwdGeneration += 1;
  for (const key of [...state.recentProbes.keys()]) {
    if (key.startsWith("cwd:")) state.recentProbes.delete(key);
  }
  for (const key of [...state.dirty]) {
    if (key.startsWith("cwd:")) state.dirty.delete(key);
  }
  broadcast(state, {
    type: "index-invalidated",
    scope: "all-cwds",
    invalidationId: nextInvalidationId(state),
  });
}

/** Invalidate the project index (registry/session-dir structural change). */
export function bumpProjectIndex(): void {
  const state = getState();
  state.projectGeneration += 1;
  state.recentProbes.delete(projectTargetKey());
  state.dirty.add(projectTargetKey());
  broadcast(state, {
    type: "index-invalidated",
    scope: "projects",
    invalidationId: nextInvalidationId(state),
  });
}

/**
 * Invalidate the cwd containing `sessionId`. Async (must stat to validate the
 * projection path). Callers MUST fire-and-forget (`void`) this; any failure
 * falls back to `bumpAllSessionIndexes` so a failed targeted invalidation can
 * never silently become "no invalidation at all".
 */
export async function bumpSessionIndexBySessionId(sessionId: string): Promise<void> {
  try {
    const candidates = findProjectionPathsById(sessionId);
    for (const path of candidates) {
      try {
        const identity = readFileIdentity(path);
        const projection = getCachedProjection(path, identity);
        if (projection && projection.id === sessionId) {
          const cwd = canonicalizeCwd(projection.cwd);
          if (cwd) {
            bumpSessionIndex(cwd);
            return;
          }
        }
      } catch {
        // candidate vanished — keep looking
      }
    }
    bumpAllSessionIndexes();
  } catch {
    bumpAllSessionIndexes();
  }
}

export function subscribeIndexChanges(listener: (event: SessionIndexEvent) => void): () => void {
  const state = getState();
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

/**
 * Allocate a fresh invalidation id WITHOUT bumping any generation or
 * broadcasting. Used by the SSE route for per-connection initial invalidate
 * events (which must not trigger a cross-tab thundering herd).
 */
export function makeInvalidationId(): string {
  return nextInvalidationId(getState());
}

// ── cwd ↔ session-dir mapping ───────────────────────────────────────────────

export function registerCwdForSessionDir(canonicalCwd: string): void {
  const state = getState();
  const dir = getSessionDirForCwd(canonicalCwd);
  let set = state.cwdsBySessionDir.get(dir);
  if (!set) {
    set = new Set();
    state.cwdsBySessionDir.set(dir, set);
  }
  set.add(canonicalCwd);
}

export function getCwdsForSessionDir(dir: string): string[] {
  return [...(getState().cwdsBySessionDir.get(dir) ?? new Set<string>())];
}

// ── Bounded head read (kept local to avoid importing session-reader) ────────

function readFileHead(filePath: string, maxBytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    return buf.toString("utf-8", 0, bytesRead);
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function uuidFromFileName(fileName: string): string | null {
  const match = fileName.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match?.[0] ?? null;
}

/**
 * Bounded, best-effort discovery of the cwd for a session directory: read at
 * most 4KB of the first candidate `.jsonl` and only parse the header when the
 * first line is complete. Returns null on any ambiguity (never guesses).
 */
export function discoverCwdForSessionDir(dir: string): string | null {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort();
  } catch {
    return null;
  }
  const candidate = names[0];
  if (!candidate) return null;
  const head = readFileHead(join(dir, candidate), SESSION_DIR_HEAD_BYTES);
  const newline = head.indexOf("\n");
  if (newline === -1) return null; // incomplete first line / half-write
  const firstLine = head.slice(0, newline).trim();
  if (!firstLine) return null;
  try {
    const header = JSON.parse(firstLine) as { type?: unknown; cwd?: unknown };
    if (header.type === "session" && typeof header.cwd === "string" && header.cwd.trim()) {
      return canonicalizeCwd(header.cwd);
    }
  } catch {
    return null;
  }
  return null;
}

// ── Manifest computation ─────────────────────────────────────────────────────

class ScanChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScanChangedError";
  }
}

function isScanChanged(error: unknown): error is ScanChangedError {
  return error instanceof ScanChangedError;
}

export function computeCwdManifest(canonicalCwd: string, opts: { force?: boolean } = {}): CwdManifestEntry[] {
  const dir = getSessionDirForCwd(canonicalCwd);
  registerCwdForSessionDir(canonicalCwd);

  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  } catch (error) {
    if (isEnoent(error)) return []; // stable empty manifest
    throw error;
  }

  const entries: CwdManifestEntry[] = [];
  for (const fileName of names) {
    const filePath = join(dir, fileName);
    let identity: FileIdentity;
    try {
      identity = readFileIdentity(filePath);
    } catch (error) {
      if (isEnoent(error)) throw new ScanChangedError(`Session file vanished mid-scan: ${fileName}`);
      throw error;
    }

    let sessionId = uuidFromFileName(fileName);
    if (!sessionId && !opts.force) {
      const projection = getCachedProjection(filePath, identity);
      if (projection && canonicalizeCwd(projection.cwd) === canonicalCwd) {
        sessionId = projection.id;
      }
    }

    let metadata: FileIdentity | null = null;
    if (sessionId) {
      metadata = readFileIdentityOrMissing(getSessionMetaPath(sessionId));
    }

    entries.push({ fileName, session: identity, sessionId, metadata });
  }

  entries.sort((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0));
  return entries;
}

export function cwdManifestRevision(entries: CwdManifestEntry[]): string {
  return sha256Hex(stableStringify(entries));
}

export interface ProjectManifestSessionDir {
  name: string;
  identity: FileIdentity;
}

export function computeProjectManifest(): { registryDigest: string; sessionDirs: ProjectManifestSessionDir[] } {
  const registryResult = readProjectRegistryStrict();
  if (!registryResult.ok && !registryResult.missing) {
    throw new Error(registryResult.error); // malformed → unstable (stale/error)
  }
  const registry = registryResult.ok ? registryResult.registry : emptyRegistry();
  const registryDigest = sha256Hex(stableStringify(structuralRegistryView(registry)));

  const sessionsDir = getSessionsDir();
  let subdirs: string[];
  try {
    subdirs = readdirSync(sessionsDir);
  } catch (error) {
    if (isEnoent(error)) subdirs = [];
    else throw error;
  }

  const sessionDirs: ProjectManifestSessionDir[] = [];
  for (const name of subdirs) {
    const full = join(sessionsDir, name);
    let identity: FileIdentity;
    try {
      if (!statSync(full).isDirectory()) continue;
      identity = readFileIdentity(full);
    } catch (error) {
      if (isEnoent(error)) throw new ScanChangedError(`Session dir vanished mid-scan: ${name}`);
      throw error;
    }
    sessionDirs.push({ name, identity });
  }
  sessionDirs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return { registryDigest, sessionDirs };
}

export function projectManifestRevision(manifest: { registryDigest: string; sessionDirs: ProjectManifestSessionDir[] }): string {
  return sha256Hex(stableStringify(manifest));
}

// ── Probe orchestration ─────────────────────────────────────────────────────

export interface ProbeOptions {
  nonJoinable?: boolean;
}

/** Compute the revision for a target, with a single internal retry on transient scan changes. */
function computeRevision(target: IndexTarget, mode: ProbeMode): { revision: string; registryDigest?: string } {
  if (target.kind === "projects") {
    return computeWithRetry(() => {
      const manifest = computeProjectManifest();
      return { revision: projectManifestRevision(manifest), registryDigest: manifest.registryDigest };
    });
  }
  return computeWithRetry(() => {
    const entries = computeCwdManifest(target.cwd, { force: mode === "force" });
    return { revision: cwdManifestRevision(entries) };
  });
}

function computeWithRetry<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (!isScanChanged(error)) throw error;
    // One internal retry for a directory that changed mid-scan.
    return fn();
  }
}

function createProbe(
  target: IndexTarget,
  mode: ProbeMode,
  generation: string,
  key: string,
  lockKey: string,
): Promise<ProbeResult> {
  const state = getState();
  const self: { promise?: Promise<ProbeResult> } = {};
  self.promise = (async (): Promise<ProbeResult> => {
    try {
      const computed = computeRevision(target, mode);
      const currentGen = currentGeneration(target);
      if (currentGen !== generation) {
        // A newer generation superseded this probe while it was scanning.
        return { revision: null, generation: currentGen, stale: true };
      }
      state.latestStable.set(key, { revision: computed.revision, generation });
      if (computed.registryDigest !== undefined) {
        state.lastRegistryDigest = computed.registryDigest;
      }
      if (mode === "cached") {
        const result: ProbeResult = { revision: computed.revision, generation, stale: false };
        state.recentProbes.set(key, { generation, result, expiresAt: Date.now() + RECENT_PROBE_TTL_MS });
        return result;
      }
      state.dirty.delete(key);
      return { revision: computed.revision, generation, stale: false };
    } catch (error) {
      return {
        revision: null,
        generation,
        stale: true,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (state.probeLocks.get(lockKey) === self.promise) {
        state.probeLocks.delete(lockKey);
      }
    }
  })();
  return self.promise;
}

export function probeIndex(target: IndexTarget, mode: ProbeMode, opts: ProbeOptions = {}): Promise<ProbeResult> {
  const state = getState();
  const key = targetKey(target);
  const generation = currentGeneration(target);

  if (mode === "cached" && !opts.nonJoinable) {
    const recent = state.recentProbes.get(key);
    if (recent && recent.generation === generation && Date.now() < recent.expiresAt) {
      return Promise.resolve(recent.result);
    }
  }

  const lockKey = `${key}:${mode}:${generation}`;
  if (!opts.nonJoinable) {
    const inflight = state.probeLocks.get(lockKey);
    if (inflight) return inflight;
  }

  const promise = createProbe(target, mode, generation, key, lockKey);
  state.probeLocks.set(lockKey, promise);
  return promise;
}

// ── fs.watch coverage (best-effort; polling is the correctness backstop) ────

let sessionsWatcher: FSWatcher | null = null;
let registryDirWatcher: FSWatcher | null = null;
let watchDegraded = false;
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleDebounce(key: string, delayMs: number, fn: () => void): void {
  const existing = debounceTimers.get(key);
  if (existing) clearTimeout(existing);
  debounceTimers.set(
    key,
    setTimeout(() => {
      debounceTimers.delete(key);
      try {
        fn();
      } catch {
        // ignore
      }
    }, delayMs),
  );
}

function handleSessionsWatchEvent(relativePath: string | null): void {
  if (!relativePath) return;
  const topLevel = relativePath.split(/[/\\]/)[0];
  if (!topLevel) return;
  const sessionsDir = getSessionsDir();
  const dir = join(sessionsDir, topLevel);

  scheduleDebounce(`session:${dir}`, 400, () => {
    const cwds = getCwdsForSessionDir(dir);
    if (cwds.length > 0) {
      for (const cwd of cwds) bumpSessionIndex(cwd);
      // A new/deleted session dir also changes the project manifest.
      bumpProjectIndex();
    } else {
      bumpProjectIndex();
      const discovered = discoverCwdForSessionDir(dir);
      if (discovered) {
        registerCwdForSessionDir(discovered);
        bumpSessionIndex(discovered);
      }
    }
  });
}

function handleRegistryWatchEvent(): void {
  scheduleDebounce("registry", 400, () => {
    try {
      const result = readProjectRegistryStrict();
      if (!result.ok && !result.missing) return; // transient/invalid — ignore
      const registry = result.ok ? result.registry : emptyRegistry();
      const digest = sha256Hex(stableStringify(structuralRegistryView(registry)));
      const state = getState();
      if (state.lastRegistryDigest !== null && digest === state.lastRegistryDigest) {
        return; // e.g. only lastAccessed touched — no structural change
      }
      state.lastRegistryDigest = digest;
      bumpProjectIndex();
    } catch {
      // ignore
    }
  });
}

export function ensureIndexWatch(): void {
  if (globalThis.__piSessionIndexWatchStarted) return;
  globalThis.__piSessionIndexWatchStarted = true;

  try {
    const sessionsDir = getSessionsDir();
    if (existsSync(sessionsDir)) {
      sessionsWatcher = fsWatch(sessionsDir, { recursive: true }, (_eventType, filename) => {
        handleSessionsWatchEvent(filename?.toString() ?? null);
      });
      sessionsWatcher.on("error", () => {
        watchDegraded = true;
        try {
          sessionsWatcher?.close();
        } catch {
          // ignore
        }
        sessionsWatcher = null;
      });
    }
  } catch {
    watchDegraded = true;
  }

  try {
    const registryPath = getProjectsPath();
    const registryDir = dirname(registryPath);
    const registryBase = basename(registryPath);
    registryDirWatcher = fsWatch(registryDir, (_eventType, filename) => {
      if (filename && filename.toString() === registryBase) handleRegistryWatchEvent();
    });
    registryDirWatcher.on("error", () => {
      try {
        registryDirWatcher?.close();
      } catch {
        // ignore
      }
      registryDirWatcher = null;
    });
  } catch {
    // registry dir unwatchable — poll will converge
  }
}

export function isWatchDegraded(): boolean {
  return watchDegraded;
}
