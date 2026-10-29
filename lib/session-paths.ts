import { parse, resolve, join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/**
 * Dependency-light path helpers shared by the session index/watch layer, the
 * projection cache and the meta store. Only depends on `node:path` and pi's
 * `getAgentDir()` — never on `session-reader.ts` (avoids a dependency cycle).
 */

export function getSessionsDir(): string {
  return join(getAgentDir(), "sessions");
}

export function getSessionMetaDir(): string {
  return join(getAgentDir(), "session-meta");
}

export function getSessionMetaPath(sessionId: string): string {
  return join(getSessionMetaDir(), `${sessionId}.json`);
}

/**
 * Strip trailing separators without collapsing a filesystem root.
 * `C:\` and `\\server\share\` must stay intact; `C:\a\` becomes `C:\a`.
 */
export function stripTrailingSeparators(resolved: string, root: string): string {
  if (resolved === root) return resolved;
  return resolved.replace(/[/\\]+$/, "");
}

/**
 * Canonical cwd: trim, lexical-normalize via `path.resolve`, strip trailing
 * separators. Deliberately does NOT call `realpath` (a legal symlink cwd must
 * not be silently merged) and does not case-fold.
 */
export function canonicalizeCwd(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return trimmed;
  const resolved = resolve(trimmed);
  return stripTrailingSeparators(resolved, parse(resolved).root);
}

/**
 * The on-disk session subdirectory for a canonical cwd. This encoding is
 * lossy/one-way and can collide — the directory is only a candidate scan
 * scope, never a proof of cwd ownership (see §5.2 of the design).
 */
export function getSessionDirForCwd(canonicalCwd: string): string {
  const resolvedCwd = resolve(canonicalCwd);
  const safePath = `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(getAgentDir(), "sessions", safePath);
}
