/**
 * Session ids are joined into filesystem paths (`session-meta/<id>.json`).
 * Validate before the join: an id like `../../config` must never reach disk.
 *
 * Kept dependency-free (node builtins only, none currently) so `npm test` can
 * import it directly.
 */

// No leading dot (blocks ".", "..", hidden files); underscores are needed for
// the `__new__<uuid>` placeholder key.
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

export function isSafeSessionId(sessionId: unknown): sessionId is string {
  return typeof sessionId === "string"
    && SAFE_SESSION_ID_RE.test(sessionId)
    && !sessionId.includes("..");
}
