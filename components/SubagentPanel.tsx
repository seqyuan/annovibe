"use client";

import { useMemo, useState } from "react";
import type { AgentMessage } from "@/lib/types";
import { extractSubagentRuns } from "@/lib/subagent-run";
import type { SubagentRun } from "@/lib/subagent-run";
import { formatRunUsageLine, truncateText } from "@/lib/subagent-run-format";

interface Props {
  messages?: AgentMessage[];
  runs?: SubagentRun[];
}

export type { SubagentRun } from "@/lib/subagent-run";

export function SubagentPanel({ messages, runs: providedRuns }: Props) {
  const computedRuns = useMemo(() => extractSubagentRuns(messages ?? []), [messages]);
  const runs = providedRuns ?? computedRuns;
  const active = runs.filter((run) => run.status === "running" || run.status === "queued" || run.status === "paused");
  const done = runs.filter((run) => run.status === "completed" || run.status === "failed");

  if (runs.length === 0) return null;

  return (
    <div style={{ height: "100%", overflow: "auto", padding: 12 }}>
      {active.length > 0 && (
        <RunSection title={`Active (${active.length})`} runs={active} />
      )}
      {done.length > 0 && (
        <RunSection title={`Completed (${done.length})`} runs={done} compact={active.length > 0} />
      )}
    </div>
  );
}

function RunSection({ title, runs, compact }: { title: string; runs: SubagentRun[]; compact?: boolean }) {
  return (
    <div style={{ marginBottom: compact ? 10 : 16 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-dim)", marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {title}
      </div>
      {runs.map((run) => <RunCard key={run.id} run={run} />)}
    </div>
  );
}

function RunCard({ run }: { run: SubagentRun }) {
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
