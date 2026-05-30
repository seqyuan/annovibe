"use client";

import { useMemo } from "react";
import type { AgentMessage, CustomMessage } from "@/lib/types";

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
}

/**
 * Extracts subagent run info from messages:
 * - toolCall "subagent" → running
 * - toolResult for subagent → completed/failed
 * - custom_message "subagent-notify" → completed/failed for background
 */
export function extractSubagentRuns(messages: AgentMessage[]): SubagentRun[] {
  const runs = new Map<string, SubagentRun>();

  for (const msg of messages) {
    // Background async completion notifications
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
            summary: cm.content.split("\n").slice(3).join("\n").trim() || undefined,
            timestamp: cm.timestamp,
          });
        }
      }
    }

    // Subagent tool calls in assistant messages
    if (msg.role === "assistant") {
      const content = (msg as { content?: Array<{ type: string; toolName?: string; toolCallId?: string; input?: Record<string, unknown> }> }).content;
      if (!content) continue;
      for (const block of content) {
        if (block.type === "toolCall" && block.toolName === "subagent" && block.input) {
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
    }

    // Tool results mark subagent runs as completed/failed
    if (msg.role === "toolResult") {
      const tr = msg as { toolCallId?: string; toolName?: string; isError?: boolean; content?: Array<{ type: string; text?: string }> };
      if (tr.toolCallId && runs.has(tr.toolCallId)) {
        const run = runs.get(tr.toolCallId)!;
        run.status = tr.isError ? "failed" : "completed";
        const textContent = tr.content?.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n") ?? "";
        run.summary = textContent.slice(0, 200) || undefined;
      }
    }
  }

  return Array.from(runs.values()).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
}

export function SubagentPanel({ messages, runs: providedRuns }: Props) {
  const computedRuns = useMemo(() => extractSubagentRuns(messages ?? []), [messages]);
  const runs = providedRuns ?? computedRuns;
  const active = runs.filter((r) => r.status === "running");
  const done = runs.filter((r) => r.status !== "running");

  if (runs.length === 0) return null;

  return (
    <div style={{ height: "100%", overflow: "auto", padding: 12 }}>
      {/* Active runs */}
      {active.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-dim)", marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Active ({active.length})
          </div>
          {active.map((run) => (
            <div
              key={run.id}
              style={{
                padding: "8px 12px",
                borderRadius: 6,
                border: "1px solid rgba(99,102,241,0.2)",
                background: "rgba(99,102,241,0.04)",
                marginBottom: 6,
                fontSize: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{
                  width: 8, height: 8, borderRadius: "50%",
                  background: "#818cf8",
                  display: "inline-block",
                  animation: "pulse 1.5s infinite",
                  flexShrink: 0,
                }} />
                <span style={{ fontWeight: 600, color: "var(--text)" }}>{run.agent}</span>
                <span style={{ color: "var(--accent)", fontSize: 10, fontWeight: 600 }}>running</span>
              </div>
              {run.task && (
                <div style={{ marginTop: 4, color: "var(--text-muted)", fontSize: 11, lineHeight: 1.4 }}>
                  {run.task.length > 120 ? run.task.slice(0, 120) + "…" : run.task}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Completed runs */}
      {done.length > 0 && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-dim)", marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Completed ({done.length})
          </div>
          {done.map((run) => (
            <div
              key={run.id}
              style={{
                padding: "6px 12px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                marginBottom: 4,
                fontSize: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 12, flexShrink: 0 }}>
                  {run.status === "completed" ? "✅" : run.status === "failed" ? "❌" : "⏸"}
                </span>
                <span style={{ fontWeight: 600, color: "var(--text)" }}>{run.agent}</span>
                <span style={{
                  color: run.status === "completed" ? "#22c55e" : run.status === "failed" ? "#ef4444" : "var(--text-dim)",
                  fontSize: 10, fontWeight: 600,
                }}>
                  {run.status}
                </span>
              </div>
              {run.summary && (
                <div style={{ marginTop: 3, color: "var(--text-muted)", fontSize: 11, lineHeight: 1.4, maxHeight: 60, overflow: "hidden" }}>
                  {run.summary}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
