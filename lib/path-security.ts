import { realpathSync } from "fs";
import path from "path";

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
 * root can point at any file on disk. `realpathSync` follows every component,
 * and the roots are resolved the same way so a symlinked root still works.
 */
export function isExistingPathWithinRoots(target: string, roots: Iterable<string>): boolean {
  let realTarget: string;
  try {
    realTarget = realpathSync(target);
  } catch {
    return false;
  }

  const realRoots = new Set<string>();
  for (const root of roots) {
    try {
      realRoots.add(realpathSync(root));
    } catch {
      // Stale roots (removed sessions/projects) must not fail the whole check.
    }
  }
  return isPathWithinRoots(realTarget, realRoots);
}
