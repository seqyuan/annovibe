/**
 * Write-boundary check for `PATCH /api/skills`.
 *
 * A skill file is writable only when the server's own skill loader returned it
 * for the same cwd. That is a membership allow-list, not a path-prefix guess:
 * skills legitimately live under `~/.pi/agent/skills`, package directories,
 * project `.agents/skills`, and arbitrary settings entries, so no fixed root
 * list can cover them. Membership also means an attacker cannot point the
 * route at `/etc/passwd` or at a symlink that escapes a skill directory.
 *
 * Kept dependency-free (node builtins only) so `npm test` can run it through
 * `node --experimental-strip-types`.
 */

import { realpathForSecurity } from "./realpath.ts";

export interface SkillPathLike {
  filePath?: string | null;
}

type RealPathFn = (path: string) => string;

function normalize(path: string): string {
  return path.replace(/\\/g, "/");
}

function defaultRealPath(path: string): string {
  return normalize(realpathForSecurity(path));
}

/**
 * True when `filePath` resolves to the same real path as one of the loaded
 * skills. Symlinked skill directories are supported because both sides are
 * compared after `realpath`.
 */
export function isLoadedSkillPath(
  filePath: string,
  skills: readonly SkillPathLike[],
  realPath: RealPathFn = defaultRealPath,
): boolean {
  const trimmed = filePath?.trim();
  if (!trimmed) return false;

  let target: string;
  try {
    target = realPath(trimmed);
  } catch {
    return false;
  }

  for (const skill of skills) {
    const candidate = skill?.filePath;
    if (!candidate) continue;
    try {
      if (realPath(candidate) === target) return true;
    } catch {
      // Missing/stale skill file: ignore, keep checking the rest.
    }
  }
  return false;
}
