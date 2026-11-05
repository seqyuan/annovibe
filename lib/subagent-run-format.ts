/**
 * The one-line usage summary for a subagent run — the **only** place these
 * numbers are turned into text.
 *
 * Two rules earn this module its existence:
 *
 * 1. **Absent parts vanish.** A run that reported only a duration must not
 *    render ` · · 6m12s`, and no line may end in a dangling `·`.
 * 2. **`detached` outranks `exitCode`.** pi-subagents writes a "detached
 *    receipt" (`exitCode: -2`) when a background run outlives the tool call.
 *    That is not an exit status, so the line says `detached` and prints no
 *    `exit`, instead of reporting `exit -2` as if the run had failed.
 *
 * Token counts go through `formatTokenCount()` (`lib/format-tokens.ts`) — the
 * repository's single source for that format — so the panel, the status bar and
 * the context menu can never disagree.
 *
 * Cost is deliberately not printed: it is `0` for nearly every run on this
 * host, which would be pure noise in a line that has to stay short.
 *
 * Dependency-free (type-only imports) so `npm test` can load it directly.
 */

import { formatTokenCount } from "./format-tokens.ts";
import type { SubagentUsage } from "./subagent-artifacts.ts";

export interface RunUsageLineInput {
  agent?: string;
  /** `workflow` / `subagent`; a step's raw kind is noise and never lands here. */
  mode?: string;
  /** `details.results.length` for a chain/parallel run; `1` is not worth printing. */
  resultCount?: number;
  model?: string;
  toolCount?: number;
  /** `details.results[i].usage` — printed as `input→output tok`. */
  usage?: SubagentUsage;
  /** Legacy single count (`progressSummary.tokens`); used only when `usage` is absent. */
  tokens?: number;
  durationMs?: number;
  exitCode?: number;
  /** Detached receipt (`exitCode: -2`): still running, so no exit is printed. */
  detached?: boolean;
}

/** Trimmed non-empty text, or `undefined` (empty fields are omitted, never blanked). */
function cleanText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * `59s` under a minute (rounded, matching the panel's long-standing output),
 * `6m12s` above it. Rounding happens once, on seconds, so `59_600 ms` becomes
 * `1m0s` rather than a `60s` that reads like a minute but is not formatted like one.
 */
export function formatRunDuration(durationMs: number | undefined): string | undefined {
  const ms = finiteNumber(durationMs);
  if (ms === undefined || ms < 0) return undefined;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  return `${Math.floor(totalSeconds / 60)}m${totalSeconds % 60}s`;
}

function formatTokensPart(usage: SubagentUsage | undefined, tokens: number | undefined): string | undefined {
  const input = finiteNumber(usage?.input);
  const output = finiteNumber(usage?.output);
  if (input !== undefined && output !== undefined) {
    // A detached receipt reports an all-zero usage object; printing `0→0 tok`
    // would claim a measurement that never happened.
    if (input === 0 && output === 0) return undefined;
    return `${formatTokenCount(input)}→${formatTokenCount(output)} tok`;
  }
  const legacy = finiteNumber(tokens);
  if (legacy !== undefined && legacy > 0) return `${formatTokenCount(legacy)} tok`;
  return undefined;
}

/**
 * `"reviewer · deepseek/deepseek-flash:high · 91 tools · 115k→56k tok · 6m12s · exit 0"`
 *
 * Empty parts are dropped before joining, so the separators only ever appear
 * between real values; an input with nothing in it returns `""`.
 */
export function formatRunUsageLine(input: RunUsageLineInput): string {
  const agent = cleanText(input.agent);
  const mode = cleanText(input.mode);
  const model = cleanText(input.model);
  const resultCount = finiteNumber(input.resultCount);
  const toolCount = finiteNumber(input.toolCount);
  const exitCode = finiteNumber(input.exitCode);

  const parts: Array<string | undefined> = [
    agent,
    mode,
    resultCount !== undefined && resultCount > 1 ? `${resultCount} results` : undefined,
    model,
    toolCount !== undefined && toolCount >= 0 ? `${toolCount} tools` : undefined,
    formatTokensPart(input.usage, input.tokens),
    formatRunDuration(input.durationMs),
    // `detached` wins: its `exitCode` is -2, a receipt marker rather than a
    // process status, and printing `exit -2` reads as a crash.
    input.detached === true
      ? "detached"
      : exitCode !== undefined
        ? `exit ${exitCode}`
        : undefined,
  ];

  return parts.filter((part): part is string => typeof part === "string" && part !== "").join(" · ");
}

/**
 * Truncate free text for a one-line preview. Shared by the panel's task line and
 * the transcript extractor's summary, so the two never diverge.
 */
export function truncateText(text: string | undefined, max = 220): string | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max)}...` : trimmed;
}
