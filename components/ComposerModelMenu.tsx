"use client";

/**
 * Composer model + thinking-level seat.
 *
 * Extracted from ChatInput (which had grown past 2400 lines). All menu state
 * (open, pane, anchor rect) and the outside-click/Esc coordination stay in the
 * parent — this component only renders the trigger, the three panes and the
 * mobile sheet, so behaviour is identical to the inline version.
 */

import type { CSSProperties, RefObject } from "react";

export const THINKING_LEVELS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh"] as const;
export type ComposerThinkingLevel = typeof THINKING_LEVELS[number];

export const THINKING_LEVEL_DESC: Record<ComposerThinkingLevel, string> = {
  auto: "沿用 pi 默认设置",
  off: "关闭推理",
  minimal: "最少推理",
  low: "低强度推理",
  medium: "中等推理",
  high: "高强度推理",
  xhigh: "最高强度推理",
};

export interface ComposerModelOption {
  provider: string;
  modelId: string;
  name: string;
  input?: string[];
}

export interface ComposerModelGroup {
  provider: string;
  options: ComposerModelOption[];
}

export type ComposerMenuPane = "root" | "model" | "effort";
export interface ComposerMenuAnchor { top: number; left: number; width: number }

export interface ComposerModelMenuProps {
  /** Outer wrapper (used by the parent's outside-click check). */
  triggerRef: RefObject<HTMLDivElement | null>;
  /** The floating panel (used for focus movement + outside-click check). */
  panelRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  pane: ComposerMenuPane;
  anchorRect: ComposerMenuAnchor | null;
  isMobile: boolean;
  isStreaming: boolean;
  mobileCompactButtonSize: number | string;
  mobileCompactButtonPadding: string;
  mobileSheetStyle: CSSProperties;
  currentName: string | null;
  mobileModelSummary: string;
  groups: ComposerModelGroup[];
  model: { provider: string; modelId: string } | null | undefined;
  canAdjustThinking: boolean;
  thinkingLabel: string;
  thinkingLevel: ComposerThinkingLevel | undefined;
  thinkingLevelMap?: Record<string, string | null> | null;
  availableThinkingLevels?: string[] | null;
  /** Trigger click: parent closes the other menus, stores the anchor and toggles. */
  onToggle: (anchor: ComposerMenuAnchor | null) => void;
  onClose: () => void;
  onPaneChange: (pane: ComposerMenuPane) => void;
  onModelChange?: (provider: string, modelId: string) => void;
  onThinkingLevelChange?: (level: ComposerThinkingLevel) => void;
}

export function ComposerModelMenu({
  triggerRef,
  panelRef,
  open,
  pane,
  anchorRect,
  isMobile,
  isStreaming,
  mobileCompactButtonSize,
  mobileCompactButtonPadding,
  mobileSheetStyle,
  currentName,
  mobileModelSummary,
  groups,
  model,
  canAdjustThinking,
  thinkingLabel,
  thinkingLevel,
  thinkingLevelMap,
  availableThinkingLevels,
  onToggle,
  onClose,
  onPaneChange,
  onModelChange,
  onThinkingLevelChange,
}: ComposerModelMenuProps) {
  const checkIcon = (size: number) => (
    <svg width={size} height={size} viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
  );
  const chevronIcon = (size: number, extra?: CSSProperties) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0, ...extra }}><path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );

  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    // Desktop anchors the fixed-position panel to the trigger; mobile uses a sheet.
    const rect = isMobile ? null : (() => {
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
      return { top: box.top, left: box.left, width: box.width };
    })();
    onToggle(rect);
  };
  const closeMenu = () => onClose();

  const cellHover = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = "var(--bg-hover)"; };
  const cellLeave = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = "transparent"; };
  const seatCellStyle: React.CSSProperties = {
    display: "flex", alignItems: "center", gap: 8, width: "100%", height: 40, padding: "0 10px",
    border: "none", borderRadius: 10, background: "transparent", color: "var(--text)",
    fontSize: 14, lineHeight: "22px", cursor: "pointer", textAlign: "left", fontFamily: "inherit",
  };
  const seatOptionStyle: React.CSSProperties = {
    display: "flex", alignItems: "center", gap: 8, width: "100%", minHeight: 38, padding: "6px 8px",
    border: "none", borderRadius: 10, background: "transparent", color: "var(--text)",
    textAlign: "left", cursor: "pointer", fontFamily: "inherit",
  };
  const seatGroupTitleStyle: React.CSSProperties = {
    position: "sticky", top: 0, zIndex: 1, padding: "5px 8px 3px",
    background: "var(--bg-panel)", color: "var(--text-dim)",
    fontSize: 12, lineHeight: "18px", fontWeight: 500,
  };
  const effortLevels = THINKING_LEVELS.filter((level) => {
    if (!availableThinkingLevels) return true;
    if (level === "auto") return true;
    return availableThinkingLevels.includes(level);
  });
  const moveSeatFocus = (offset: number) => {
    const panel = panelRef.current;
    if (!panel) return;
    const items = Array.from(panel.querySelectorAll<HTMLButtonElement>('button[role="menuitem"], button[role="menuitemradio"]'));
    if (items.length === 0) return;
    const active = items.findIndex((el) => el === document.activeElement);
    const next = (Math.max(active, 0) + offset + items.length) % items.length;
    items[next]?.focus();
  };

  const panes = (
    <>
      {pane === "root" && (
        <>
          <button
            onClick={() => onPaneChange("model")}
            role="menuitem"
            style={seatCellStyle}
            onMouseEnter={cellHover}
            onMouseLeave={cellLeave}
          >
            <span style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>模型</span>
            <span style={{ flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 13 }}>{mobileModelSummary}</span>
            {chevronIcon(14, { color: "var(--text-dim)" })}
          </button>
          {canAdjustThinking && currentName && (
            <button
              onClick={() => onPaneChange("effort")}
              role="menuitem"
              style={seatCellStyle}
              onMouseEnter={cellHover}
              onMouseLeave={cellLeave}
            >
              <span style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>推理强度</span>
              <span style={{ flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 13 }}>{thinkingLabel}</span>
              {chevronIcon(14, { color: "var(--text-dim)" })}
            </button>
          )}
        </>
      )}
      {pane === "model" && (
        <div style={{ minHeight: 0, overflowY: "auto" }}>
          {groups.map((group) => (
            <div key={group.provider}>
              <div style={seatGroupTitleStyle}>{group.provider}</div>
              {group.options.map((opt) => {
                const isActive = opt.modelId === model?.modelId && opt.provider === model?.provider;
                const capabilities = opt.input && opt.input.length > 0 ? opt.input.join(" · ") : undefined;
                return (
                  <button
                    key={`${opt.provider}:${opt.modelId}`}
                    onClick={() => { closeMenu(); if (!isActive) onModelChange!(opt.provider, opt.modelId); }}
                    role="menuitemradio"
                    aria-checked={isActive}
                    style={seatOptionStyle}
                    onMouseEnter={cellHover}
                    onMouseLeave={cellLeave}
                  >
                    <span style={{ display: "flex", flex: 1, flexDirection: "column", minWidth: 0 }}>
                      <span style={{ overflow: "hidden", color: "inherit", fontSize: 14, lineHeight: "20px", fontWeight: 500, textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{opt.name}</span>
                      {capabilities !== undefined && (
                        <span style={{ overflow: "hidden", color: "var(--text-dim)", fontSize: 12, lineHeight: "18px", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{capabilities}</span>
                      )}
                    </span>
                    <span style={{ display: "grid", placeItems: "center", flex: "0 0 18px", color: "var(--text)" }}>
                      {isActive ? checkIcon(14) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {pane === "effort" && canAdjustThinking && (
        <div style={{ minHeight: 0, overflowY: "auto" }}>
          {effortLevels.map((level) => {
            const isActive = (thinkingLevel ?? "auto") === level;
            const mappedValue = level !== "auto" ? thinkingLevelMap?.[level] : undefined;
            const displayLabel = level === "auto"
              ? "Default"
              : mappedValue != null && mappedValue !== level ? mappedValue : level;
            const showOriginal = level !== "auto" && mappedValue != null && mappedValue !== level;
            return (
              <button
                key={level}
                onClick={() => { closeMenu(); if (!isActive) onThinkingLevelChange?.(level); }}
                role="menuitemradio"
                aria-checked={isActive}
                style={seatOptionStyle}
                onMouseEnter={cellHover}
                onMouseLeave={cellLeave}
              >
                <span style={{ display: "flex", flex: 1, flexDirection: "column", minWidth: 0 }}>
                  <span style={{ overflow: "hidden", color: "inherit", fontSize: 14, lineHeight: "20px", fontWeight: 500, textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {displayLabel}
                    {showOriginal && <span style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", marginLeft: 5 }}>({level})</span>}
                  </span>
                  <span style={{ overflow: "hidden", color: "var(--text-dim)", fontSize: 12, lineHeight: "18px", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{THINKING_LEVEL_DESC[level]}</span>
                </span>
                <span style={{ display: "grid", placeItems: "center", flex: "0 0 18px", color: "var(--text)" }}>
                  {isActive ? checkIcon(14) : null}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );

  const vw = typeof window !== "undefined" ? (window.visualViewport?.width ?? window.innerWidth) : 0;
  const vh = typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 0;
  const bottom = anchorRect ? vh - anchorRect.top + 6 : 0;
  const maxH = anchorRect ? Math.max(120, Math.min(anchorRect.top - 8, vh * 0.6)) : 240;
  const menuRight = anchorRect ? Math.max(8, vw - (anchorRect.left + anchorRect.width)) : 0;

  return (
    <div ref={triggerRef} style={{ position: "relative", flex: isMobile ? "1 1 160px" : undefined, minWidth: 0 }}>
      <button
        onClick={openMenu}
        disabled={isStreaming}
        title="选择模型与推理强度"
        style={{
          display: "flex", alignItems: "center", gap: 4,
          height: isMobile ? mobileCompactButtonSize : 28,
          padding: isMobile ? mobileCompactButtonPadding : "0 4px 0 8px",
          width: isMobile ? "100%" : undefined,
          maxWidth: isMobile ? "100%" : 220,
          overflow: "hidden",
          background: open ? "var(--bg-hover)" : "transparent",
          border: "none",
          borderRadius: 24,
          color: "var(--text-muted)",
          cursor: isStreaming ? "not-allowed" : "pointer",
          fontSize: isMobile ? 11 : 13,
          lineHeight: isMobile ? undefined : "20px",
          fontWeight: isMobile ? undefined : 500,
          opacity: isStreaming ? 0.5 : 1,
          transition: "background 0.12s, color 0.12s",
        }}
        onMouseEnter={(e) => {
          if (isStreaming) return;
          e.currentTarget.style.background = "var(--bg-hover)";
          e.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = open ? "var(--bg-hover)" : "transparent";
          e.currentTarget.style.color = "var(--text-muted)";
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{currentName ?? "Select model"}</span>
        {canAdjustThinking && currentName && (
          <span style={{ flex: "0 0 auto", color: "var(--text-dim)" }}>{thinkingLabel}</span>
        )}
        <svg
          width="12" height="12" viewBox="0 0 12 12" fill="none" style={{ flex: "0 0 auto", color: "var(--text-dim)", transform: open ? "rotate(180deg)" : "none", transition: "transform 120ms ease" }}
        >
          <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (isMobile ? (
        <div ref={panelRef} style={{ ...mobileSheetStyle, display: "flex", flexDirection: "column" }}>
          <div style={{ padding: "8px 12px 6px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {pane !== "root" && (
                <button
                  onClick={() => onPaneChange("root")}
                  aria-label="返回"
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 24, height: 24, padding: 0, flexShrink: 0,
                    background: "none", border: "none", borderRadius: 6, color: "var(--text-muted)",
                    cursor: "pointer",
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M15 6l-6 6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
              )}
              <div style={{ fontSize: 10, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>
                {pane === "model" ? "Models" : pane === "effort" ? "推理强度" : "模型"}
              </div>
            </div>
            <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{pane === "effort" ? thinkingLabel : mobileModelSummary}</div>
          </div>
          {panes}
        </div>
      ) : anchorRect && (
        <div
          ref={panelRef}
          role="menu"
          aria-label="模型与推理等级"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              moveSeatFocus(e.key === "ArrowDown" ? 1 : -1);
            }
          }}
          style={{
            position: "fixed", bottom, right: menuRight,
            zIndex: 500, background: "var(--bg-panel)", border: "1px solid var(--border)",
            borderRadius: 12, boxShadow: "0 12px 28px -10px rgba(0,0,0,0.28)",
            width: "min(240px, calc(100vw - 32px))", maxHeight: maxH,
            overflow: "hidden", display: "flex", flexDirection: "column", padding: 4,
          }}
        >
          {panes}
        </div>
      ))}
    </div>
  );
}
