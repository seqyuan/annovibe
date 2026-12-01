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
  type ContextPanelBudget,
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

/**
 * Where the panel hangs. `viewportHeight` travels with the rect because the
 * upward offset is derived from both — see the follow effect below.
 */
export interface RingAnchor {
  top: number;
  right: number;
  viewportHeight: number;
}

interface Props {
  contextUsage: ContextUsageLike | null;
  sessionStats: SessionStatsLike | null;
  systemPrompt?: string | null;
  thinking?: ContextPanelThinking;
  compact?: ContextPanelCompact;
  budget?: ContextPanelBudget;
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
  budget,
  isMobile,
  mobileSheetStyle,
  mobileSheetBackdropStyle,
}: Props) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [anchor, setAnchor] = useState<RingAnchor>({ top: 0, right: 8, viewportHeight: 0 });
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
      setAnchor({
        top: rect.top,
        right: Math.max(8, window.innerWidth - rect.right),
        // Measured together with the rect: the panel's upward offset is
        // `viewportHeight - top`, so a stale height misplaces it just as much
        // as a stale top (mobile URL-bar collapse changes one, not the other).
        viewportHeight: window.visualViewport?.height ?? window.innerHeight,
      });
    }
  }, []);

  /**
   * Keep the panel glued to the trigger for as long as it is open.
   *
   * Measuring only at open time left the panel behind when the composer grew
   * (multi-line input / an attachment chip) or the window resized. A
   * `ResizeObserver` on the trigger does NOT fix that: it observes the box's
   * **size**, and the trigger's own 28px box never changes — only its position
   * does. Same for the toolbar. Rather than guess which ancestor to observe,
   * re-measure per frame while open and commit only on an actual change: one
   * `getBoundingClientRect` per frame, only while a panel is on screen, and it
   * covers every cause (resize, scroll, composer growth, font load, animation).
   */
  useEffect(() => {
    if (!open || isMobile) return;
    let frame = 0;
    const tick = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect) {
        const next: RingAnchor = {
          top: rect.top,
          right: Math.max(8, window.innerWidth - rect.right),
          viewportHeight: window.visualViewport?.height ?? window.innerHeight,
        };
        setAnchor((prev) => (
          prev.top === next.top && prev.right === next.right && prev.viewportHeight === next.viewportHeight
            ? prev
            : next
        ));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [open, isMobile]);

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
          budget={budget}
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
