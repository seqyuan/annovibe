/**
 * Machine-readable extension widgets (`PI_*_JSON:`).
 *
 * `setWidget` is a display channel for ordinary extensions, but RPC-mode hosts
 * receive *protocol* payloads through the same call. `pi-subagents` writes a
 * bounded status snapshot as one line:
 *
 *     setWidget("subagent-async", ["PI_SUBAGENT_ASYNC_JSON:{…}"])
 *
 * (`src/shared/types.js` → `WIDGET_KEY`, `src/runs/background/async-status-snapshot.js`).
 * Its documented sibling `subagent-inspect` (`PI_SUBAGENT_INSPECT_JSON:`) is
 * emit-then-retract and hosts "must not render this widget"
 * (`docs/observability.md`, "Host inspection protocol (RPC)").
 *
 * Annovibe used to render `widget.lines.join("\n")` verbatim, so running a
 * subagent dumped an entire JSON payload into the strip above the composer.
 * The rule this module enforces: a widget whose bytes are a protocol payload is
 * parsed into a typed snapshot (or dropped), never shown as text.
 *
 * Dependency-free (a type-only import of `./types` plus the frozen state table of
 * `./subagent-run-states.ts`, which imports nothing) so `npm test` can load it directly.
 */

import type { ExtensionWidgetItem } from "./types";
import { SUBAGENT_UPSTREAM_RUN_STATES, type SubagentUpstreamRunState } from "./subagent-run-states.ts";

export const SUBAGENT_ASYNC_WIDGET_KEY = "subagent-async";
export const SUBAGENT_ASYNC_PREFIX = "PI_SUBAGENT_ASYNC_JSON:";
export const SUBAGENT_SNAPSHOT_KIND = "pi-subagents.async-status-snapshot";
export const SUBAGENT_SNAPSHOT_VERSION = 1;

/**
 * Any `PI_*_JSON:` line is a protocol payload, not copy. Covers
 * `subagent-inspect` and whatever the next extension ships.
 */
const MACHINE_WIDGET_PREFIX = /^PI_[A-Z0-9]+(?:_[A-Z0-9]+)*_JSON:/;

/** Hard caps. The extension serializes <= 32 KB; anything larger is corrupt. */
export const MAX_WIDGET_LINE_CHARS = 256 * 1024;
export const MAX_SNAPSHOT_RUNS = 20;
export const MAX_SNAPSHOT_CHILDREN = 8;
export const MAX_SNAPSHOT_DEPTH = 3;
export const MAX_SNAPSHOT_LABEL = 120;
export const MAX_SNAPSHOT_ID = 120;
export const MAX_SNAPSHOT_MODEL = 80;
export const MAX_SNAPSHOT_THINKING = 16;
export const MAX_SUMMARY_CHARS = 120;

/**
 * 快照节点状态 = 上游状态表的成员（**派生**，不手写）。
 *
 * 这里曾经是第四份手写列表（审计 R6-F6）。它当时与上游逐字一致，所以看不出问题；
 * 一旦漂移，`mergeSnapshotRuns()` 会把新状态映射成 `null` 并静默回退旧状态 —— 一个
 * 上游新加的终态会在面板上永远显示成 `running`。
 */
const NODE_STATES: readonly SubagentUpstreamRunState[] = SUBAGENT_UPSTREAM_RUN_STATES;
export type SubagentNodeState = SubagentUpstreamRunState | "unknown";

const NODE_KINDS = ["subagent", "workflow", "step", "host-step"] as const;
export type SubagentNodeKind = (typeof NODE_KINDS)[number] | "unknown";

export interface SubagentSnapshotNode {
  id: string;
  kind: SubagentNodeKind;
  label: string;
  state: SubagentNodeState;
  agent?: string;
  model?: string;
  thinking?: string;
  startedAt?: number;
  updatedAt?: number;
  children: SubagentSnapshotNode[];
}

export interface SubagentSnapshot {
  runs: SubagentSnapshotNode[];
  /**
   * Nodes the extension itself dropped for its own bounds (`runs + children`).
   *
   * Kept as one number because every existing caller and assertion reads it that
   * way; the split lives in `omittedDetail`.
   */
  omitted: number;
  /** The same drop, un-collapsed — what the summary's `+N not shown` reports. */
  omittedDetail?: SubagentOmittedDetail;
}

export interface SubagentOmittedDetail {
  runs: number;
  children: number;
  /** The extension also hit its serialized-byte cap; those drops are not counted. */
  byteLimitExceeded: boolean;
}

export interface SubagentSnapshotSummary {
  /** `""` when there is nothing to report. */
  text: string;
  tone: "active" | "error" | "idle";
  counts: { running: number; failed: number; queued: number; complete: number };
}

export interface ClassifiedExtensionWidgets {
  /** Widgets safe to render as text. Never contains a protocol payload. */
  humanWidgets: ExtensionWidgetItem[];
  /** Latest parsed async-status snapshot, if any. */
  snapshot: SubagentSnapshot | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function boundedNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function closedValue<T extends string>(value: unknown, allowed: readonly T[]): T | "unknown" {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : "unknown";
}

function normalizeNode(
  value: unknown,
  depth: number,
  fallbackId: string,
  caps: { maxChildren: number; maxDepth: number },
  /** 我们自己因为 `caps` 没列出来的子节点数（“+N not shown” 的一部分）。 */
  drops: { children: number },
): SubagentSnapshotNode | null {
  if (!isRecord(value)) return null;
  const label = boundedString(value.label, MAX_SNAPSHOT_LABEL) ?? "";
  const id = boundedString(value.id, MAX_SNAPSHOT_ID) ?? (label || fallbackId);
  const children: SubagentSnapshotNode[] = [];
  if (Array.isArray(value.children)) {
    if (depth < caps.maxDepth) {
      const keptChildren = value.children.slice(0, caps.maxChildren);
      // 被 `maxChildren` 砍掉的子节点也是“没显示的东西”，不能不计（审计 R7 §1）。
      drops.children += value.children.length - keptChildren.length;
      for (const [index, child] of keptChildren.entries()) {
        const normalized = normalizeNode(child, depth + 1, `${id}/${index}`, caps, drops);
        if (normalized) children.push(normalized);
      }
    } else {
      // 深度封顶：整棵子树一行都没列。只计 1（下限而不是虚报）：孙层往里到底丢了多少
      // 个节点没人知道，而“至少还有一个没显示”是能被断言的那部分。
      drops.children += 1;
    }
  }
  return {
    id,
    kind: closedValue(value.kind, NODE_KINDS),
    label,
    state: closedValue(value.state, NODE_STATES),
    ...(boundedString(value.agent, MAX_SNAPSHOT_LABEL) ? { agent: boundedString(value.agent, MAX_SNAPSHOT_LABEL)! } : {}),
    ...(boundedString(value.model, MAX_SNAPSHOT_MODEL) ? { model: boundedString(value.model, MAX_SNAPSHOT_MODEL)! } : {}),
    ...(boundedString(value.thinking, MAX_SNAPSHOT_THINKING) ? { thinking: boundedString(value.thinking, MAX_SNAPSHOT_THINKING)! } : {}),
    ...(boundedNumber(value.startedAt) !== undefined ? { startedAt: boundedNumber(value.startedAt)! } : {}),
    ...(boundedNumber(value.updatedAt) !== undefined ? { updatedAt: boundedNumber(value.updatedAt)! } : {}),
    children,
  };
}

/**
 * Parse the `subagent-async` widget. Returns `null` for anything that is not a
 * snapshot this build understands — the caller must then drop the widget
 * silently (never fall back to rendering the raw payload).
 */
export function parseSubagentAsyncWidget(lines: readonly string[]): SubagentSnapshot | null {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const line = lines[0];
  if (typeof line !== "string" || !line.startsWith(SUBAGENT_ASYNC_PREFIX)) return null;
  // Reject oversized input before JSON.parse: the extension caps itself at 32 KB.
  if (line.length > MAX_WIDGET_LINE_CHARS) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(line.slice(SUBAGENT_ASYNC_PREFIX.length));
  } catch {
    return null;
  }
  if (!isRecord(payload)) return null;
  if (payload.kind !== SUBAGENT_SNAPSHOT_KIND) return null;
  // An unknown version is a different shape: drop rather than guess.
  if (payload.version !== SUBAGENT_SNAPSHOT_VERSION) return null;
  if (!Array.isArray(payload.runs)) return null;

  // Respect the extension's own caps but never let a payload raise ours.
  const capsRecord = isRecord(payload.caps) ? payload.caps : {};
  const maxRuns = Math.min(
    boundedNumber(capsRecord.maxRuns) ?? MAX_SNAPSHOT_RUNS,
    MAX_SNAPSHOT_RUNS,
  );
  const maxChildren = Math.min(
    boundedNumber(capsRecord.maxChildrenPerNode) ?? MAX_SNAPSHOT_CHILDREN,
    MAX_SNAPSHOT_CHILDREN,
  );
  const maxDepth = Math.min(
    boundedNumber(capsRecord.maxDepth) ?? MAX_SNAPSHOT_DEPTH,
    MAX_SNAPSHOT_DEPTH,
  );

  const runs: SubagentSnapshotNode[] = [];
  // 我们**没去枚举**的 run 与子节点。与载荷自己承认的 `omitted` 取 max，见下。
  const drops = { runs: 0, children: 0 };
  const keptRunEntries = payload.runs.slice(0, Math.max(0, maxRuns));
  drops.runs = payload.runs.length - keptRunEntries.length;
  for (const [index, run] of keptRunEntries.entries()) {
    const normalized = normalizeNode(run, 0, `run-${index}`, { maxChildren, maxDepth }, drops);
    if (normalized) runs.push(normalized);
  }
  const omittedRecord = isRecord(payload.omitted) ? payload.omitted : null;
  const omittedRuns = boundedNumber(omittedRecord?.runs) ?? 0;
  const omittedChildren = boundedNumber(omittedRecord?.children) ?? 0;
  // `+N not shown` 以前只覆盖**载荷自己承认的**丢弃。我们自己的上限（`maxRuns` /
  // `maxChildren` 钳到 MAX_SNAPSHOT_*）也会丢：上游把 `caps.maxRuns` 调大（默认 20 → 比如
  // 32）而发出了 22 lane、或干脆不写 `omitted` 时，2 条就静默没了（审计 R7 §1 的窄口子）。
  // 所以两边取 **max** 而不是相加：载荷承认的那几条可能就是我们钳掉的那几条，相加会
  // 把同一个丢重复计一次。
  const droppedByOurCaps = drops.runs + drops.children;
  const declaredTotal = omittedRuns + omittedChildren;
  const totalOmitted = Math.max(declaredTotal, droppedByOurCaps);
  return {
    runs,
    omitted: totalOmitted,
    ...(omittedRecord
      ? {
          omittedDetail: {
            // 差额只能算到 `runs` 上：`children` 是载荷自己的分项，我们不知道它哪一项少报了。
            runs: omittedRuns + (totalOmitted - declaredTotal),
            children: omittedChildren,
            byteLimitExceeded: omittedRecord.byteLimitExceeded === true,
          },
        }
      : {}),
  };
}

/** Depth-first list of nodes that have no (retained) children — the real agents. */
export function collectLeafNodes(
  snapshot: SubagentSnapshot,
): Array<{ node: SubagentSnapshotNode; parentId?: string; depth: number }> {
  const out: Array<{ node: SubagentSnapshotNode; parentId?: string; depth: number }> = [];
  const walk = (nodes: readonly SubagentSnapshotNode[], parentId: string | undefined, depth: number) => {
    for (const node of nodes) {
      if (node.children.length === 0) {
        out.push({ node, parentId, depth });
        continue;
      }
      walk(node.children, node.id, depth + 1);
    }
  };
  walk(snapshot.runs, undefined, 0);
  return out;
}

/**
 * One-line human summary. Buckets are ordered running → failed → queued →
 * complete so the most urgent state is always left-most, and only non-zero
 * buckets are printed.
 *
 * `+N not shown` comes last but is appended to `parts` **before** the single
 * `slice()` below: the bounded snapshot drops lanes past its caps, and a summary
 * that silently rounds 20 lanes down to "20 running" was the whole defect. Any
 * truncation has to eat the tail, never the honesty suffix.
 */
export function summarizeSubagentSnapshot(snapshot: SubagentSnapshot | null): SubagentSnapshotSummary {
  const counts = { running: 0, failed: 0, queued: 0, complete: 0 };
  if (snapshot) {
    for (const { node } of collectLeafNodes(snapshot)) {
      switch (node.state) {
        case "running": counts.running += 1; break;
        case "failed":
        case "stopped":
        case "rejected": counts.failed += 1; break;
        case "queued":
        case "paused": counts.queued += 1; break;
        case "complete":
        case "partial": counts.complete += 1; break;
        default: break;
      }
    }
  }
  const parts: string[] = [];
  if (counts.running > 0) parts.push(`${counts.running} running`);
  if (counts.failed > 0) parts.push(`${counts.failed} failed`);
  if (counts.queued > 0) parts.push(`${counts.queued} queued`);
  if (counts.complete > 0) parts.push(`${counts.complete} complete`);
  const hidden = snapshot?.omittedDetail
    ? snapshot.omittedDetail.runs + snapshot.omittedDetail.children
    : (snapshot?.omitted ?? 0);
  if (hidden > 0) parts.push(`+${hidden} not shown`);
  if (parts.length === 0) return { text: "", tone: "idle", counts };
  const text = `subagents: ${parts.join(" · ")}`.slice(0, MAX_SUMMARY_CHARS);
  const tone = counts.running > 0 ? "active" : counts.failed > 0 ? "error" : "idle";
  return { text, tone, counts };
}

/** True when the widget's bytes are a protocol payload rather than copy. */
export function isMachineWidget(widget: ExtensionWidgetItem): boolean {
  if (widget.key === SUBAGENT_ASYNC_WIDGET_KEY) return true;
  return widget.lines.some((line) => typeof line === "string" && MACHINE_WIDGET_PREFIX.test(line));
}

/**
 * Split extension widgets into "safe to render" and "protocol payload".
 * The `subagent-async` key is always classified itself: a payload this build
 * cannot parse is dropped, never rendered.
 */
export function classifyExtensionWidgets(
  widgets: readonly ExtensionWidgetItem[],
): ClassifiedExtensionWidgets {
  const humanWidgets: ExtensionWidgetItem[] = [];
  let snapshot: SubagentSnapshot | null = null;
  for (const widget of widgets) {
    if (!widget || typeof widget.key !== "string" || !Array.isArray(widget.lines)) continue;
    if (widget.key === SUBAGENT_ASYNC_WIDGET_KEY) {
      const parsed = parseSubagentAsyncWidget(widget.lines);
      if (parsed) snapshot = parsed;
      continue;
    }
    if (isMachineWidget(widget)) continue;
    humanWidgets.push(widget);
  }
  return { humanWidgets, snapshot };
}
