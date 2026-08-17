"use client";

// ── Types ──────────────────────────────────────────────────────────

export type GoalStatus = "active" | "paused" | "budget-limited" | "complete" | "dropped";

export interface GoalState {
  id: string;
  objective: string;
  status: GoalStatus;
  tokenBudget?: number;
  tokensUsed: number;
  timeUsedSeconds: number;
}

interface SessionMetaPanelProps {
  goal?: GoalState | null;
}

// ── Helpers ────────────────────────────────────────────────────────

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins < 60) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

function goalStatusLabel(status: GoalStatus): string {
  switch (status) {
    case "active": return "进行中";
    case "paused": return "已暂停";
    case "budget-limited": return "预算受限";
    case "complete": return "已完成";
    case "dropped": return "已放弃";
  }
}

function goalStatusColor(status: GoalStatus): string {
  switch (status) {
    case "active": return "rgba(37,99,235,0.85)";
    case "complete": return "rgba(34,197,94,0.85)";
    case "budget-limited": return "rgba(245,158,11,0.85)";
    case "paused": return "rgba(148,163,184,0.85)";
    case "dropped": return "rgba(239,68,68,0.85)";
  }
}

// ── Component ──────────────────────────────────────────────────────

export function SessionMetaPanel({ goal }: SessionMetaPanelProps) {
  const hasGoal = goal && goal.status !== "dropped";
  if (!hasGoal) return null;

  const tokenPercent = goal.tokenBudget && goal.tokenBudget > 0
    ? Math.min(100, Math.round((goal.tokensUsed / goal.tokenBudget) * 100))
    : null;

  return (
    <div style={{ marginBottom: 16, borderRadius: 10, border: "1px solid var(--border)", background: "var(--bg-panel)", overflow: "hidden" }}>
      {/* ── Goal Section ── */}
      <div style={{ padding: "10px 14px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
          <span style={{
            flexShrink: 0, borderRadius: 4, padding: "1px 6px", fontSize: 10, fontWeight: 600,
            textTransform: "uppercase", letterSpacing: "0.05em", color: "#fff",
            background: goalStatusColor(goal.status),
          }}>
            {goalStatusLabel(goal.status)}
          </span>
          <span style={{ fontSize: 11, fontWeight: 500, color: "var(--text-muted)" }}>Goal</span>
        </div>
        <p style={{ margin: "0 0 6px", fontSize: 13, lineHeight: 1.5, color: "var(--text)", whiteSpace: "pre-wrap" }}>
          {goal.objective}
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 16px", fontSize: 11, color: "var(--text-muted)" }}>
          <span>{formatDuration(goal.timeUsedSeconds)}</span>
          <span>
            {formatTokens(goal.tokensUsed)}
            {goal.tokenBudget ? ` / ${formatTokens(goal.tokenBudget)} tokens` : " tokens"}
          </span>
          {tokenPercent != null && (
            <span>{tokenPercent}%</span>
          )}
        </div>
        {tokenPercent != null && (
          <div style={{ marginTop: 6, height: 3, borderRadius: 999, overflow: "hidden", background: "var(--border)" }}>
            <div style={{
              height: "100%", borderRadius: 999,
              background: tokenPercent >= 100 ? "rgba(239,68,68,0.6)" : "rgba(37,99,235,0.5)",
              width: `${Math.min(tokenPercent, 100)}%`,
              transition: "width 0.3s",
            }} />
          </div>
        )}
      </div>
    </div>
  );
}
