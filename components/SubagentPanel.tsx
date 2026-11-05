"use client";

import { useMemo, useState } from "react";
import type { AgentMessage, CustomMessage, ToolResultMessage } from "@/lib/types";
import { isContentBlock } from "@/lib/content-blocks";

interface Props {
  messages?: AgentMessage[];
  runs?: SubagentRun[];
}

export interface SubagentRun {
  id: string;
  agent: string;
  status: "running" | "completed" | "failed" | "paused";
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

interface SubagentResult {
  agent?: unknown;
  task?: unknown;
  exitCode?: unknown;
  model?: unknown;
  savedOutputPath?: unknown;
  sessionFile?: unknown;
  finalOutput?: unknown;
  output?: unknown;
  artifactPaths?: Record<string, unknown>;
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
  return msg.content
    .filter((block): block is { type: "text"; text: string } => (
      isContentBlock(block) && block.type === "text" && typeof block.text === "string"
    ))
    .map((block) => block.text)
    .join("\n");
}

function truncate(text: string | undefined, max = 220): string | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max)}...` : trimmed;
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

function mergeSubagentDetails(run: SubagentRun, details: unknown, fallbackText: string): SubagentRun {
  if (!isRecord(details)) {
    return { ...run, summary: truncate(fallbackText) };
  }

  const results = Array.isArray(details.results) ? details.results.filter(isRecord) as SubagentResult[] : [];
  const first = results[0];
  const progressSummary = first?.progressSummary;
  const artifacts = first ? artifactsFromResult(first) : [];
  const finalText = firstString(first?.finalOutput, first?.output, fallbackText);

  return {
    ...run,
    mode: firstString(details.mode),
    runId: firstString(details.runId),
    agent: firstString(first?.agent, run.agent) ?? run.agent,
    task: firstString(first?.task, run.task),
    summary: truncate(finalText),
    model: firstString(first?.model),
    durationMs: firstNumber(progressSummary?.durationMs),
    toolCount: firstNumber(progressSummary?.toolCount),
    tokens: firstNumber(progressSummary?.tokens),
    outputPath: firstString(first?.savedOutputPath, first?.artifactPaths?.outputPath),
    sessionFile: firstString(first?.sessionFile, first?.artifactPaths?.jsonlPath),
    artifacts,
    resultCount: results.length || undefined,
  };
}

function runStatusFromResult(result: ToolResultMessage): SubagentRun["status"] {
  if (result.isError) return "failed";
  const details = result.details;
  if (isRecord(details) && Array.isArray(details.results)) {
    const failed = details.results.some((item) => isRecord(item) && typeof item.exitCode === "number" && item.exitCode !== 0);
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
            summary: truncate(cm.content.split("\n").slice(3).join("\n")),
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

export function SubagentPanel({ messages, runs: providedRuns }: Props) {
  const computedRuns = useMemo(() => extractSubagentRuns(messages ?? []), [messages]);
  const runs = providedRuns ?? computedRuns;
  const active = runs.filter((run) => run.status === "running");
  const done = runs.filter((run) => run.status !== "running");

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
  const meta = [
    run.mode,
    run.resultCount && run.resultCount > 1 ? `${run.resultCount} results` : undefined,
    run.toolCount !== undefined ? `${run.toolCount} tools` : undefined,
    run.tokens !== undefined ? `${run.tokens.toLocaleString()} tok` : undefined,
    run.durationMs !== undefined ? `${Math.round(run.durationMs / 1000)}s` : undefined,
  ].filter(Boolean).join(" · ");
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
          {truncate(run.task, 150)}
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
    run.runId ? ["run", run.runId] : undefined,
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
