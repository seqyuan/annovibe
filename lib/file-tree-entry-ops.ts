import { lstatSync, rmSync, unlinkSync } from "fs";
import type { Stats } from "fs";

/**
 * Directory-entry operations for the file tree (delete / reveal).
 *
 * Both routes act on the *entry* in its parent directory, never on what a
 * symbolic link points at. That is why everything here is `lstat` + `unlink`:
 * resolving the last segment would turn "remove this link" into "remove the
 * link target", including targets outside the allowed roots.
 *
 * Authorization stays in `lib/file-access.ts` (`isFileEntryAllowed`).
 */

/** `lstat` an entry; a missing path is `null`, every other error propagates. */
export function lstatEntry(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Remove a directory entry. Symlinks (and plain files) are unlinked, which
 * cannot touch their target; real directories are removed recursively. An
 * already-missing path is a no-op so a double click stays idempotent.
 */
export function removeEntry(target: string): void {
  const st = lstatEntry(target);
  if (!st) return;

  if (st.isDirectory()) {
    rmSync(target, { recursive: true, force: true });
    return;
  }

  try {
    unlinkSync(target);
  } catch (error) {
    // A concurrent delete is not an error; anything else (EACCES, EISDIR) is.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
