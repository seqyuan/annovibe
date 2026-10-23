/**
 * Pure helpers for the composer's `@` file autocomplete.
 *
 * Kept dependency-free so the matching rules can be unit-tested under
 * `node --test` and reused by the file-index route for server-side queries.
 */

export interface AtQueryMatch {
  /** Index of the "@" character in the text. */
  start: number;
  /** Text typed after the "@" (quotes stripped); may be empty. */
  query: string;
  /** True when the token uses the `@"..."` quoted form. */
  quoted: boolean;
}

export interface FileIndexEntry {
  /** Path relative to the session cwd, "/"-separated. */
  path: string;
  isDir: boolean;
}

/**
 * Detect an `@` file token immediately before the cursor.
 *
 * The `@` must be at the start of the text or preceded by whitespace (same
 * rule as the pi TUI), so emails like foo@bar never trigger. Supports the
 * in-progress quoted form `@"my dir/fi`.
 */
export function extractAtQuery(textBeforeCursor: string): AtQueryMatch | null {
  const quoted = /(?:^|\s)@"([^"\n]*)$/.exec(textBeforeCursor);
  if (quoted) {
    return {
      start: textBeforeCursor.length - (quoted[1].length + 2),
      query: quoted[1],
      quoted: true,
    };
  }

  const plain = /(?:^|\s)@([^\s@]*)$/.exec(textBeforeCursor);
  if (!plain) return null;
  return {
    start: textBeforeCursor.length - plain[1].length - 1,
    query: plain[1],
    quoted: false,
  };
}

/** True when every character of `needle` appears in `haystack` in order. */
export function isSubsequence(haystack: string, needle: string): boolean {
  if (!needle) return true;
  let cursor = 0;
  for (const char of haystack) {
    if (char === needle[cursor]) cursor += 1;
    if (cursor === needle.length) return true;
  }
  return false;
}

function basename(filePath: string): string {
  const index = filePath.lastIndexOf("/");
  return index === -1 ? filePath : filePath.slice(index + 1);
}

function scoreEntry(entry: FileIndexEntry, query: string): number | null {
  const path = entry.path.toLowerCase();
  const name = basename(path);
  const q = query.toLowerCase();

  if (!q) return 0;
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (path.startsWith(q)) return 2;
  if (name.includes(q)) return 3;
  if (path.includes(q)) return 4;
  if (isSubsequence(path, q)) return 5;
  return null;
}

/**
 * Rank entries for a query: basename matches first, then full-path matches,
 * then subsequence matches. Shorter paths win ties; directories are kept
 * ahead of files with the same score so drill-down stays predictable.
 */
export function filterFileEntries(
  entries: readonly FileIndexEntry[],
  query: string,
  limit = 12,
): FileIndexEntry[] {
  const trimmed = query.trim();
  const scored: Array<{ entry: FileIndexEntry; score: number }> = [];

  for (const entry of entries) {
    const score = scoreEntry(entry, trimmed);
    if (score !== null) scored.push({ entry, score });
  }

  scored.sort((a, b) => (
    a.score - b.score
    || Number(b.entry.isDir) - Number(a.entry.isDir)
    || a.entry.path.length - b.entry.path.length
    || a.entry.path.localeCompare(b.entry.path)
  ));

  return scored.slice(0, Math.max(0, limit)).map((item) => item.entry);
}

/** Build the text inserted after the `@` token. */
export function formatAtCompletion(filePath: string): string {
  return /[\s"]/.test(filePath) ? `@"${filePath}" ` : `@${filePath} `;
}
