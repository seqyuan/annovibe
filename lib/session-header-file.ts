/**
 * Session header materialization — pure fs, no SDK imports.
 *
 * pi's `_persist()` refuses to write anything until a session holds a
 * user/assistant message, so a freshly created session has an assigned filename
 * but no file on disk. Both the empty-session fork branch and
 * `openOrCreateSessionManager()` in `lib/rpc-manager.ts` write the header
 * themselves; this is the single rule for that write.
 */

import { mkdirSync, writeFileSync } from "fs";
import { dirname } from "path";

/**
 * Write one JSONL header line to `sessionFile`, creating the parent directory
 * if needed.
 *
 * `flag: "wx"` is load-bearing, never downgrade it to the default `w`: `wx`
 * fails with `EEXIST` when the file already exists, so a header write can never
 * truncate someone else's session (this also closes the `existsSync`-then-write
 * TOCTOU gap). It matches the SDK's own `_persist()` (`openSync(path, "wx")`)
 * and keeps the default `0o666 & ~umask` mode. `header` comes from the SDK's
 * `getHeader()` — `version` and the session id are the SDK's, not ours.
 */
export function materializeSessionHeader(sessionFile: string, header: unknown): void {
  mkdirSync(dirname(sessionFile), { recursive: true });
  writeFileSync(sessionFile, `${JSON.stringify(header)}\n`, { encoding: "utf8", flag: "wx" });
}
