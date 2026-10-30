import { readdirSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { listAllSessions } from "./session-reader.ts";
import { readProjectRegistryStrict } from "./project-registry.ts";
import {
  assertProjectPathsAllowed,
  canonicalizeNewPathWithinRoots,
  isExistingPathWithinRoots,
  isNewPathWithinRoots,
  isPathEntryWithinRoots,
  isPathWithinRoots,
  normalizeSlashes,
  ProjectAccessDeniedError,
} from "./path-security.ts";

export { ProjectAccessDeniedError };

/**
 * Allowed filesystem roots for every file-facing API route.
 *
 * The web UI is intentionally *not* a general filesystem browser. A path is
 * readable/writable only when it lives under:
 *
 *  - a cwd recorded by a persisted pi session
 *  - a project registered in AnnoVibe
 *  - a `~/pi-cwd-*` directory created by the default-cwd endpoint
 *  - a root explicitly allowed after the user selects it in a picker
 *
 * Stored on globalThis so the cache and explicit roots survive Next.js
 * hot-reload. The 5s TTL keeps newly-created sessions/projects responsive
 * without re-scanning every session on every file request.
 */

declare global {
  var __annovibeAllowedRootsCache: { roots: Set<string>; expiresAt: number } | undefined;
  var __annovibeAdditionalAllowedRoots: Set<string> | undefined;
}

const ALLOWED_ROOTS_TTL_MS = 5_000;

function getAdditionalRoots(): Set<string> {
  if (!globalThis.__annovibeAdditionalAllowedRoots) {
    globalThis.__annovibeAdditionalAllowedRoots = new Set();
  }
  return globalThis.__annovibeAdditionalAllowedRoots;
}

/** Make a root browsable immediately (project picker, default cwd, worktrees). */
export function allowFileRoot(root: string): void {
  const trimmed = root?.trim();
  if (!trimmed) return;
  const normalized = normalizeSlashes(trimmed);
  getAdditionalRoots().add(normalized);
  globalThis.__annovibeAllowedRootsCache?.roots.add(normalized);
}

export function getAdditionalAllowedRoots(): ReadonlySet<string> {
  return getAdditionalRoots();
}

export function invalidateAllowedFileRoots(): void {
  globalThis.__annovibeAllowedRootsCache = undefined;
}

export async function getAllowedFileRoots(): Promise<Set<string>> {
  const now = Date.now();
  const cached = globalThis.__annovibeAllowedRootsCache;
  if (cached && cached.expiresAt > now) return cached.roots;

  const roots = new Set<string>();

  try {
    const sessions = await listAllSessions();
    for (const session of sessions) {
      if (session.cwd) roots.add(normalizeSlashes(session.cwd));
    }
  } catch {
    // A broken session store must not silently empty the allow-list for paths
    // that are already known; keep going with projects + explicit roots.
  }

  const registry = readProjectRegistryStrict();
  if (registry.ok) {
    for (const record of Object.values(registry.registry.projects)) {
      if (record.cwd) roots.add(normalizeSlashes(record.cwd));
    }
  }

  try {
    for (const name of readdirSync(homedir())) {
      if (/^pi-cwd-\d{8}$/.test(name)) {
        roots.add(normalizeSlashes(join(homedir(), name)));
      }
    }
  } catch {
    // ignore unreadable home
  }

  for (const root of getAdditionalRoots()) roots.add(root);

  globalThis.__annovibeAllowedRootsCache = {
    roots,
    expiresAt: now + ALLOWED_ROOTS_TTL_MS,
  };
  return roots;
}

/** Authorize a path lexically, without touching the filesystem. */
export function isFilePathAllowed(target: string, allowedRoots: Iterable<string>): boolean {
  return isPathWithinRoots(target, allowedRoots);
}

/** Authorize an existing path after resolving symbolic links. */
export function isExistingFilePathAllowed(target: string, allowedRoots: Iterable<string>): boolean {
  return isExistingPathWithinRoots(target, allowedRoots);
}

/**
 * Authorize a path that may not exist yet (new file / mkdir / rename target).
 *
 * The lexical check covers the target, while the nearest existing ancestor
 * must also resolve inside the roots — otherwise `allowed/link/new.txt` could
 * escape through a symlinked directory.
 */
export function isNewFilePathAllowed(target: string, allowedRoots: Iterable<string>): boolean {
  return isNewPathWithinRoots(target, allowedRoots);
}

/**
 * Authorize a new path and return the path the write must actually use.
 *
 * The write routes need this because `mkdirNoFollow` refuses *any* symlinked
 * segment: a project root that is itself a symlink authorizes fine but then
 * fails with ELOOP. Canonicalizing first (realpath of the nearest existing
 * ancestor) keeps the strict no-follow walk on real directories.
 */
export function canonicalizeAuthorizedWritePath(
  target: string,
  allowedRoots: Iterable<string>,
): string {
  return canonicalizeNewPathWithinRoots(target, allowedRoots);
}

/**
 * Authorize a directory entry (file / link / directory) without following the
 * last segment — the delete and reveal routes operate on the entry itself.
 */
export function isFileEntryAllowed(target: string, allowedRoots: Iterable<string>): boolean {
  return isPathEntryWithinRoots(target, allowedRoots);
}

/** True when an existing directory is one of the file-access roots. */
export async function isProjectCwdAllowed(cwd: string): Promise<boolean> {
  if (!cwd) return false;
  const roots = await getAllowedFileRoots();
  return isExistingFilePathAllowed(cwd, roots);
}

/**
 * Authorize a project cwd and any files that will be created or overwritten.
 * Roots are loaded once so a multi-target check does not rescan sessions.
 */
export async function assertProjectWriteAllowed(
  cwd: string,
  targetPaths: string[] = [],
): Promise<void> {
  const roots = await getAllowedFileRoots();
  assertProjectPathsAllowed(cwd, targetPaths, roots);
}
