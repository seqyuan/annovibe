"use client";

import { useEffect, useState } from "react";
import type { AgentPhase } from "@/hooks/useAgentSession";

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

/** Time-phased comfort labels for the pre-first-token gap */
function WaitPhaseLabel({ startedAt }: { startedAt: number | null }) {
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    setPhase(0);
    const t1 = setTimeout(() => setPhase(1), 5000);
    const t2 = setTimeout(() => setPhase(2), 15000);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [startedAt]);

  const labels = ["Generating…", "Waiting for response…", "Still working…"];
  return (
    <span style={{ fontSize: 13, color: "var(--text-muted)", animation: "pulse 1.5s ease-in-out infinite" }}>
      {labels[phase]}
    </span>
  );
}

function phaseStatusLabel(phase: AgentPhase | null, statusText: string | null): string {
  if (statusText) return statusText;
  if (phase?.kind === "running_tools") {
    const names = phase.tools.map((t) => t.name);
    if (names.length === 0) return "Running tool…";
    if (names.length === 1) return `Running ${names[0]}…`;
    return `Running ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` (+${names.length - 2})` : ""}…`;
  }
  if (phase?.kind === "waiting_model") return "Waiting for model…";
  return "Working…";
}

export interface StreamingStatusBarProps {
  agentPhase: AgentPhase | null;
  startedAt: number | null;
  statusText?: string | null;
  hasContent?: boolean;
  reconnectCount?: number;
  lastSyncReason?: string | null;
}

export function StreamingStatusBar({
  agentPhase,
  startedAt,
  statusText = null,
  hasContent = false,
  reconnectCount = 0,
  lastSyncReason = null,
}: StreamingStatusBarProps) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!startedAt) {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  const label = phaseStatusLabel(agentPhase, statusText);
  const toolElapsedMatch = statusText?.match(/\((\d+)s\)/);
  const toolElapsed = toolElapsedMatch ? parseInt(toolElapsedMatch[1], 10) : 0;
  const showWaitPhase = !hasContent && !statusText && agentPhase?.kind === "waiting_model";

  const debugParts = [
    reconnectCount > 0 ? `reconnect ×${reconnectCount}` : null,
    lastSyncReason ? `sync: ${lastSyncReason}` : null,
  ].filter((part): part is string => !!part);

  const badgeBg = agentPhase?.kind === "running_tools"
    ? "rgba(245,158,11,0.12)"
    : agentPhase?.kind === "waiting_model"
      ? "rgba(37,99,235,0.12)"
      : "rgba(148,163,184,0.1)";
  const badgeColor = agentPhase?.kind === "running_tools"
    ? "#d97706"
    : agentPhase?.kind === "waiting_model"
      ? "var(--accent)"
      : "var(--text-dim)";

  return (
    <div
      style={{
        marginBottom: 8,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "4px 12px",
        padding: "6px 12px",
        borderRadius: 8,
        border: "1px solid var(--border)",
        background: "var(--bg-panel)",
        fontSize: 12,
        color: "var(--text-muted)",
      }}
      role="status"
      aria-live="polite"
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
        <span style={{
          flexShrink: 0,
          borderRadius: 4,
          padding: "1px 6px",
          fontSize: 10,
          fontWeight: 600,
          background: badgeBg,
          color: badgeColor,
        }}>
          {agentPhase?.kind === "running_tools" ? "运行工具" : agentPhase?.kind === "waiting_model" ? "等待模型" : "工作中"}
        </span>
        {showWaitPhase ? (
          <WaitPhaseLabel startedAt={startedAt} />
        ) : (
          <span style={{ fontSize: 13, color: "var(--text)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {label}
          </span>
        )}
      </div>
      {startedAt && (
        <span style={{ flexShrink: 0, fontSize: 11, fontWeight: 500, color: "var(--accent)", fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
          {formatElapsed(elapsed)}
        </span>
      )}
      {toolElapsed >= 60 && (
        <span style={{ flexShrink: 0, fontSize: 11, color: toolElapsed >= 90 ? "#f87171" : "#f59e0b" }}>
          {toolElapsed >= 90 ? "Running longer than usual" : "Taking a while"}
        </span>
      )}
      {debugParts.length > 0 && (
        <span style={{ flexShrink: 0, fontSize: 10, opacity: 0.6 }}>{debugParts.join(" · ")}</span>
      )}
    </div>
  );
}
