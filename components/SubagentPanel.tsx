"use client";

import { useMemo, useState } from "react";
import type { AgentMessage } from "@/lib/types";
import { extractSubagentRuns } from "@/lib/subagent-run";
import type { SubagentRun } from "@/lib/subagent-run";
import { formatRunUsageLine, truncateText } from "@/lib/subagent-run-format";
import { subagentRunKey, type SubagentDetailBundle, type SubagentRunsStatus } from "@/hooks/useSubagentRuns";
import { SubagentRunDetail } from "./SubagentRunDetail";

/** The one detail row that can be open at a time (`closeDetail()` takes no id). */
interface OpenDetail {
  runId: string;
  child: number;
}

interface Props {
  messages?: AgentMessage[];
  runs?: SubagentRun[];
  /**
   * The session being browsed. The panel itself makes no request — the hook in
   * `ChatWindow` owns that — but the id belongs in the shape: P1's stop / steer
   * controls act on this session, and a drill-down row is meaningless without it.
   */
  sessionId?: string | null;
  /** List-level loading / error (one line above the list, with a retry). */
  status?: SubagentRunsStatus;
  /** Drill-down records + loaders, straight from `useSubagentRuns()`. */
  detail?: SubagentDetailBundle;
  onOpenDetail?: (runId: string, childIndex: number) => void;
  onCloseDetail?: () => void;
  /** Told when the inline detail row opens / closes (the drawer grows to 560px). */
  onDetailOpenChange?: (open: boolean) => void;
}

export type { SubagentRun } from "@/lib/subagent-run";

/** One shared empty list: a fresh literal per render defeats downstream memos. */
const EMPTY_RUNS: SubagentRun[] = [];

export function SubagentPanel({
  messages,
  runs: providedRuns,
  status,
  detail,
  onOpenDetail,
  onCloseDetail,
  onDetailOpenChange,
}: Props) {
  // The transcript fallback is memoised on `messages` itself: `messages ?? []`
  // allocated a fresh array every render, so the dependency never matched and the
  // list was rebuilt per frame. No live call site passes `messages` any more
  // (`ChatWindow` extracts once and hands over `runs`), so this is a rarely used
  // path — but it must not be a per-render one.
  const transcriptRuns = useMemo(
    () => (messages ? extractSubagentRuns(messages) : null),
    [messages],
  );
  const runs = providedRuns ?? transcriptRuns ?? EMPTY_RUNS;
  const active = runs.filter((run) => run.status === "running" || run.status === "queued" || run.status === "paused");
  const done = runs.filter((run) => run.status === "completed" || run.status === "failed");
  const [openDetail, setOpenDetail] = useState<OpenDetail | null>(null);

  const handleOpenDetail = (runId: string, child: number) => {
    setOpenDetail({ runId, child });
    onDetailOpenChange?.(true);
    onOpenDetail?.(runId, child);
  };

  const handleCloseDetail = () => {
    setOpenDetail(null);
    onDetailOpenChange?.(false);
    onCloseDetail?.();
  };

  if (runs.length === 0) return null;

  const shared = { detail, openDetail, onOpenDetail: handleOpenDetail, onCloseDetail: handleCloseDetail };

  return (
    <div style={{ height: "100%", overflow: "auto", padding: 12 }}>
      {status?.error && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 8,
            padding: "5px 8px",
            borderRadius: 5,
            border: "1px solid rgba(248,113,113,0.35)",
            background: "rgba(248,113,113,0.06)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
            {`读取磁盘运行记录失败：${status.error}`}
          </span>
          <button
            onClick={status.onRetry}
            style={{
              marginLeft: "auto",
              flexShrink: 0,
              padding: "1px 7px",
              fontSize: 10,
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "transparent",
              color: "var(--text-muted)",
              cursor: "pointer",
            }}
          >
            重试
          </button>
        </div>
      )}
      {status?.loading && <div style={{ marginBottom: 8, fontSize: 10, color: "var(--text-dim)" }}>读取磁盘运行记录…</div>}
      {active.length > 0 && (
        <RunSection title={`Active (${active.length})`} runs={active} {...shared} />
      )}
      {done.length > 0 && (
        <RunSection title={`Completed (${done.length})`} runs={done} compact={active.length > 0} {...shared} />
      )}
    </div>
  );
}

interface RunShared {
  detail?: SubagentDetailBundle;
  openDetail: OpenDetail | null;
  onOpenDetail: (runId: string, child: number) => void;
  onCloseDetail: () => void;
}

function RunSection({ title, runs, compact, ...shared }: {
  title: string;
  runs: SubagentRun[];
  compact?: boolean;
} & RunShared) {
  return (
    <div style={{ marginBottom: compact ? 10 : 16 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-dim)", marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {title}
      </div>
      {runs.map((run) => <RunCard key={run.id} run={run} {...shared} />)}
    </div>
  );
}

function RunCard({ run, detail, openDetail, onOpenDetail, onCloseDetail }: { run: SubagentRun } & RunShared) {
  const [open, setOpen] = useState(false);
  const isRunning = run.status === "running";
  const statusColor = run.status === "completed" ? "#22c55e" : run.status === "failed" ? "#ef4444" : isRunning ? "var(--accent)" : "var(--text-dim)";
  const borderColor = run.status === "failed" ? "rgba(248,113,113,0.35)" : isRunning ? "rgba(99,102,241,0.25)" : "var(--border)";
  const bg = run.status === "failed" ? "rgba(248,113,113,0.05)" : isRunning ? "rgba(99,102,241,0.05)" : "var(--bg-panel)";
  // One line, one formatter (`lib/subagent-run-format.ts`). `agent` is left out
  // on purpose: the row title next to this line already *is* the agent name.
  // The numbers are the same ones the detail view prints, from the same source.
  const meta = formatRunUsageLine({
    mode: run.mode,
    resultCount: run.resultCount,
    model: run.model,
    toolCount: run.toolCount,
    usage: run.usage,
    tokens: run.tokens,
    durationMs: run.durationMs,
    exitCode: run.exitCode,
    detached: run.detached,
  });
  const hasDetails = !!(run.summary || run.outputPath || run.sessionFile || run.artifacts?.length || run.model || run.runId);

  // Only a run the server actually saw on disk has a child session to read. A
  // snapshot-only lane has no run directory yet; a cleaned-up run has no files.
  const drillRunId = run.runId;
  const drillChild = run.childIndex ?? 0;
  const canDrill = Boolean(drillRunId) && run.onDisk === true;
  const detailKey = drillRunId ? subagentRunKey(drillRunId, drillChild) : "";
  const detailOpen = Boolean(drillRunId) && openDetail?.runId === drillRunId && openDetail?.child === drillChild;

  const handleDetailClick = () => {
    if (!canDrill || !drillRunId) return;
    if (detailOpen) {
      onCloseDetail();
      return;
    }
    onOpenDetail(drillRunId, drillChild);
  };

  return (
    <div
      style={{
        borderRadius: 6,
        border: `1px solid ${borderColor}`,
        background: bg,
        marginBottom: 6,
        fontSize: 12,
        overflow: "hidden",
      }}
    >
      <button
        onClick={() => hasDetails && setOpen((value) => !value)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          width: "100%",
          border: "none",
          background: "transparent",
          padding: "8px 10px",
          color: "var(--text-muted)",
          textAlign: "left",
          cursor: hasDetails ? "pointer" : "default",
        }}
      >
        <StatusDot running={isRunning} color={statusColor} />
        <span style={{ fontWeight: 650, color: "var(--text)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{run.agent}</span>
        <span style={{ color: statusColor, fontSize: 10, fontWeight: 700, flexShrink: 0 }}>{run.status}</span>
        {meta && <span style={{ color: "var(--text-dim)", fontSize: 10, marginLeft: "auto", whiteSpace: "nowrap" }}>{meta}</span>}
        {hasDetails && (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
            <polyline points="2 3.5 5 6.5 8 3.5" />
          </svg>
        )}
      </button>

      {run.task && (
        <div style={{ padding: "0 10px 8px 25px", color: "var(--text-muted)", fontSize: 11, lineHeight: 1.4 }}>
          {truncateText(run.task, 150)}
        </div>
      )}

      {detail && (
        <div style={{ padding: "0 10px 8px 25px" }}>
          <button
            onClick={handleDetailClick}
            disabled={!canDrill}
            aria-label={`查看 ${run.agent} 的运行详情`}
            title={canDrill ? "查看这次运行的时间线与输出" : "还没有落盘产物（运行中或已过期）"}
            style={{
              padding: "2px 9px",
              fontSize: 10,
              borderRadius: 5,
              border: `1px solid ${detailOpen ? "var(--accent)" : "var(--border)"}`,
              background: "transparent",
              color: !canDrill ? "var(--text-dim)" : detailOpen ? "var(--accent)" : "var(--text-muted)",
              cursor: canDrill ? "pointer" : "not-allowed",
              opacity: canDrill ? 1 : 0.6,
            }}
          >
            {detailOpen ? "收起详情" : "详情"}
          </button>
        </div>
      )}

      {open && hasDetails && (
        <div style={{ borderTop: `1px solid ${borderColor}`, background: "var(--bg)", padding: "8px 10px", display: "flex", flexDirection: "column", gap: 7 }}>
          {run.summary && (
            <pre style={{ margin: 0, color: "var(--text-muted)", fontSize: 11, lineHeight: 1.45, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 160, overflow: "auto" }}>
              {run.summary}
            </pre>
          )}
          <PathList run={run} />
        </div>
      )}

      {detailOpen && drillRunId && detail && (
        <div style={{ borderTop: `1px solid ${borderColor}`, background: "var(--bg)", padding: "8px 10px" }}>
          <SubagentRunDetail
            runId={drillRunId}
            run={run}
            child={drillChild}
            detail={detail.detail[detailKey]}
            view={detail.detailView[detailKey] ?? "timeline"}
            error={detail.detailError[detailKey]}
            onShowTimeline={() => detail.onLoadDetail(drillRunId, drillChild)}
            onShowOutput={() => detail.onLoadOutput(drillRunId, drillChild)}
            onLoadEarlier={(offset) => detail.onLoadEarlier(drillRunId, drillChild, offset)}
          />
        </div>
      )}
    </div>
  );
}

function StatusDot({ running, color }: { running: boolean; color: string }) {
  return (
    <span
      style={{
        width: 8,
        height: 8,
        borderRadius: "50%",
        background: color,
        display: "inline-block",
        animation: running ? "pulse 1.5s infinite" : undefined,
        flexShrink: 0,
      }}
    />
  );
}

function PathList({ run }: { run: SubagentRun }) {
  const rows = [
    run.model ? ["model", run.model] : undefined,
    // `runId` is the on-disk run uuid (the drill-down key). `parent` is the
    // snapshot container the lane sits under — a different id space entirely.
    run.runId ? ["run", run.runId] : undefined,
    run.parentNodeId ? ["parent", run.parentNodeId] : undefined,
    run.childIndex !== undefined ? ["child", String(run.childIndex)] : undefined,
    run.outputPath ? ["output", run.outputPath] : undefined,
    run.sessionFile ? ["session", run.sessionFile] : undefined,
    ...(run.artifacts ?? []).slice(0, 4).map((path, index) => [`artifact ${index + 1}`, path] as [string, string]),
  ].filter(Boolean) as Array<[string, string]>;

  if (rows.length === 0) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      {rows.map(([label, value]) => (
        <div key={`${label}:${value}`} style={{ display: "grid", gridTemplateColumns: "58px minmax(0, 1fr)", gap: 6, fontSize: 10 }}>
          <span style={{ color: "var(--text-dim)", textTransform: "uppercase" }}>{label}</span>
          <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={value}>
            {value}
          </span>
        </div>
      ))}
    </div>
  );
}
