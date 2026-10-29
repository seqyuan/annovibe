/**
 * Cheap text windowing for very long tool output.
 *
 * `String.prototype.split("\n")` allocates one string per line, which is the
 * expensive part of rendering a multi-megabyte log. These helpers count and
 * slice without splitting. Runtime-neutral (no imports) for `npm test`.
 */

/** Number of lines in `text`; an empty string still counts as one line. */
export function countLines(text: string): number {
  if (text.length === 0) return 1;
  let lines = 1;
  let index = text.indexOf("\n");
  while (index !== -1) {
    lines++;
    index = text.indexOf("\n", index + 1);
  }
  return lines;
}

/** First `maxLines` lines (keeping their newlines), hard-capped at `maxChars`. */
export function sliceHead(text: string, maxLines: number, maxChars: number): string {
  let end = 0;
  let lines = 0;
  while (end < text.length && lines < maxLines) {
    const index = text.indexOf("\n", end);
    if (index === -1) {
      end = text.length;
      break;
    }
    end = index + 1;
    lines++;
  }
  return text.slice(0, Math.min(end, maxChars));
}

/** Last `maxChars` characters (streaming tail). */
export function sliceTail(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(text.length - maxChars);
}

/**
 * Slices used to search a long string without scanning the middle.
 * `tail: true` also returns the end of the string. When the head and the
 * tail meet or overlap, the whole string is returned once.
 */
export function scanWindows(
  text: string,
  limit: number,
  options?: { tail?: boolean; overlap?: number },
): string[] {
  if (limit <= 0 || text.length <= limit) return [text];
  const head = text.slice(0, limit);
  if (!options?.tail) return [head];
  const overlap = Math.max(0, options.overlap ?? 0);
  const tailStart = Math.max(0, text.length - limit - overlap);
  if (tailStart <= limit) return [text];
  return [head, text.slice(tailStart)];
}
