/**
 * Session title resolution from persisted entries.
 *
 * Mirrors `SessionManager.getSessionName()`: the *last* `session_info` entry
 * wins, a blank name explicitly clears the title, and there is no fallback to
 * an earlier name. Kept dependency-free (only `import type`) so the route can
 * drop its second full `SessionManager.open()` — on a 51 MB session that call
 * alone cost ~323 ms even when the parsed entries were already cached.
 */

import type { SessionEntry } from "./types";

export function getSessionNameFromEntries(entries: readonly SessionEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { type?: string; name?: unknown };
    if (entry.type !== "session_info") continue;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    return name || undefined;
  }
  return undefined;
}
