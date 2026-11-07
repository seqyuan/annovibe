/**
 * Subagent run shape, transcript extraction and snapshot overlay.
 *
 * Three sources describe the same thing:
 *
 * - the transcript (`extractSubagentRuns()` below), which only learns about a
 *   run once its `subagent` tool call is written;
 * - the live `subagent-async` snapshot (`lib/subagent-widget.ts`), which knows
 *   about a workflow's lanes while they run but is bounded and forgets finished
 *   runs;
 * - the run's toolResult `details`, which is where the numbers live (`runId`,
 *   `usage`, `exitCode`, `detached`).
 *
 * `mergeSnapshotRuns()` overlays them so the panel can show running lanes
 * immediately, while the snapshot's state wins whenever both know a run (the
 * file copy lags reality — it is written at `message_end`).
 *
 * `extractSubagentRuns()` / `mergeSubagentDetails()` / `runStatusFromResult()`
 * used to live in `components/SubagentPanel.tsx`. They were moved here because
 * `npm test` only scans `lib/` for `*.test.mjs` (`package.json` → `scripts.test`):
 * parsing logic that stays inside a `.tsx` file can never be covered, and this
 * parsing is exactly where three silent defects hid (`runId` overwritten by a
 * container id, `exitCode: -2` read as a failure, usage dropped on the floor).
 *
 * Dependency-free (type-only + pure imports) so `npm test` can load it.
 */

import { isContentBlock } from "./content-blocks.ts";
import { truncateText } from "./subagent-run-format.ts";
import { collectLeafNodes, type SubagentNodeState, type SubagentSnapshot } from "./subagent-widget.ts";
import type { SubagentUsage } from "./subagent-artifacts.ts";
import type { SubagentChildSummary, SubagentDiskRun } from "./subagent-runs.ts";
import type { AgentMessage, CustomMessage, ToolResultMessage } from "./types";

export interface SubagentRun {
  id: string;
  agent: string;
  status: "running" | "queued" | "paused" | "completed" | "failed";
  task?: string;
  summary?: string;
  timestamp?: number;
  mode?: string;
  /**
   * The run uuid pi-subagents wrote on disk — the key to drill into it.
   *
   * It is **not** a snapshot node id. `mergeSnapshotRuns()` used to write the
   * parent (container) node id here, which replaced the very key `/subagents/
   * [runId]` needs, so a row that had both showed a workflow id and could never
   * be looked up. The container id now goes to `parentNodeId`.
   */
  runId?: string;
  /** Snapshot container id (workflow / host-step) this lane sits under. */
  parentNodeId?: string;
  /** Snapshot node id for this row (`== runId` only by coincidence). */
  nodeId?: string;
  /** `details.results[i].index`; identifies the child inside one run. */
  childIndex?: number;
  /** `details.results[i].usage` — this child only. */
  usage?: SubagentUsage;
  /** `details.totalChildUsage` — every child of the run summed. */
  runUsage?: SubagentUsage;
  exitCode?: number;
  /** Detached receipt (`exitCode: -2`): the run is still going, not failed. */
  detached?: boolean;
  model?: string;
  durationMs?: number;
  toolCount?: number;
  tokens?: number;
  outputPath?: string;
  sessionFile?: string;
  artifacts?: string[];
  resultCount?: number;
  /**
   * The row matched a run the server saw on disk (`/api/sessions/[id]/subagents`).
   * It is the *only* gate for "this row can be drilled into": a lane that exists
   * solely in the live snapshot has no run directory yet, and a run whose
   * artifacts were cleaned up has no child session to read.
   */
  onDisk?: boolean;
  /** Child session size in bytes, from the disk summary of the matched child. */
  sessionBytes?: number;
}

const SNAPSHOT_STATUS: Record<SubagentNodeState, SubagentRun["status"] | null> = {
  running: "running",
  queued: "queued",
  paused: "paused",
  complete: "completed",
  partial: "completed",
  failed: "failed",
  stopped: "failed",
  rejected: "failed",
  // The extension reported a state this build does not know: keep whatever the
  // message history said rather than inventing a status.
  unknown: null,
};

export function mergeSnapshotRuns(
  runs: readonly SubagentRun[],
  snapshot: SubagentSnapshot | null,
): SubagentRun[] {
  if (!snapshot) return [...runs];
  const merged = new Map<string, SubagentRun>();
  for (const run of runs) merged.set(run.id, run);

  // Leaves only: a workflow container is not an agent, and counting it would
  // inflate the "N running" summary the chip prints from the same snapshot.
  for (const { node, parentId } of collectLeafNodes(snapshot)) {
    const existing = merged.get(node.id);
    const mapped = SNAPSHOT_STATUS[node.state];
    const label = node.label.trim();
    merged.set(node.id, {
      ...(existing ?? {
        id: node.id,
        agent: node.agent ?? (label || (node.kind === "unknown" ? "subagent" : node.kind)),
      }),
      status: mapped ?? existing?.status ?? "queued",
      // The lane label is the only thing that tells concurrent runs of the same
      // agent apart ("reviewer" x3 is useless). It belongs under the row, so it
      // fills `task` when the transcript has no task text for this run.
      ...(label && !existing?.task ? { task: label } : {}),
      ...(node.model ? { model: node.model } : {}),
      // `mode` is rendered in the row meta; the raw kind ("step") is noise there.
      ...(node.kind === "workflow" || node.kind === "subagent" ? { mode: node.kind } : {}),
      // `runId` stays whatever the transcript read off disk. Writing the
      // container id there (the old behaviour) destroyed the drill-down key.
      ...(parentId ? { parentNodeId: parentId } : {}),
      nodeId: node.id,
      ...(node.startedAt !== undefined ? { timestamp: node.startedAt } : {}),
    });
  }

  return Array.from(merged.values()).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
}

/* ------------------------------------------------------------------------- *
 * Disk overlay (`GET /api/sessions/[id]/subagents`)
 * ------------------------------------------------------------------------- */

/**
 * Overlay the disk summary onto the transcript rows.
 *
 * The transcript is the only source that knows a run *at all* (it is written when
 * the `subagent` tool call lands), and its `task` / `summary` text is better than
 * anything on disk — `meta.json` stores `[prompt redacted]` on purpose. What the
 * transcript cannot know is a child's byte size, or a field the run reported at a
 * moment this browser never observed. So this merge is **additive**:
 *
 * - **Status is never touched — with one exception, a detached row.**
 *   `running` / `failed` come from the snapshot and the toolResult; a disk meta is
 *   written at an instant and would flicker a finished run back to `failed` (or
 *   worse, resurrect a stopped one). The exception is `overlayDiskRun()`'s: a
 *   detached receipt is the **absence** of an observation, so the artifact meta is
 *   the only witness to how it ended (see that function's comment).
 * - **Only empty slots are filled.** An existing value always wins, so a second
 *   reload can never rewrite text the user is reading with an older disk copy.
 * - **A row without a `runId` is returned untouched** (same object reference):
 *   snapshot-only lanes have nothing to match against, and the identity lets the
 *   panel keep its render memo.
 */
export function mergeSubagentRuns(
  runs: readonly SubagentRun[],
  diskRuns: readonly SubagentDiskRun[] | null | undefined,
): SubagentRun[] {
  if (!diskRuns || diskRuns.length === 0) return [...runs];

  const byRunId = new Map<string, SubagentDiskRun>();
  for (const disk of diskRuns) {
    const runId = typeof disk?.runId === "string" ? disk.runId.trim() : "";
    if (runId) byRunId.set(runId, disk);
  }
  if (byRunId.size === 0) return [...runs];

  return runs.map((run) => {
    const disk = run.runId ? byRunId.get(run.runId) : undefined;
    return disk ? overlayDiskRun(run, disk) : run;
  });
}

/**
 * Which child of the disk run describes this row.
 *
 * The index is the join key: `SubagentRun.childIndex` comes from
 * `details.results[i].index` and `SubagentChildSummary.childIndex` from the meta
 * the extension wrote, so an equal index means the same child. Without an index
 * on the row only a single-child run is unambiguous — guessing among siblings
 * would attach one child's usage to another child's row.
 */
function pickDiskChild(run: SubagentRun, disk: SubagentDiskRun): SubagentChildSummary | undefined {
  const children = disk.children ?? [];
  if (run.childIndex !== undefined) {
    const exact = children.find((child) => child.childIndex === run.childIndex);
    if (exact) return exact;
  }
  return children.length === 1 ? children[0] : undefined;
}

function overlayDiskRun(run: SubagentRun, disk: SubagentDiskRun): SubagentRun {
  const child = pickDiskChild(run, disk);
  const next: SubagentRun = { ...run, onDisk: true };
  if (!child) return next;

  if (next.childIndex === undefined) next.childIndex = child.childIndex;
  if (next.usage === undefined && child.usage) next.usage = child.usage;
  if (next.exitCode === undefined && child.exitCode !== undefined) next.exitCode = child.exitCode;
  // `exitCode: -2` is pi-subagents' detached receipt, not an exit status (the same
  // rule `isDetachedResult()` applies to the transcript). Reading it as a failure
  // is exactly the defect S7 fixed on the row, so the disk side honours it too.
  if (next.detached !== true && (child.detached === true || child.exitCode === -2)) {
    next.detached = true;
  }
  if (!next.model && child.model) next.model = child.model;
  if (next.durationMs === undefined && child.durationMs !== undefined) {
    next.durationMs = child.durationMs;
  }
  if (next.toolCount === undefined && child.toolCount !== undefined) {
    next.toolCount = child.toolCount;
  }
  if (next.sessionBytes === undefined && child.sessionBytes !== undefined) {
    next.sessionBytes = child.sessionBytes;
  }
  // The one exception to "disk never changes status". A detached row's `running`
  // is not an observation — it is the *absence* of one, because pi-subagents
  // rewrites the tool result as `exitCode: -2` when the child outlives the call
  // and the transcript never learns the outcome. The artifact meta is then the
  // only witness, and it does say: measured on a real session, a row still shown
  // as `running` five days after its meta recorded `exitCode: 0`. Without this,
  // the panel sits in `Active (1)` for ever and `useSubagentRuns` polls every
  // three seconds until the panel is closed.
  //
  // Only a terminal disk status is adopted, and only for a detached row: for
  // every other row the transcript stays authoritative (its `status` reflects
  // the tool result, which the disk cannot see).
  // Guard on the transcript's own evidence (`run.detached` / `run.exitCode === -2`),
  // not on `next.detached`: the block above may have just set that flag from the
  // disk side, and adopting a status on the strength of our own assignment would
  // widen the exception past what it is for.
  const transcriptSaysDetached = run.detached === true || run.exitCode === -2;
  if (transcriptSaysDetached && (child.status === "completed" || child.status === "failed")) {
    next.status = child.status;
  }
  return next;
}

/* ------------------------------------------------------------------------- *
 * Transcript extraction (moved out of `components/SubagentPanel.tsx`)
 * ------------------------------------------------------------------------- */

export interface SubagentResult {
  agent?: unknown;
  task?: unknown;
  index?: unknown;
  exitCode?: unknown;
  detached?: unknown;
  model?: unknown;
  savedOutputPath?: unknown;
  sessionFile?: unknown;
  finalOutput?: unknown;
  output?: unknown;
  artifactPaths?: Record<string, unknown>;
  usage?: unknown;
  /** Present on the *details* envelope, not on a child row — see `isDetachedResult`. */
  results?: unknown;
  progressSummary?: {
    toolCount?: unknown;
    tokens?: unknown;
    durationMs?: unknown;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textFromToolResult(msg: ToolResultMessage): string {
  const content = Array.isArray(msg.content) ? msg.content : [];
  return content
    .filter((block): block is { type: "text"; text: string } => (
      isContentBlock(block) && block.type === "text" && typeof block.text === "string"
    ))
    .map((block) => block.text)
    .join("\n");
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

function firstNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function artifactsFromResult(result: SubagentResult): string[] {
  const paths = result.artifactPaths;
  if (!paths) return [];
  return Object.values(paths).filter((value): value is string => typeof value === "string" && value.trim().length > 0);
}

/**
 * `usage` / `totalChildUsage` are always written with all six numbers, but the
 * shape crosses a tool boundary: anything unreadable becomes 0 rather than
 * poisoning the formatted line with `undefined`.
 */
function readUsage(value: unknown): SubagentUsage | undefined {
  if (!isRecord(value)) return undefined;
  const input = firstNumber(value.input);
  const output = firstNumber(value.output);
  if (input === undefined && output === undefined) return undefined;
  return {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: firstNumber(value.cacheRead) ?? 0,
    cacheWrite: firstNumber(value.cacheWrite) ?? 0,
    cost: firstNumber(value.cost) ?? 0,
    turns: firstNumber(value.turns) ?? 0,
  };
}

/**
 * A detached receipt means the background run outlived the tool call: pi-subagents
 * rewrites the result as `exitCode: -2` + `detached: true` and never fills
 * `outputState`. It is not a failure — the run is still burning tokens.
 */
/**
 * Any child of the call carrying the detached receipt is enough: a parallel batch
 * can detach one lane while the others finish, and `details.results[0]` is then a
 * completed sibling. Reading only the first row left such a run with neither the
 * detached handling nor a terminal status.
 */
function isDetachedResult(result: SubagentResult | undefined): boolean {
  if (!result) return false;
  if (result.detached === true) return true;
  if (firstNumber(result.exitCode) === -2) return true;
  const rows = Array.isArray(result.results) ? result.results : [];
  return rows.some((row) => {
    if (!isRecord(row)) return false;
    return row.detached === true || firstNumber(row.exitCode) === -2;
  });
}

export function mergeSubagentDetails(run: SubagentRun, details: unknown, fallbackText: string): SubagentRun {
  if (!isRecord(details)) {
    return { ...run, summary: truncateText(fallbackText) };
  }

  // `details.results` is genuinely absent on some `subagent` toolResults (seen
  // on this host), so every read below has to survive `first === undefined`.
  const results = Array.isArray(details.results) ? details.results.filter(isRecord) as SubagentResult[] : [];
  const first = results[0];
  const progressSummary = first?.progressSummary;
  const artifacts = first ? artifactsFromResult(first) : [];
  const finalText = firstString(first?.finalOutput, first?.output, fallbackText);

  const childIndex = firstNumber(first?.index);
  const exitCode = firstNumber(first?.exitCode);
  const usage = readUsage(first?.usage);
  const runUsage = readUsage(details.totalChildUsage);
  // The detached receipt is **per child**, not per call. On a real session the
  // envelope carried neither `detached` nor `exitCode` (keys: mode / runId /
  // timeoutMs / results / artifacts / totalChildUsage / totalCost / context / …)
  // while `results[0]` carried `{exitCode: -2, detached: true}`. Reading only
  // `results[0]` (the 0.8.188 shape of this line) therefore missed a detached
  // lane 1..n in a parallel/chain batch: the row kept `exitCode: 0` from the
  // sibling that finished first, said `exit 0` about a run that is still
  // burning tokens, never adopted the disk terminal status (`overlayDiskRun()`
  // needs the transcript's own detached evidence) and kept
  // `runningSubagentCount` >= 1 so the 3 s disk polling never stopped — R4-F1
  // coming back in the multi-child case (audit R7-P1). The envelope is checked
  // as well, because a future pi-subagents may summarise it there.
  const detached = isDetachedResult({
    detached: details.detached,
    exitCode: details.exitCode,
    results,
  });

  return {
    ...run,
    mode: firstString(details.mode),
    runId: firstString(details.runId),
    agent: firstString(first?.agent, run.agent) ?? run.agent,
    task: firstString(first?.task, run.task),
    summary: truncateText(finalText),
    model: firstString(first?.model),
    durationMs: firstNumber(progressSummary?.durationMs),
    toolCount: firstNumber(progressSummary?.toolCount),
    tokens: firstNumber(progressSummary?.tokens),
    outputPath: firstString(first?.savedOutputPath, first?.artifactPaths?.outputPath),
    sessionFile: firstString(first?.sessionFile, first?.artifactPaths?.jsonlPath),
    artifacts,
    resultCount: results.length || undefined,
    ...(childIndex !== undefined ? { childIndex } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(detached ? { detached: true } : {}),
    ...(usage ? { usage } : {}),
    ...(runUsage ? { runUsage } : {}),
  };
}

/**
 * `details.results` cannot tell a detached run from a crash on its own: both
 * carry a non-zero `exitCode`. Only `-2` means "handed off, still running".
 */
export function runStatusFromResult(result: ToolResultMessage): SubagentRun["status"] {
  if (result.isError) return "failed";
  const details = result.details;
  if (isRecord(details) && Array.isArray(details.results)) {
    const items = details.results.filter(isRecord) as SubagentResult[];
    // P0 has four statuses; a detached run is still running, so it lands there
    // and the row carries `detached: true` instead of a new status value.
    if (items.some(isDetachedResult)) return "running";
    const failed = items.some((item) => {
      const exitCode = firstNumber(item.exitCode);
      return exitCode !== undefined && exitCode !== 0;
    });
    if (failed) return "failed";
  }
  return "completed";
}

/**
 * Extracts subagent run info from messages:
 * - toolCall "subagent" -> running
 * - toolResult for subagent -> completed/failed with details
 * - custom_message "subagent-notify" -> completed/failed for background
 */
export function extractSubagentRuns(messages: AgentMessage[]): SubagentRun[] {
  const runs = new Map<string, SubagentRun>();

  for (const msg of messages) {
    if (msg.role === "custom") {
      const cm = msg as CustomMessage;
      if (cm.customType === "subagent-notify" && typeof cm.content === "string") {
        const bgMatch = cm.content.match(/^Background task (completed|failed|paused):\s*\*\*(.+?)\*\*(?:\s+\((.+?)\))?/);
        if (bgMatch) {
          const id = `bg-${bgMatch[2]}-${cm.timestamp ?? ""}`;
          runs.set(id, {
            id,
            agent: bgMatch[2],
            status: bgMatch[1] as SubagentRun["status"],
            task: bgMatch[3],
            summary: truncateText(cm.content.split("\n").slice(3).join("\n")),
            timestamp: cm.timestamp,
          });
        }
      }
    }

    if (msg.role === "assistant") {
      const content = (msg as { content?: Array<{ type: string; toolName?: string; toolCallId?: string; input?: Record<string, unknown> }> }).content;
      if (!content) continue;
      for (const block of content) {
        if (!isContentBlock(block) || block.type !== "toolCall" || block.toolName !== "subagent" || !block.input) {
          continue;
        }
        const input = block.input as {
          agent?: string;
          task?: string;
          chain?: unknown[];
          tasks?: unknown[];
          action?: string;
        };
        // `subagent({ action: "status" })` asks *about* runs; it is not one. Such a
        // call has no agent/chain/tasks and, with nothing to report, answers
        // "Tool subagent not found" — which used to become a `failed` row and
        // buried the real runs under a stack of phantom ones (measured in a real
        // session: 31 rows, 18 phantom, 9 of them these queries — the other 9 were
        // genuine failures). A call that names work (agent / chain / tasks /
        // workflow) is a run regardless of `action`.
        const delegatesWork = Boolean(
          input.agent || input.chain || input.tasks
          || (input as { workflow?: unknown }).workflow,
        );
        if (typeof input.action === "string" && input.action.trim() !== "" && !delegatesWork) {
          continue;
        }
        const agent = input.agent ?? (input.chain ? "chain" : input.tasks ? "parallel" : input.action ?? "subagent");
        const task = typeof input.task === "string" ? input.task : undefined;
        const id = block.toolCallId ?? `sub-${agent}-${msg.timestamp ?? Date.now()}`;
        runs.set(id, { id, agent, status: "running", task, timestamp: (msg as { timestamp?: number }).timestamp });
      }
    }

    if (msg.role === "toolResult") {
      const result = msg as ToolResultMessage;
      if ((result.toolName && result.toolName !== "subagent") || !result.toolCallId || !runs.has(result.toolCallId)) continue;
      const run = runs.get(result.toolCallId)!;
      const text = textFromToolResult(result);
      runs.set(result.toolCallId, mergeSubagentDetails({ ...run, status: runStatusFromResult(result) }, result.details, text));
    }
  }

  return Array.from(runs.values()).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
}
