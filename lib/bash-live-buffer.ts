/**
 * Capped live-output buffer for shell mode (`!cmd` / `!!cmd`).
 *
 * The SDK truncates the *persisted* `bashExecution` message (50 KB), but the live
 * path had no cap at all: `!cat huge.log` accumulated the whole output into React
 * state and re-rendered every 60 ms. A background tab doing that is an OOM, and
 * nobody reads the first 200 KB of a live tail anyway.
 *
 * Keeps the TAIL (that is what a terminal viewer shows) plus a marker so the
 * truncation is visible rather than silent.
 *
 * Dependency-free so `npm test` can load it directly.
 */

export const MAX_LIVE_BASH_CHARS = 200_000;

const MARKER = "… (earlier output truncated)\n";

export interface AppendCappedResult {
  text: string;
  truncated: boolean;
}

/**
 * Append `chunk` to `previous`, keeping at most `max` characters of the tail.
 * A single chunk larger than `max` is cut in place, so one `yes` burst cannot
 * blow the budget before the next flush.
 */
export function appendCapped(
  previous: string,
  chunk: string,
  max: number = MAX_LIVE_BASH_CHARS,
): AppendCappedResult {
  if (!chunk) return { text: previous, truncated: false };
  const combined = previous + chunk;
  if (combined.length <= max) return { text: combined, truncated: false };
  const budget = Math.max(0, max - MARKER.length);
  const tail = budget > 0 ? combined.slice(combined.length - budget) : "";
  return { text: `${MARKER}${tail}`, truncated: true };
}
