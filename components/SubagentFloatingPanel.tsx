"use client";

import { useEffect, useState } from "react";
import type { SubagentRun } from "./SubagentPanel";
import type { SubagentDetailBundle, SubagentRunsStatus } from "@/hooks/useSubagentRuns";
import { useSubagentControlBinding } from "@/hooks/useSubagentControl";
import { SubagentPanel } from "./SubagentPanel";

interface Props {
  subagentRuns: SubagentRun[];
  activeSubagentCount: number;
  isMobile: boolean;
  open: boolean;
  onToggle: () => void;
  /** Browsed session id (kept in the shape for the drill-down rows). */
  sessionId?: string | null;
  status?: SubagentRunsStatus;
  detail?: SubagentDetailBundle;
  onOpenDetail?: (runId: string, childIndex: number) => void;
  onCloseDetail?: () => void;
}

/** Floating subagent status button + slide-over list. */
export function SubagentFloatingPanel({
  subagentRuns,
  activeSubagentCount,
  isMobile,
  open,
  onToggle,
  sessionId,
  status,
  detail,
  onOpenDetail,
  onCloseDetail,
}: Props) {
  // The drawer is 250px for the run list, but a drilled-down timeline needs room
  // for a preview plus two chips per row — 560px while a detail row is open.
  const [detailOpen, setDetailOpen] = useState(false);

  // The control plane belongs to `ChatWindow` (it owns the session and the SSE
  // stream); this drawer is rendered by `MessageList`. A context keeps that one
  // value out of `MessageList`'s prop list — same reason as `SessionMediaContext`.
  // `null` = no control plane: the panel then renders zero control buttons, which
  // is exactly the pre-P1 experience.
  const control = useSubagentControlBinding();

  // A drawer that closes (or a session that goes away) must not leave the next
  // open 560px wide with nothing in it.
  useEffect(() => {
    if (!open) setDetailOpen(false);
  }, [open]);

  if (subagentRuns.length === 0) return null;

  return (
    <>
        {subagentRuns.length > 0 && (
          <button
            onClick={onToggle}
            title={open ? "Hide subagent runs" : "Show subagent runs"}
            style={{
              position: "absolute",
              right: isMobile ? 8 : (open ? 260 : 40),
              top: 8,
              minWidth: 28,
              height: 28,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: activeSubagentCount > 0 || subagentRuns.length > 1 ? "0 8px" : 0,
              background: open ? "var(--bg-selected)" : "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              color: open ? "var(--accent)" : "var(--text-dim)",
              cursor: "pointer",
              zIndex: 30,
              fontSize: 12,
              transition: "right 0.2s ease, background 0.12s",
            }}
            onMouseEnter={(e) => { if (!open) e.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(e) => { if (!open) e.currentTarget.style.color = "var(--text-dim)"; }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
            {(activeSubagentCount > 0 || subagentRuns.length > 1) && (
              <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, fontWeight: 700, color: activeSubagentCount > 0 ? "var(--accent)" : "var(--text-dim)" }}>
                {activeSubagentCount > 0 && <span>{activeSubagentCount} active</span>}
                <span>{subagentRuns.length}</span>
              </span>
            )}
          </button>
        )}
        {open && subagentRuns.length > 0 && (
          <div
            data-testid="subagent-drawer"
            style={{
              position: "absolute",
              right: isMobile ? 8 : 48,
              top: 4,
              bottom: 4,
              width: isMobile ? "calc(100vw - 16px)" : (detailOpen ? 560 : 250),
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              boxShadow: "-2px 0 12px rgba(0,0,0,0.08)",
              zIndex: 25,
              overflow: "hidden",
              transition: "width 0.15s ease",
            }}
          >
            <div style={{
              padding: "6px 12px",
              fontSize: 11,
              fontWeight: 600,
              color: "var(--text-dim)",
              borderBottom: "1px solid var(--border)",
              background: "var(--bg-panel)",
              textTransform: "uppercase",
              letterSpacing: "0.05em",
            }}>
              Subagents
            </div>
            <SubagentPanel
              runs={subagentRuns}
              sessionId={sessionId}
              status={status}
              detail={detail}
              control={control ?? undefined}
              onOpenDetail={onOpenDetail}
              onCloseDetail={onCloseDetail}
              onDetailOpenChange={setDetailOpen}
            />
          </div>
        )}
    </>
  );
}
