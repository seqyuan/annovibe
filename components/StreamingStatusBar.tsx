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
    if (names.length === 1) return `Running ${names[0]}…`;
    return `Running ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` (+${names.length - 2})` : ""}…`;
  }
  if (phase?.kind === "waiting_model") return "Waiting for model…";
  return "Working…";
}

export interface StreamingStatusBarProps {
  agentPhase: AgentPhase | null;
  startedAt: number | null;
}

export function StreamingStatusBar({
  agentPhase,
  startedAt,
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
    </div>
  );
}
