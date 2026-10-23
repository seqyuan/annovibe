"use client";

import { useEffect, useState } from "react";
import type { AgentPhase } from "@/hooks/useAgentSession";

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

function phaseLabel(phase: AgentPhase | null): string {
  if (phase?.kind === "running_tools") {
    const names = phase.tools.map((t) => t.args ?? t.name);
    if (names.length === 0) return "Running tool…";
    if (names.length === 1) {
      const progress = phase.tools[0]?.progress;
      if (progress) {
        const trimmed = progress.length > 90 ? `…${progress.slice(-87)}` : progress;
        return `Running ${names[0]}: ${trimmed}`;
      }
      return `Running ${names[0]}…`;
    }
    return `Running ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` (+${names.length - 2})` : ""}…`;
  }
  if (phase?.kind === "waiting_model") return "Waiting for model…";
  return "Working…";
}

export interface StreamingStatusBarProps {
  agentPhase: AgentPhase | null;
  startedAt: number | null;
  queuedCount?: number;
  onClearQueue?: () => void;
}

export function StreamingStatusBar({
  agentPhase,
  startedAt,
  queuedCount = 0,
  onClearQueue,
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

  return (
    <div className="py-2 text-[13px] text-text-muted">
      <span className="animate-[pulse_1.5s_infinite]">
        {phaseLabel(agentPhase)}&nbsp;&nbsp;{formatElapsed(elapsed)}
      </span>
      {queuedCount > 0 && (
        <span style={{ marginLeft: 10, color: "var(--text-dim)", fontSize: 11.5 }}>
          · {queuedCount} queued
          {onClearQueue && (
            <button
              type="button"
              onClick={onClearQueue}
              style={{
                marginLeft: 6,
                padding: "1px 6px",
                fontSize: 10.5,
                color: "var(--text-muted)",
                background: "none",
                border: "1px solid var(--border)",
                borderRadius: 4,
                cursor: "pointer",
              }}
            >
              Clear
            </button>
          )}
        </span>
      )}
    </div>
  );
}
