/**
 * Bounded "which entry did the SDK just append?" lookup.
 *
 * `message_end` carries no entry id, so the wrapper matches it against the
 * session's entries to give the client a real id (Fork/navigate need one). The
 * entry is almost always the LAST one, but the file copy can lag, which is why
 * the old code scanned every entry backwards and `JSON.stringify`'d each
 * candidate — on a 5000-entry session with base64 tool results that is a long
 * synchronous block on the event loop for every single `message_end`.
 *
 * Newest-first inside a small window: past that, a synthetic id is a better
 * answer than a 5000-entry scan (see `syntheticEntryId()` in `rpc-manager`).
 *
 * Dependency-free so `npm test` can load it.
 */

/** How far back from the tail a match may be. */
export const ENTRY_MATCH_WINDOW = 20;

export interface MatchableEntry {
  type?: string;
  id?: string;
}

/**
 * Newest-first search restricted to the last `window` entries.
 * Returns `undefined` when nothing in that window matches.
 */
export function findAppendedEntry<T extends MatchableEntry>(
  entries: readonly T[],
  matches: (entry: T) => boolean,
  window: number = ENTRY_MATCH_WINDOW,
): T | undefined {
  if (!Array.isArray(entries) || entries.length === 0) return undefined;
  if (!(window > 0)) return undefined;
  const start = Math.max(0, entries.length - window);
  for (let index = entries.length - 1; index >= start; index -= 1) {
    const entry = entries[index];
    if (!entry) continue;
    try {
      if (matches(entry)) return entry;
    } catch {
      // A predicate that throws on one entry must not hide a later match.
      continue;
    }
  }
  return undefined;
}
