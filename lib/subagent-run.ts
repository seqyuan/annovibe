/**
 * Subagent run shape + snapshot overlay.
 *
 * Two sources describe the same thing:
 *
 * - the transcript (`extractSubagentRuns()` in `components/SubagentPanel.tsx`),
 *   which only learns about a run once its `subagent` tool call is written;
 * - the live `subagent-async` snapshot (`lib/subagent-widget.ts`), which knows
 *   about a workflow's lanes while they run but is bounded and forgets finished
 *   runs.
 *
 * `mergeSnapshotRuns()` overlays them so the panel can show running lanes
 * immediately, while the snapshot's state wins whenever both know a run (the
 * file copy lags reality — it is written at `message_end`).
 *
 * Dependency-free (type-only + one pure import) so `npm test` can load it.
 */

import { collectLeafNodes, type SubagentNodeState, type SubagentSnapshot } from "./subagent-widget.ts";

export interface SubagentRun {
  id: string;
  agent: string;
  status: "running" | "queued" | "paused" | "completed" | "failed";
  task?: string;
  summary?: string;
  timestamp?: number;
  mode?: string;
  runId?: string;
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
      ...(parentId ? { runId: parentId } : {}),
      ...(node.startedAt !== undefined ? { timestamp: node.startedAt } : {}),
    });
  }

  return Array.from(merged.values()).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
}
