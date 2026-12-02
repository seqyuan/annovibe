import { existsSync, lstatSync } from "fs";
import path from "path";
import { realpathForSecurity } from "./realpath.ts";

/**
 * Path containment helpers shared by every filesystem-facing API route.
 *
 * There is exactly one implementation of the "is this path inside an allowed
 * root" question. Routes must call these helpers instead of rolling their own
 * startsWith checks — a single missed normalization is enough to turn a file
 * browser into an arbitrary filesystem writer.
 */

const WINDOWS_ABSOLUTE_RE = /^[a-zA-Z]:[\\/]/;

export function normalizeSlashes(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function isWindowsAbsolutePath(filePath: string): boolean {
  return WINDOWS_ABSOLUTE_RE.test(filePath)
    || filePath.startsWith("\\\\")
    || filePath.startsWith("//");
}

/**
 * Lexical containment check. Accepts either canonical form on both sides: it
 * re-resolves through path.win32/path.posix and case-folds on Windows, so
 * separator style and drive-letter case never decide the answer.
 */
export function isPathWithinRoots(target: string, roots: Iterable<string>): boolean {
  for (const root of roots) {
    const useWindowsRules = isWindowsAbsolutePath(target) || isWindowsAbsolutePath(root);
    const resolver = useWindowsRules ? path.win32 : path;
    const sep = useWindowsRules ? "\\" : path.sep;
    const normalized = resolver.resolve(target);
    const normalizedRoot = resolver.resolve(root);
    const comparable = useWindowsRules ? normalized.toLowerCase() : normalized;
    const comparableRoot = useWindowsRules ? normalizedRoot.toLowerCase() : normalizedRoot;
    const rootWithSep = comparableRoot.endsWith(sep) ? comparableRoot : comparableRoot + sep;
    if (comparable === comparableRoot || comparable.startsWith(rootWithSep)) return true;
  }
  return false;
}

/**
 * Authorize an existing path after resolving symbolic links.
 *
 * A lexical check alone is insufficient: a symlink placed inside an allowed
 * root can point at any file on disk. `realpathForSecurity` follows every
 * component with kernel semantics (a plain `realpathSync` would fold `..`
 * lexically and disagree with the `open`/`lstat`/`unlink` that follows), and
 * the roots are resolved the same way so a symlinked root still works.
 */
export function isExistingPathWithinRoots(target: string, roots: Iterable<string>): boolean {
  let realTarget: string;
  try {
    realTarget = realpathForSecurity(target);
  } catch {
    return false;
  }

  const realRoots = new Set<string>();
  for (const root of roots) {
    try {
      realRoots.add(realpathForSecurity(root));
    } catch {
      // Stale roots (removed sessions/projects) must not fail the whole check.
    }
  }
  return isPathWithinRoots(realTarget, realRoots);
}

/**
 * Authorize a path that may not exist yet. The lexical target must sit inside
 * a root, and the nearest existing ancestor must realpath inside the roots.
 */
export function isNewPathWithinRoots(target: string, allowedRoots: Iterable<string>): boolean {
  // Keep the lexical contract first, then verify with kernel semantics: the
  // lexical check alone accepts `root/link/../new.txt`, which really writes to
  // the link target's parent.
  const roots = Array.from(allowedRoots);
  if (!isPathWithinRoots(target, roots)) return false;

  let canonical: string;
  try {
    canonical = resolveNewPathCanonical(target);
  } catch {
    return false;
  }

  const realRoots = new Set<string>();
  for (const root of roots) {
    try {
      realRoots.add(realpathForSecurity(root));
    } catch {
      // Stale roots (removed sessions/projects) must not fail the whole check.
    }
  }
  if (!isPathWithinRoots(canonical, realRoots)) return false;

  // `lstatSync` resolves the raw path with kernel semantics, which is exactly
  // what we need to decide whether the last segment is itself a link.
  try {
    if (lstatSync(target).isSymbolicLink()) return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") return false;
  }

  return true;
}

/**
 * Authorize a directory entry (file, link, or directory) without following the
 * last segment.
 *
 * `isExistingPathWithinRoots` resolves the whole path, so a link inside a root
 * that points outside it is rejected — including a dangling one. Deleting or
 * revealing the *entry* never touches the link target, so the rule is: either
 * the fully resolved path is inside the roots, or the parent directory really
 * is inside the roots and only the basename is operated on.
 *
 * The parent is taken from the **raw** target on purpose: `path.dirname` of a
 * lexically resolved path drops the `link/..` pair, and the resolved parent is
 * then the root instead of the link's real parent.
 */
export function isPathEntryWithinRoots(target: string, roots: Iterable<string>): boolean {
  if (isExistingPathWithinRoots(target, roots)) return true;
  const absolute = path.resolve(target);
  const parent = path.dirname(target);
  if (parent === absolute) return false;
  return isPathWithinRoots(absolute, roots) && isExistingPathWithinRoots(parent, roots);
}

/**
 * True when `target` is the agent dir or sits inside it.
 *
 * The agent dir (`~/.pi/agent`, or whatever `PI_CODING_AGENT_DIR` points at) is
 * **not a workspace**: it holds `auth.json` (provider API keys / OAuth tokens),
 * `web-auth.json` (the bcrypt password hash and the TOTP secret) and
 * `models.json`. AGENTS.md states the invariant "the file-access roots do not
 * include it" — that sentence alone is not enough, because the project picker
 * legitimately makes a **parent** of it a root: `$HOME` is a common workspace,
 * and then `~/.pi/agent/auth.json` is inside an allowed root.
 *
 * `agentDir` is a parameter (not an env read) so this stays a pure question and
 * `npm test` can prove it without touching the real agent dir.
 *
 * Kernel semantics matter here for the same reason as everywhere else in this
 * module: a symlink inside an allowed root must not reach the agent dir, and a
 * *new* path under a symlinked parent must be judged by its real parent.
 */
export function isPathWithinAgentDir(target: string, agentDir: string): boolean {
  if (!target || !agentDir) return false;
  if (isPathWithinRoots(target, [agentDir])) return true;

  let canonicalTarget: string;
  try {
    canonicalTarget = resolveNewPathCanonical(target);
  } catch {
    // Unresolvable target (permissions, ELOOP, a missing ancestor chain): the
    // lexical answer above is all we have, and it said "no".
    return false;
  }

  let canonicalAgentDir: string;
  try {
    canonicalAgentDir = realpathForSecurity(agentDir);
  } catch {
    // The agent dir does not exist yet — nothing to protect there.
    canonicalAgentDir = agentDir;
  }

  return isPathWithinRoots(canonicalTarget, [canonicalAgentDir]);
}

/**
 * Canonicalize a path that may not exist yet: `realpath` of the nearest
 * existing ancestor plus the remaining (non-existent) segments.
 *
 * Only `ENOENT` walks up; any other error (permissions, ELOOP, ENOTDIR) is
 * rethrown so a caller never gets a silently lexically-resolved answer.
 */
export function resolveNewPathCanonical(target: string): string {
  // Deliberately *not* `path.resolve(target)`: that folds `..` lexically before
  // the symlink in front of it is followed, so `root/link/../new.txt` would be
  // canonicalized to `root/new.txt` while the write lands in the link target's
  // parent. Walking the raw string with `path.dirname` keeps kernel semantics,
  // because each `realpathForSecurity` call sees the real `..`.
  let cursor = target;
  const missing: string[] = [];
  for (let depth = 0; depth < 64; depth++) {
    try {
      const real = realpathForSecurity(cursor);
      return missing.length === 0 ? real : path.join(real, ...missing.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) throw error;
      missing.push(path.basename(cursor));
      cursor = parent;
    }
  }
  const error = new Error(`ENOENT: too many non-existent segments in ${target}`) as NodeJS.ErrnoException;
  error.code = "ENOENT";
  throw error;
}

/**
 * Authorize a not-yet-existing path and return its canonical form.
 *
 * Authorization runs on the **caller's** path only: the lexical roots plus the
 * nearest existing ancestor's realpath. The canonical result must never be
 * re-checked against the lexical roots — a symlinked root (`/tmp/link` →
 * `/tmp/real`) would fail that comparison even though the write is legitimate.
 */
export function canonicalizeNewPathWithinRoots(
  target: string,
  allowedRoots: Iterable<string>,
): string {
  if (!isNewPathWithinRoots(target, allowedRoots)) {
    throw new ProjectAccessDeniedError(target);
  }
  return resolveNewPathCanonical(target);
}

/** Thrown when a project cwd or write target is outside the allowed roots. */
export class ProjectAccessDeniedError extends Error {
  readonly code = "PROJECT_ACCESS_DENIED";
  readonly target: string;

  constructor(target: string) {
    super("Access denied");
    this.name = "ProjectAccessDeniedError";
    this.target = target;
  }
}

/**
 * Check a project cwd and its write targets against an already-loaded root set.
 * Callers fetch roots once, then pass them here.
 */
export function assertProjectPathsAllowed(
  cwd: string,
  targetPaths: readonly string[],
  allowedRoots: Iterable<string>,
): void {
  if (!cwd || !isExistingPathWithinRoots(cwd, allowedRoots)) {
    throw new ProjectAccessDeniedError(cwd);
  }
  for (const target of targetPaths) {
    const allowed = existsSync(target)
      ? isExistingPathWithinRoots(target, allowedRoots)
      : isNewPathWithinRoots(target, allowedRoots);
    if (!allowed) throw new ProjectAccessDeniedError(target);
  }
}
