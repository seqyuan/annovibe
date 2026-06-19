"use client";

import { useMemo, useState, useCallback } from "react";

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

export interface TaskItem {
  id: string;
  step: string;
  status: "pending" | "inProgress" | "completed";
}

interface SessionMetaPanelProps {
  goal?: GoalState | null;
  planTasks?: TaskItem[];
  isRunning?: boolean;
  onExecutePlan?: () => void;
  onContinuePlanning?: () => void;
  onEditPlan?: () => void;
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

function planStepIcon(status: TaskItem["status"]) {
  switch (status) {
    case "completed":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
          <circle cx="12" cy="12" r="11" fill="rgba(34,197,94,0.12)" stroke="rgba(34,197,94,0.6)" strokeWidth="1.5" />
          <path d="M7 12.5l3 3 7-7" stroke="rgba(34,197,94,0.9)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "inProgress":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
          <circle cx="12" cy="12" r="10" stroke="rgba(59,130,246,0.2)" strokeWidth="2.5" />
          <path d="M12 2a10 10 0 0 1 10 10" stroke="rgba(59,130,246,0.85)" strokeWidth="2.5" strokeLinecap="round">
            <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="1.5s" repeatCount="indefinite" />
          </path>
        </svg>
      );
    default:
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
          <circle cx="12" cy="12" r="10" stroke="var(--border)" strokeWidth="1.5" />
        </svg>
      );
  }
}

function planStepStyle(status: TaskItem["status"]): React.CSSProperties {
  switch (status) {
    case "completed": return { color: "rgba(34,197,94,0.85)", textDecoration: "line-through" };
    case "inProgress": return { color: "#3b82f6", fontWeight: 500 };
    default: return { color: "var(--text-muted)" };
  }
}

// ── Component ──────────────────────────────────────────────────────

export function SessionMetaPanel({ goal, planTasks, isRunning, onExecutePlan, onContinuePlanning, onEditPlan }: SessionMetaPanelProps) {
  const [planCollapsed, setPlanCollapsed] = useState(false);
  const togglePlan = useCallback(() => setPlanCollapsed((v) => !v), []);

  const hasGoal = goal && goal.status !== "dropped";
  const hasPlan = planTasks && planTasks.length > 0;
  if (!hasGoal && !hasPlan) return null;

  const tokenPercent = useMemo(() => {
    if (!goal?.tokenBudget || goal.tokenBudget <= 0) return null;
    return Math.min(100, Math.round((goal.tokensUsed / goal.tokenBudget) * 100));
  }, [goal?.tokenBudget, goal?.tokensUsed]);

  const planCompleted = planTasks?.filter((t) => t.status === "completed").length ?? 0;
  const planAllDone = planTasks ? planCompleted === planTasks.length : false;

  return (
    <div style={{ marginBottom: 16, borderRadius: 10, border: "1px solid var(--border)", background: "var(--bg-panel)", overflow: "hidden" }}>
      {/* ── Goal Section ── */}
      {hasGoal && (
        <div style={{ padding: "10px 14px", borderBottom: hasPlan ? "1px solid var(--border)" : "none" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <span style={{
              flexShrink: 0, borderRadius: 4, padding: "1px 6px", fontSize: 10, fontWeight: 600,
              textTransform: "uppercase", letterSpacing: "0.05em", color: "#fff",
              background: goalStatusColor(goal!.status),
            }}>
              {goalStatusLabel(goal!.status)}
            </span>
            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--text-muted)" }}>Goal</span>
          </div>
          <p style={{ margin: "0 0 6px", fontSize: 13, lineHeight: 1.5, color: "var(--text)", whiteSpace: "pre-wrap" }}>
            {goal!.objective}
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 16px", fontSize: 11, color: "var(--text-muted)" }}>
            <span>{formatDuration(goal!.timeUsedSeconds)}</span>
            <span>
              {formatTokens(goal!.tokensUsed)}
              {goal!.tokenBudget ? ` / ${formatTokens(goal!.tokenBudget)} tokens` : " tokens"}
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
      )}

      {/* ── Plan Section ── */}
      {hasPlan && (
        <div style={{ padding: "4px 14px 10px" }}>
          <div
            onClick={togglePlan}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") togglePlan(); }}
            aria-expanded={!planCollapsed}
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, cursor: "pointer", padding: "6px 0" }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
              </svg>
              <span style={{ fontSize: 12, fontWeight: 500, color: "#3b82f6" }}>Plan · {planTasks!.length} 步</span>
              {planAllDone && <span style={{ borderRadius: 4, padding: "0 6px", fontSize: 10, fontWeight: 600, background: "rgba(34,197,94,0.12)", color: "rgba(34,197,94,0.85)" }}>已完成 {planCompleted}/{planTasks!.length}</span>}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              {(onEditPlan || onContinuePlanning || onExecutePlan) && (
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {onEditPlan && (
                    <button type="button" onClick={(e) => { e.stopPropagation(); onEditPlan(); }} disabled={isRunning}
                      style={{ borderRadius: 5, padding: "3px 8px", fontSize: 11, fontWeight: 500, color: "var(--text-muted)",
                        background: "transparent", border: "1px solid var(--border)", cursor: isRunning ? "not-allowed" : "pointer", opacity: isRunning ? 0.55 : 1 }}>
                      修改计划
                    </button>
                  )}
                  {onContinuePlanning && (
                    <button type="button" onClick={(e) => { e.stopPropagation(); onContinuePlanning(); }} disabled={isRunning}
                      style={{ borderRadius: 5, padding: "3px 8px", fontSize: 11, fontWeight: 500, color: "var(--text-muted)",
                        background: "transparent", border: "1px solid var(--border)", cursor: isRunning ? "not-allowed" : "pointer", opacity: isRunning ? 0.55 : 1 }}>
                      继续规划
                    </button>
                  )}
                  {onExecutePlan && (
                    <button type="button" onClick={(e) => { e.stopPropagation(); onExecutePlan(); }} disabled={isRunning}
                      style={{ borderRadius: 5, padding: "3px 10px", fontSize: 11, fontWeight: 500, color: "#fff",
                        background: isRunning ? "rgba(59,130,246,0.3)" : "#3b82f6", border: "none", cursor: isRunning ? "not-allowed" : "pointer" }}>
                      执行计划
                    </button>
                  )}
                </div>
              )}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                style={{ transform: planCollapsed ? "rotate(-90deg)" : "rotate(0deg)", transition: "transform 0.15s" }}>
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </div>
          </div>
          {!planCollapsed && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {planTasks!.map((task) => (
                <div key={task.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, borderRadius: 4, padding: "3px 8px", background: task.status === "inProgress" ? "rgba(59,130,246,0.04)" : "transparent" }}>
                  <div style={{ marginTop: 1 }}>{planStepIcon(task.status)}</div>
                  <span style={{ fontSize: 12, lineHeight: 1.5, ...planStepStyle(task.status) }}>{task.step}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
