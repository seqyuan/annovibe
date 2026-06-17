"use client";

import React, { useState, useCallback } from "react";

export interface TaskItem {
  id: string;
  step: string;
  status: "pending" | "inProgress" | "completed";
}

function StatusIcon({ status }: { status: TaskItem["status"] }) {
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
          <circle cx="12" cy="12" r="10" stroke="rgba(148,163,184,0.3)" strokeWidth="1.5" />
        </svg>
      );
  }
}

function stepStyle(status: TaskItem["status"]): React.CSSProperties {
  switch (status) {
    case "completed":
      return { color: "rgba(34,197,94,0.85)", textDecoration: "line-through" };
    case "inProgress":
      return { color: "#3b82f6", fontWeight: 500 };
    default:
      return { color: "var(--text-muted)" };
  }
}

export interface PlanPanelProps {
  tasks: TaskItem[];
  onExecute?: () => void;
  isRunning?: boolean;
}

export function PlanPanel({ tasks, onExecute, isRunning }: PlanPanelProps) {
  const [collapsed, setCollapsed] = useState(false);

  const toggleCollapse = useCallback(() => setCollapsed((v) => !v), []);

  if (tasks.length === 0) return null;

  const completedCount = tasks.filter((t) => t.status === "completed").length;
  const hasInProgress = tasks.some((t) => t.status === "inProgress");
  const allDone = completedCount === tasks.length;

  return (
    <div
      style={{
        marginBottom: 16,
        borderRadius: 8,
        border: "1px solid rgba(59,130,246,0.22)",
        background: "rgba(59,130,246,0.04)",
        padding: "10px 12px",
      }}
      role="region"
      aria-label="Plan"
    >
      {/* Header */}
      <div
        onClick={toggleCollapse}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") toggleCollapse(); }}
        aria-expanded={!collapsed}
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, cursor: "pointer" }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 11l3 3L22 4" />
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
          </svg>
          <span style={{ fontSize: 12, fontWeight: 500, color: "#3b82f6" }}>
            Plan · {tasks.length} 步
          </span>
          {hasInProgress && (
            <span style={{ borderRadius: 4, padding: "0 6px", fontSize: 10, fontWeight: 600, background: "rgba(59,130,246,0.12)", color: "#3b82f6" }}>进行中</span>
          )}
          {allDone && !hasInProgress && (
            <span style={{ borderRadius: 4, padding: "0 6px", fontSize: 10, fontWeight: 600, background: "rgba(34,197,94,0.12)", color: "rgba(34,197,94,0.85)" }}>
              已完成 {completedCount}/{tasks.length}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {onExecute && allDone && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onExecute(); }}
              disabled={isRunning}
              style={{
                borderRadius: 5,
                padding: "3px 10px",
                fontSize: 11,
                fontWeight: 500,
                color: "#fff",
                background: isRunning ? "rgba(59,130,246,0.3)" : "#3b82f6",
                border: "none",
                cursor: isRunning ? "not-allowed" : "pointer",
              }}
            >
              执行计划
            </button>
          )}
          <svg
            width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            style={{ transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)", transition: "transform 0.15s" }}
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </div>
      </div>

      {/* Step list */}
      {!collapsed && (
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          {tasks.map((task) => (
            <div
              key={task.id}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                borderRadius: 4,
                padding: "4px 8px",
                background: task.status === "inProgress" ? "rgba(59,130,246,0.04)" : "transparent",
              }}
            >
              <div style={{ marginTop: 1 }}><StatusIcon status={task.status} /></div>
              <span style={{ fontSize: 12, lineHeight: 1.5, ...stepStyle(task.status) }}>{task.step}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
