"use client";

/**
 * Mobile composer overflow menu ("More"): model / thinking / tools / memory.
 *
 * Extracted from ChatInput. The parent keeps the open state (so its
 * outside-click handler can close it) and passes one callback per entry, which
 * is responsible for closing the other menus.
 */

import type { CSSProperties, RefObject } from "react";

export interface ComposerOverflowMenuProps {
  open: boolean;
  triggerRef: RefObject<HTMLDivElement | null>;
  sheetStyle: CSSProperties;
  cardButtonStyle: CSSProperties;
  iconColor: string;
  canSelectModel: boolean;
  canAdjustThinking: boolean;
  canAdjustTools: boolean;
  canAdjustMemory: boolean;
  mobileModelSummary: string;
  thinkingLabel: string;
  mobileToolSummary: string;
  displayMemoryLabel: string;
  memoryEnabled: boolean;
  onToggle: () => void;
  onOpenModel: (pane: "root" | "effort") => void;
  onOpenTools: () => void;
  onOpenMemory: () => void;
}

export function ComposerOverflowMenu({
  open,
  triggerRef,
  sheetStyle,
  cardButtonStyle,
  iconColor,
  canSelectModel,
  canAdjustThinking,
  canAdjustTools,
  canAdjustMemory,
  mobileModelSummary,
  thinkingLabel,
  mobileToolSummary,
  displayMemoryLabel,
  memoryEnabled,
  onToggle,
  onOpenModel,
  onOpenTools,
  onOpenMemory,
}: ComposerOverflowMenuProps) {
  return (
<div ref={triggerRef} style={{ position: "relative", flexShrink: 0 }}>
  <button
    onClick={() => onToggle()}
    title="更多设置"
    style={{
      display: "flex", alignItems: "center", justifyContent: "center",
      width: 28, height: 28, padding: 0,
      background: open ? "var(--bg-hover)" : "none",
      border: "none",
      borderRadius: 8,
      color: iconColor,
      cursor: "pointer",
      transition: "background 0.12s, color 0.12s",
    }}
    onMouseEnter={(e) => {
      e.currentTarget.style.background = "var(--bg-hover)";
      e.currentTarget.style.color = "var(--text)";
    }}
    onMouseLeave={(e) => {
      e.currentTarget.style.background = open ? "var(--bg-hover)" : "none";
      e.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)";
    }}
  >
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="19" cy="12" r="1.5" />
    </svg>
  </button>
  {open && (
    <div
      style={{
        ...sheetStyle,
        zIndex: 510,
        padding: "6px",
        display: "flex",
        flexDirection: "column",
        gap: 4,
      }}
    >
      <div style={{ padding: "4px 6px 2px", fontSize: 10, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>More</div>
      <div style={{ fontSize: 11, color: "var(--text-dim)", padding: "0 6px 4px" }}>模型、推理、工具等设置已收进这里。</div>
      <div style={{ display: "grid", gap: 4 }}>
        {canSelectModel && (
          <button
            onClick={() => onOpenModel("root")}
            style={cardButtonStyle}
          >
            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Model</div>
            <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2, wordBreak: "break-word", lineHeight: 1.35 }}>{mobileModelSummary}</div>
          </button>
        )}
        {canAdjustThinking && (
          <button
            onClick={() => onOpenModel("effort")}
            style={cardButtonStyle}
          >
            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Thinking</div>
            <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{thinkingLabel}</div>
          </button>
        )}
        {canAdjustTools && (
          <button
            onClick={onOpenTools}
            style={cardButtonStyle}
          >
            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Tools</div>
            <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{mobileToolSummary}</div>
          </button>
        )}
        {canAdjustMemory && (
          <button
            onClick={onOpenMemory}
            style={cardButtonStyle}
          >
            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Memory</div>
            <div style={{ fontSize: 12, color: memoryEnabled ? "var(--accent)" : "var(--text)", marginTop: 2 }}>{displayMemoryLabel}</div>
          </button>
        )}
      </div>
    </div>
  )}
</div>
  );
}
