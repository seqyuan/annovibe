import { randomUUID } from "crypto";
import { chmodSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import { basename, dirname, join } from "path";

/**
 * Replace a file atomically. `rename` is atomic on the same filesystem, so a
 * crash mid-write leaves the original intact.
 *
 * Pass `mode` when the target must keep a specific permission (session files use
 * the process default); omit it to inherit the replaced file's mode when it
already exists, or the umask default otherwise.
 */
export function writeFileAtomicSync(path: string, contents: string, mode?: number): void {
  const dir = dirname(path);
  const tempPath = join(dir, `.${basename(path)}-${randomUUID()}.tmp`);
  let resolvedMode = mode;
  if (resolvedMode === undefined) {
    try {
      resolvedMode = statSync(path).mode & 0o777;
    } catch {
      resolvedMode = undefined; // new file: let the umask decide
    }
  }
  let operationFailed = false;

  try {
    writeFileSync(tempPath, contents, {
      encoding: "utf8",
      flag: "wx",
      ...(resolvedMode !== undefined ? { mode: resolvedMode } : {}),
      flush: true,
    });
    // `writeFileSync`'s `mode` is masked by the process umask (0664 & ~022 = 0644),
    // so an atomic replace silently tightened session files on any host with the
    // common 022 umask. chmod is not masked: it sets the bits we asked for.
    if (resolvedMode !== undefined) chmodSync(tempPath, resolvedMode);
    renameSync(tempPath, path);
  } catch (error) {
    operationFailed = true;
    throw error;
  } finally {
    try {
      unlinkSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !operationFailed) {
        throw error;
      }
    }
  }
}

/**
 * Replace a file atomically without exposing credentials through default
 * process permissions. The caller must create the parent directory first.
 *
 * `mode: 0o600` keeps `models.json` / `auth.json` private regardless of the
 * process umask.
 */
export function writePrivateFileAtomicSync(path: string, contents: string): void {
  writeFileAtomicSync(path, contents, 0o600);
}
