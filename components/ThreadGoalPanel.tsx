"use client";

import { useMemo } from "react";
import type { ThreadGoal, ThreadGoalStatus } from "@/lib/thread-goal";
import { threadGoalStatusLabel } from "@/lib/thread-goal";

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins < 60) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

function statusColor(status: ThreadGoalStatus): string {
  switch (status) {
    case "active": return "rgba(37,99,235,0.85)";
    case "complete": return "rgba(34,197,94,0.85)";
    case "blocked": return "rgba(239,68,68,0.85)";
    case "paused": return "rgba(148,163,184,0.85)";
    case "usageLimited":
    case "budgetLimited":
      return "rgba(245,158,11,0.85)";
    default: return "rgba(148,163,184,0.85)";
  }
}

export interface ThreadGoalPanelProps {
  goal: ThreadGoal;
  onClear?: () => void;
  clearing?: boolean;
}

export function ThreadGoalPanel({ goal, onClear, clearing = false }: ThreadGoalPanelProps) {
  const tokenPercent = useMemo(() => {
    if (goal.tokenBudget == null || goal.tokenBudget <= 0) return null;
    return Math.min(100, Math.round((goal.tokensUsed / goal.tokenBudget) * 100));
  }, [goal.tokenBudget, goal.tokensUsed]);

  return (
    <div
      style={{
        marginBottom: 16,
        borderRadius: 8,
        border: "1px solid rgba(37,99,235,0.22)",
        background: "rgba(37,99,235,0.04)",
        padding: "10px 12px",
      }}
      role="region"
      aria-label="Thread goal"
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span
            style={{
              flexShrink: 0,
              borderRadius: 4,
              padding: "1px 6px",
              fontSize: 10,
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
              color: "#fff",
              background: statusColor(goal.status),
            }}
          >
            {threadGoalStatusLabel(goal.status)}
          </span>
          <span style={{ fontSize: 11, fontWeight: 500, color: "var(--text-muted)" }}>Goal</span>
        </div>
        {onClear && (
          <button
            type="button"
            onClick={() => onClear()}
            disabled={clearing}
            style={{
              flexShrink: 0,
              borderRadius: 4,
              padding: "2px 8px",
              fontSize: 11,
              color: "var(--text-muted)",
              background: "transparent",
              border: "none",
              cursor: clearing ? "not-allowed" : "pointer",
              opacity: clearing ? 0.5 : 1,
            }}
          >
            {clearing ? "清除中…" : "清除"}
          </button>
        )}
      </div>

      <p style={{ margin: "0 0 8px", fontSize: 13, lineHeight: 1.5, color: "var(--text)", whiteSpace: "pre-wrap" }}>
        {goal.objective}
      </p>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 16px", fontSize: 11, color: "var(--text-muted)" }}>
        <span>已用 {formatDuration(goal.timeUsedSeconds)}</span>
        <span>Tokens {goal.tokensUsed.toLocaleString()}{goal.tokenBudget != null ? ` / ${goal.tokenBudget.toLocaleString()}` : ""}</span>
      </div>

      {tokenPercent != null && (
        <div style={{ marginTop: 8, height: 4, borderRadius: 999, overflow: "hidden", background: "var(--border)" }}>
          <div
            style={{
              height: "100%",
              borderRadius: 999,
              background: "rgba(37,99,235,0.65)",
              width: `${tokenPercent}%`,
              transition: "width 0.3s",
            }}
          />
        </div>
      )}
    </div>
  );
}
