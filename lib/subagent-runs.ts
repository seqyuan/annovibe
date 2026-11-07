/**
 * Assemble the per-session subagent run list from what is on disk.
 *
 * Pure: no `next`, no route, no SDK. Input is three already-measured facts
 * (layout, artifact metas, run directory names) and the output is a sorted,
 * fully-typed response body. `GET /api/sessions/[id]/subagents` only supplies
 * the facts and memoizes the answer.
 *
 * Three rules this module encodes, each one a bug waiting to happen:
 *
 * 1. **A run exists if either side saw it.** `readArtifactMetas()` only sees the
 *    metas the extension wrote; a run that crashed early leaves a child session
 *    directory and no meta at all, so `runDirNames` is a second source of truth.
 *    Such a run must still appear (with `children: []`), not be dropped.
 * 2. **Missing is `undefined`, never `0`.** Sums skip children that have no
 *    value, and a field with no values at all stays `undefined`. Writing `0`
 *    would render "0 tokens / 0s" for a run that simply never reported — the
 *    project's hard rule against fabricated numbers.
 * 3. **Nothing throws.** A vanished run root, an unreadable child session or a
 *    malformed meta degrades to `hasSession: false` / an empty list; a list route
 *    that 500s because one run directory disappeared is worse than a short list.
 */

import { MAX_CHILDREN, MAX_RUNS, RUN_ID_PATTERN, locateChildSession } from "./subagent-artifacts.ts";
import type {
  SubagentDiskStatus,
  SubagentLayout,
  SubagentMeta,
  SubagentUsage,
} from "./subagent-artifacts.ts";

/** Where a run's children were observed. Empty for a run known only by its directory. */
export type SubagentRunSource = "child-session" | "artifact-meta";

export interface SubagentChildSummary {
  childIndex: number;
  agent: string;
  status: SubagentDiskStatus;
  detached?: boolean;
  exitCode?: number;
  model?: string;
  durationMs?: number;
  toolCount?: number;
  usage?: SubagentUsage;
  /** 子会话文件存在（`locateChildSession()` 命中） */
  hasSession: boolean;
  sessionBytes?: number;
  outputBytes?: number;
}

export interface SubagentDiskRun {
  runId: string;
  children: SubagentChildSummary[];
  usage?: SubagentUsage;
  durationMs?: number;
  toolCount?: number;
  /** 最早的 child 开始时刻：`timestamp - durationMs`，缺 durationMs 退化为 `timestamp`。 */
  startedAt?: number;
  /** 最晚的 child 结束时刻（meta.timestamp）。 */
  finishedAt?: number;
  sources: SubagentRunSource[];
  hasRunDir: boolean;
}

export interface BuildSubagentRunsInput {
  layout: SubagentLayout;
  parentSessionFile: string;
  metas: readonly SubagentMeta[];
  runDirNames: readonly string[];
}

/**
 * Group metas by run, locate each child session, sum what is reported, and sort
 * newest-first. Never throws; see rule 3 above.
 */
export function buildSubagentRuns(input: BuildSubagentRunsInput): SubagentDiskRun[] {
  try {
    return assembleRuns(input);
  } catch {
    return [];
  }
}

/**
 * Count what the caps dropped, for the response's `omitted` block.
 *
 * Kept next to the assembly so the two can never disagree about "how many runs
 * exist": the total is the same union of meta run ids and run directory names
 * that `buildSubagentRuns` enumerates, plus the run directories
 * `listRunDirNames()` itself truncated.
 */
export function countOmittedSubagentRuns(input: {
  metas: readonly SubagentMeta[];
  runDirNames: readonly string[];
  runs: readonly SubagentDiskRun[];
  /** `listRunDirNames().truncated` — run dirs never enumerated at all. */
  truncatedRunDirs?: number;
  /** Meta files dropped by the accept cap (`readArtifactMetas().truncatedFiles`). */
  truncatedMetaFiles?: number;
  /** Files the walk never inspected (`readArtifactMetas().scanCapped`). */
  scanCapped?: number;
}): { runs: number; children: number; scanCapped?: number } {
  const totalRunIds = countDistinctRunIds(input.metas, input.runDirNames);
  const shownChildren = input.runs.reduce((total, run) => total + run.children.length, 0);
  const knownChildren = validMetas(input.metas).length;
  const shownRuns = input.runs.length;

  return {
    runs: Math.max(0, totalRunIds - shownRuns) + Math.max(0, input.truncatedRunDirs ?? 0),
    children: Math.max(0, knownChildren - shownChildren) + Math.max(0, input.truncatedMetaFiles ?? 0),
    // Separate from `children` on purpose: those files were never attributed to a
    // session, so counting them as our omitted metas would invent a number.
    ...(input.scanCapped ? { scanCapped: input.scanCapped } : {}),
  };
}

function assembleRuns(input: BuildSubagentRunsInput): SubagentDiskRun[] {
  const layout = input.layout;
  const parentSessionFile = input.parentSessionFile || layout?.sessionFile;

  const metasByRun = new Map<string, SubagentMeta[]>();
  for (const meta of validMetas(input.metas)) {
    const bucket = metasByRun.get(meta.runId);
    if (bucket) bucket.push(meta);
    else metasByRun.set(meta.runId, [meta]);
  }

  const runDirNameSet = new Set<string>();
  for (const name of input.runDirNames ?? []) {
    if (isRunId(name)) runDirNameSet.add(name);
  }

  const runIds = new Set<string>([...runDirNameSet, ...metasByRun.keys()]);
  const runs: SubagentDiskRun[] = [];
  for (const runId of runIds) {
    runs.push(buildRun(layout, parentSessionFile, runId, metasByRun.get(runId) ?? [], runDirNameSet.has(runId)));
  }

  // Newest first; a run whose start is unknown sorts last (never first by accident).
  runs.sort((left, right) => {
    const delta = startedAtKey(right) - startedAtKey(left);
    if (delta !== 0) return delta;
    return left.runId.localeCompare(right.runId);
  });

  return runs.slice(0, MAX_RUNS);
}

function buildRun(
  layout: SubagentLayout,
  parentSessionFile: string,
  runId: string,
  metas: readonly SubagentMeta[],
  hasRunDir: boolean,
): SubagentDiskRun {
  const sorted = [...metas].sort(compareChildIndex);
  // `readArtifactMetas()` already rejects `childIndex >= MAX_CHILDREN`, but two
  // metas can share an index, so the bound is applied here as well.
  const kept = sorted.slice(0, MAX_CHILDREN);

  const children: SubagentChildSummary[] = [];
  let hasChildSession = false;
  for (const meta of kept) {
    const child = summarizeChild(layout, parentSessionFile, runId, meta);
    if (child.hasSession) hasChildSession = true;
    children.push(child);
  }

  const sources: SubagentRunSource[] = [];
  if (metas.length > 0) sources.push("artifact-meta");
  if (hasChildSession) sources.push("child-session");

  const run: SubagentDiskRun = { runId, children, sources, hasRunDir };

  const usage = sumUsage(children.map((child) => child.usage));
  if (usage) run.usage = usage;

  const durationMs = sumDefined(kept.map((meta) => meta.durationMs));
  if (durationMs !== undefined) run.durationMs = durationMs;

  const toolCount = sumDefined(kept.map((meta) => meta.toolCount));
  if (toolCount !== undefined) run.toolCount = toolCount;

  const starts = kept.map(childStartedAt).filter(isNumber);
  if (starts.length > 0) run.startedAt = Math.min(...starts);

  const finishes = kept.map((meta) => meta.timestamp).filter(isNumber);
  if (finishes.length > 0) run.finishedAt = Math.max(...finishes);

  return run;
}

function summarizeChild(
  layout: SubagentLayout,
  parentSessionFile: string,
  runId: string,
  meta: SubagentMeta,
): SubagentChildSummary {
  const child: SubagentChildSummary = {
    childIndex: meta.childIndex,
    agent: meta.agent,
    status: meta.status,
    hasSession: false,
  };

  if (meta.detached) child.detached = true;
  if (meta.exitCode !== undefined) child.exitCode = meta.exitCode;
  if (meta.model !== undefined) child.model = meta.model;
  if (meta.durationMs !== undefined) child.durationMs = meta.durationMs;
  if (meta.toolCount !== undefined) child.toolCount = meta.toolCount;
  if (meta.usage !== undefined) child.usage = meta.usage;
  if (meta.outputBytes !== undefined) child.outputBytes = meta.outputBytes;

  try {
    const located = locateChildSession(layout, runId, meta.childIndex, parentSessionFile);
    if (located) {
      child.hasSession = true;
      child.sessionBytes = located.bytes;
    }
  } catch {
    // A single unreadable / vanished child never costs the run.
  }

  return child;
}

function validMetas(metas: readonly SubagentMeta[] | undefined): SubagentMeta[] {
  const valid: SubagentMeta[] = [];
  for (const meta of metas ?? []) {
    if (!meta || !isRunId(meta.runId)) continue;
    if (!Number.isInteger(meta.childIndex) || meta.childIndex < 0) continue;
    valid.push(meta);
  }
  return valid;
}

function countDistinctRunIds(
  metas: readonly SubagentMeta[] | undefined,
  runDirNames: readonly string[] | undefined,
): number {
  const ids = new Set<string>();
  for (const meta of validMetas(metas)) ids.add(meta.runId);
  for (const name of runDirNames ?? []) {
    if (isRunId(name)) ids.add(name);
  }
  return ids.size;
}

function isRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID_PATTERN.test(value);
}

function compareChildIndex(left: SubagentMeta, right: SubagentMeta): number {
  if (left.childIndex !== right.childIndex) return left.childIndex - right.childIndex;
  return left.agent.localeCompare(right.agent);
}

/** `timestamp - durationMs`, degrading to `timestamp` when either is missing. */
function childStartedAt(meta: SubagentMeta): number | undefined {
  if (meta.timestamp === undefined) return undefined;
  if (meta.durationMs === undefined) return meta.timestamp;
  return meta.timestamp - meta.durationMs;
}

function startedAtKey(run: SubagentDiskRun): number {
  return run.startedAt === undefined ? Number.NEGATIVE_INFINITY : run.startedAt;
}

/** Sum of the values that are actually present; `undefined` when none is. */
function sumDefined(values: readonly (number | undefined)[]): number | undefined {
  let total: number | undefined;
  for (const value of values) {
    if (!isNumber(value)) continue;
    total = (total ?? 0) + value;
  }
  return total;
}

function sumUsage(usages: readonly (SubagentUsage | undefined)[]): SubagentUsage | undefined {
  const present = usages.filter((usage): usage is SubagentUsage => usage !== undefined);
  if (present.length === 0) return undefined; // no child reported usage: say nothing, not zero
  return {
    input: sumDefined(present.map((usage) => usage.input)) ?? 0,
    output: sumDefined(present.map((usage) => usage.output)) ?? 0,
    cacheRead: sumDefined(present.map((usage) => usage.cacheRead)) ?? 0,
    cacheWrite: sumDefined(present.map((usage) => usage.cacheWrite)) ?? 0,
    cost: sumDefined(present.map((usage) => usage.cost)) ?? 0,
    turns: sumDefined(present.map((usage) => usage.turns)) ?? 0,
  };
}

function isNumber(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
