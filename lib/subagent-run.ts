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
function isDetachedResult(result: SubagentResult | undefined): boolean {
  if (!result) return false;
  if (result.detached === true) return true;
  return firstNumber(result.exitCode) === -2;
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
  const detached = isDetachedResult(first);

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
        // buried the real runs under a stack of phantom ones (measured: 8 of 18
        // rows in a real session were these queries). A call that names work
        // (agent / chain / tasks / workflow) is a run regardless of `action`.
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
