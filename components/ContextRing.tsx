"use client";

/**
 * ContextRing — the composer's context-pressure ring, right of the model seat.
 *
 * Placement decision: docs/reviews/2026-12-01-ui-review-and-context-ring.md §7.
 * The ring replaces the old thinking seat; thinking level, context budget,
 * session consumption and compaction all live in its panel
 * (`ContextBreakdown`). The top-bar stats strip is gone — one pressure surface.
 *
 * Two interaction channels (R9), deliberately separated:
 * - hover → PREVIEW: opens after 300ms, closes 400ms after the pointer leaves
 *   (entering the panel cancels the close). Desktop only.
 * - click → PINNED: stays open until Esc / outside click / second click.
 * A single open flag + `pinned` keeps "hover-open then click" from being
 * closed by the hover-leave timer — the bug a naive one-state version ships.
 *
 * The trigger is NEVER disabled while the agent runs (the panel shows live
 * usage during a run); only the controls inside are idle-gated. This is the
 * opposite of the model seat, which disables wholesale — do not copy that.
 *
 * `percent === null` renders track-only + "—" (never a 0% fill): pi has not
 * reported usage, and a 0% arc would claim an empty budget nobody reported.
 * The trigger still renders, because thinking/compaction must stay reachable
 * in a brand-new session.
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  ContextBreakdown,
  type ContextPanelCompact,
  type ContextPanelThinking,
  type ContextUsageLike,
  type SessionStatsLike,
} from "./ContextBreakdown";
import { contextRingPressure, CONTEXT_RING_COLORS, ringDasharray, ringPercentLabel } from "@/lib/context-ring";

const RADIUS = 6.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const HOVER_OPEN_DELAY_MS = 300;
const HOVER_CLOSE_GRACE_MS = 400;

interface Props {
  contextUsage: ContextUsageLike | null;
  sessionStats: SessionStatsLike | null;
  systemPrompt?: string | null;
  thinking?: ContextPanelThinking;
  compact?: ContextPanelCompact;
  isMobile: boolean;
  mobileSheetStyle?: CSSProperties;
  mobileSheetBackdropStyle?: CSSProperties;
}

export function ContextRing({
  contextUsage,
  sessionStats,
  systemPrompt,
  thinking,
  compact,
  isMobile,
  mobileSheetStyle,
  mobileSheetBackdropStyle,
}: Props) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [anchor, setAnchor] = useState({ top: 0, right: 8 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
    if (closeTimerRef.current) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const measureAnchor = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchor({ top: rect.top, right: Math.max(8, window.innerWidth - rect.right) });
    }
  }, []);

  const openPreview = useCallback(() => {
    measureAnchor();
    setPinned(false);
    setOpen(true);
  }, [measureAnchor]);

  const close = useCallback(() => {
    clearTimers();
    setOpen(false);
    setPinned(false);
  }, [clearTimers]);

  const handleClick = useCallback(() => {
    clearTimers();
    if (open && pinned) {
      close();
      return;
    }
    // Closed → open pinned; hover-preview → promote to pinned.
    measureAnchor();
    setPinned(true);
    setOpen(true);
  }, [open, pinned, clearTimers, close, measureAnchor]);

  const handleTriggerEnter = useCallback(() => {
    if (isMobile) return;
    if (open) {
      // Re-entering the trigger inside the close grace must cancel the close,
      // exactly like entering the panel does. Returning early here left the
      // armed timer running: it fired 400ms later and closed the panel while
      // the pointer sat ON the trigger — and `mouseenter` does not fire again,
      // so the only way back was to leave and re-enter. Measured by replaying
      // these callbacks: arm open → preview → arm close → close fires, open=false.
      if (closeTimerRef.current) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
      return;
    }
    clearTimers();
    openTimerRef.current = setTimeout(openPreview, HOVER_OPEN_DELAY_MS);
  }, [isMobile, open, clearTimers, openPreview]);

  const scheduleHoverClose = useCallback(() => {
    if (isMobile || pinned) return;
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      setOpen(false);
      closeTimerRef.current = null;
    }, HOVER_CLOSE_GRACE_MS);
  }, [isMobile, pinned]);

  const handleTriggerLeave = useCallback(() => {
    if (openTimerRef.current) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
    if (open) scheduleHoverClose();
  }, [open, scheduleHoverClose]);

  const handlePanelEnter = useCallback(() => {
    if (closeTimerRef.current) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
  }, []);

  const percent = contextUsage?.percent ?? null;
  const pressure = contextRingPressure(percent);
  const fill = CONTEXT_RING_COLORS[pressure];
  const label = ringPercentLabel(percent);

  const tooltipParts: string[] = [];
  const t = sessionStats?.tokens;
  if (t) {
    tooltipParts.push(`in: ${t.input.toLocaleString()}`, `out: ${t.output.toLocaleString()}`, `cache read: ${t.cacheRead.toLocaleString()}`);
  }
  if (contextUsage?.contextWindow) {
    tooltipParts.push(`context: ${percent !== null ? percent.toFixed(1) + "%" : "unknown"} of ${contextUsage.contextWindow.toLocaleString()}`);
  }
  tooltipParts.push("点击查看上下文 / 推理强度 / 压缩");

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-context-ring-trigger="1"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`上下文用量 ${label}，查看详情`}
        title={tooltipParts.join("  |  ")}
        onClick={handleClick}
        onMouseEnter={handleTriggerEnter}
        onMouseLeave={handleTriggerLeave}
        style={{
          display: "flex", alignItems: "center", gap: 5,
          flexShrink: 0,
          height: isMobile ? 32 : 28,
          padding: isMobile ? "0 6px" : "0 7px",
          border: "1px solid var(--border)",
          borderRadius: 14,
          background: open ? "var(--bg-hover)" : "var(--bg-panel)",
          color: "var(--text-muted)",
          fontSize: 11,
          fontVariantNumeric: "tabular-nums",
          cursor: "pointer",
          transition: "background 0.12s",
        }}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" style={{ flexShrink: 0 }}>
          <circle cx="8" cy="8" r={RADIUS} fill="none" stroke="var(--border)" strokeWidth="2" />
          <circle
            cx="8" cy="8" r={RADIUS} fill="none"
            stroke={fill} strokeWidth="2" strokeLinecap="round"
            strokeDasharray={ringDasharray(percent, CIRCUMFERENCE)}
            transform="rotate(-90 8 8)"
            style={{ transition: "stroke-dasharray 0.2s ease, stroke 0.2s ease" }}
          />
        </svg>
        <span style={{ color: percent !== null && pressure !== "normal" ? fill : undefined }}>{label}</span>
      </button>
      {open && (
        <ContextBreakdown
          contextUsage={contextUsage}
          systemPrompt={systemPrompt}
          sessionStats={sessionStats}
          thinking={thinking}
          compact={compact}
          anchor={anchor}
          isMobile={isMobile}
          mobileSheetStyle={mobileSheetStyle}
          mobileSheetBackdropStyle={mobileSheetBackdropStyle}
          onPanelEnter={handlePanelEnter}
          onPanelLeave={scheduleHoverClose}
          onClose={close}
        />
      )}
    </>
  );
}
