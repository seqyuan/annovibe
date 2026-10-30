import { realpathSync } from "node:fs";

/**
 * `realpath` with kernel semantics.
 *
 * Node's JavaScript `fs.realpathSync` normalizes `..` **lexically** before it
 * follows anything, while `open` / `lstat` / `unlink` / `rename` resolve the
 * components left-to-right. For `root/link/../secret.txt` (where `link` is a
 * symlink pointing outside `root`) the two therefore disagree:
 *
 *   - `fs.realpathSync(target)`     -> `root/secret.txt`   (looks contained)
 *   - `fs.realpathSync.native(target)` -> `outside/secret.txt` (what unlink hits)
 *
 * Authorization must agree with the operation that follows it, so every
 * security-relevant `realpath` goes through this helper.
 */
export function realpathForSecurity(target: string): string {
  const real = realpathSync.native(target);
  // Windows native realpath may use the \\?\ namespace prefix.
  if (real.startsWith("\\\\?\\UNC\\")) return `\\\\${real.slice(8)}`;
  if (real.startsWith("\\\\?\\")) return real.slice(4);
  return real;
}
