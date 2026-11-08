/**
 * Query-parameter validation for the subagent drill-down route
 * (`app/api/sessions/[id]/subagents/[runId]`).
 *
 * These two functions used to live inside the route file, where `npm test`
 * (which only scans the `lib` unit-test glob) could not reach them —
 * docs/tech-debt.md §21 item 3. The behaviour is **unchanged and deliberate**:
 *
 * - `?limit=` (empty string) is **invalid**, not "use the default". A client bug
 *   must not silently get 40 items; only an *absent* parameter falls back.
 * - `-1`, `1e3`, `1.5`, `+5` are all rejected: the grammar is `^-?\d+$` on the
 *   trimmed value and the parsed number must be a safe integer inside `[min, max]`.
 *   `0007` is accepted (it is the integer 7) — `Number("007")` is 7, and refusing
 *   leading zeros would reject a legitimate client without protecting anything.
 * - `?view=` is a closed set; `timeline` / `output` / `full` only, absent → `full`.
 *
 * Kept dependency-free so `npm test` loads it directly.
 */

/** The drill-down's closed `view` enum, in the order the route documents it. */
export const SUBAGENT_DETAIL_VIEWS = ["timeline", "output", "full"] as const;
export type SubagentDetailView = (typeof SUBAGENT_DETAIL_VIEWS)[number];

/** Absent `view` means "give me everything". */
export const SUBAGENT_DEFAULT_DETAIL_VIEW: SubagentDetailView = "full";

/**
 * `null` when `raw` is present but not an integer in `[min, max]`; `fallback`
 * when the parameter is absent.
 */
export function parseSubagentIntParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === null) return fallback;
  if (!/^-?\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value)) return null;
  return value < min || value > max ? null : value;
}

/** `null` when `raw` is present but outside the closed set; `full` when absent. */
export function parseSubagentViewParam(raw: string | null): SubagentDetailView | null {
  if (raw === null) return SUBAGENT_DEFAULT_DETAIL_VIEW;
  const value = raw.trim();
  return (SUBAGENT_DETAIL_VIEWS as readonly string[]).includes(value)
    ? (value as SubagentDetailView)
    : null;
}
