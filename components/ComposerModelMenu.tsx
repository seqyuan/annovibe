"use client";

/**
 * Composer model + thinking-level seat.
 *
 * Extracted from ChatInput (which had grown past 2400 lines). All menu state
 * (open, pane, anchor rect) and the outside-click/Esc coordination stay in the
 * parent — this component only renders the trigger, the three panes and the
 * mobile sheet, so behaviour is identical to the inline version.
 */

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { THINKING_LEVEL_DESC, composerLevelsFor, type ComposerThinkingLevel } from "@/lib/thinking-levels";

// 档位定义只在 lib/thinking-levels.ts 维护（与 pi 的 7 档对齐）。
// 这里 re-export 类型，方便调用方继续从本组件取类型；新增档位请改那个文件。
export type { ComposerThinkingLevel };

export interface ComposerModelOption {
  provider: string;
  modelId: string;
  name: string;
  input?: string[];
  /** 模型是否支持推理强度（由 /api/models 透传，缺省时不渲染徽标）。 */
  reasoning?: boolean;
  /** 上下文窗口 token 数，用于显示 `200k` 一类的容量提示。 */
  contextWindow?: number;
}

export interface ComposerModelGroup {
  provider: string;
  options: ComposerModelOption[];
}

export type ComposerMenuPane = "root" | "model" | "effort";
export interface ComposerMenuAnchor { top: number; left: number; width: number }

/**
 * 上下文窗口的显示规则（这里是唯一来源，改之前先读这段）：
 * - `>= 1_000_000`：折成 `M`，最多一位小数，整数不带 `.0`
 *   （1_000_000 → `1M`，1_500_000 → `1.5M`，1_048_576 → `1M`）；
 * - `>= 1000`：折成 `k`，四舍五入到整数（200_000 → `200k`，32_000 → `32k`）；
 * - 其余（含 0 / 负数 / 非整数）：原值字符串。
 *
 * 刻意不跟 `components/TopBarSessionStats.tsx` 的 `formatTokens` 共享：那个函数固定两位
 * 有效数字（`1.0M` / `200k`），状态栏需要精度，菜单里需要短。真要统一请先定一种格式。
 */
function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = Math.round((tokens / 1_000_000) * 10) / 10;
    return `${Number.isInteger(millions) ? millions.toFixed(0) : millions.toFixed(1)}M`;
  }
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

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
  /** 空态引导：跳转「设置 › 模型」。未传入时只显示文案，不渲染按钮。 */
  onOpenModelsSettings?: () => void;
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
  onOpenModelsSettings,
}: ComposerModelMenuProps) {
  // 模型搜索：只在模型较多时出现，pane/open 变化即清空（避免下次打开带着旧过滤）。
  const [modelQuery, setModelQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const panelId = useId();
  useEffect(() => {
    setModelQuery("");
  }, [pane, open]);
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
  const seatGroupTitleStyle: CSSProperties = {
    position: "sticky", top: 0, zIndex: 1, padding: "5px 8px 3px",
    background: "var(--bg-panel)", color: "var(--text-dim)",
    fontSize: 12, lineHeight: "18px", fontWeight: 500,
  };
  const reasoningBadgeStyle: CSSProperties = {
    flex: "0 0 auto", padding: "0 4px", borderRadius: 4, background: "var(--bg-selected)",
    color: "var(--text-muted)", fontSize: 11, lineHeight: "16px",
  };
  const effortLevels = composerLevelsFor(availableThinkingLevels);

  // 模型搜索 + 空态判断：展平后统计，空组不渲染。
  const totalModelCount = groups.reduce((total, group) => total + group.options.length, 0);
  const showModelSearch = totalModelCount > 8;
  const filteredGroups = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    if (!query) return groups;
    return groups
      .map((group) => ({
        provider: group.provider,
        // 故意只匹配模型名与 id，不匹配 provider（与 pi-web 的行为一致）。
        options: group.options.filter((opt) =>
          opt.name.toLowerCase().includes(query) || opt.modelId.toLowerCase().includes(query)),
      }))
      .filter((group) => group.options.length > 0);
  }, [groups, modelQuery]);

  // 焦点策略（刻意选择「搜索优先」，并且只有这一套机制 —— input 上不再写 autoFocus，
  // 否则两套机制会在同一次 commit 后先后抢焦点，autoFocus 永远是死代码）：
  // - 桌面端打开菜单 / 切 pane 时把焦点送进面板，否则 ↓ 落在页面上而不是菜单里；
  // - pane=model 且模型多到出现搜索框时，焦点直接给搜索框：打开菜单的意图十有八九是「找模型」；
  // - 其余情况（推理强度 pane、模型少到没有搜索框）焦点落在第一项，↑↓ 立刻可用；
  // - 移动端是底部抽屉，抢焦点会弹软键盘，一律不抢。
  // 搜索框获得焦点后 ↓ 由面板的 onKeyDown → moveSeatFocus 把焦点送进列表，不会卡在输入框。
  // deps 里不放 modelQuery：每敲一个字都抢焦点会让搜索框只能输入一个字。
  useEffect(() => {
    if (!open || isMobile) return;
    if (pane === "model" && showModelSearch) {
      searchInputRef.current?.focus();
      return;
    }
    const first = panelRef.current?.querySelector<HTMLButtonElement>(
      'button[role="menuitemradio"], button[role="menuitem"]',
    );
    first?.focus();
  }, [open, pane, isMobile, panelRef, showModelSearch]);
  const moveSeatFocus = (offset: number) => {
    const panel = panelRef.current;
    if (!panel) return;
    const items = Array.from(panel.querySelectorAll<HTMLButtonElement>('button[role="menuitem"], button[role="menuitemradio"]'));
    if (items.length === 0) return;
    const active = items.findIndex((el) => el === document.activeElement);
    // 焦点不在菜单项上（例如还在搜索框）：第一下方向键把焦点送进列表 ——
    // ↓ 从第一项开始、↑ 从最后一项开始，符合「往下翻列表」的直觉。
    if (active === -1) {
      items[offset > 0 ? 0 : items.length - 1]?.focus();
      return;
    }
    const next = (active + offset + items.length) % items.length;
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
          {showModelSearch && totalModelCount > 0 && (
            <div style={{ padding: "4px 4px 2px" }}>
              <input
                ref={searchInputRef}
                type="search"
                value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)}
                placeholder="搜索模型"
                aria-label="搜索模型"
                // 刻意不写 autoFocus：焦点由上面的 effect 统一决定（搜索优先），
                // 两套机制叠在一起会互相覆盖，autoFocus 也会变成死代码。
                style={{
                  width: "100%", height: 28, padding: "0 8px", boxSizing: "border-box",
                  border: "1px solid var(--border)", borderRadius: 8,
                  background: "var(--bg)", color: "var(--text)",
                  fontSize: 13, lineHeight: "18px", fontFamily: "inherit", outline: "none",
                }}
              />
            </div>
          )}
          {totalModelCount === 0 ? (
            <div style={{ padding: "10px 8px", display: "flex", flexDirection: "column", gap: 8 }}>
              <span style={{ fontSize: 12, lineHeight: "18px", color: "var(--text-dim)" }}>尚未配置模型</span>
              {onOpenModelsSettings && (
                <button
                  onClick={() => { closeMenu(); onOpenModelsSettings(); }}
                  role="menuitem"
                  style={seatCellStyle}
                  onMouseEnter={cellHover}
                  onMouseLeave={cellLeave}
                >
                  <span style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>打开设置 › 模型</span>
                  {chevronIcon(14, { color: "var(--text-dim)" })}
                </button>
              )}
            </div>
          ) : (
            <>
              {filteredGroups.map((group) => (
                <div key={group.provider}>
                  <div style={seatGroupTitleStyle}>{group.provider}</div>
                  {group.options.map((opt) => {
                    const isActive = opt.modelId === model?.modelId && opt.provider === model?.provider;
                    // 第二行：上下文窗口 + 多模态输入，缺字段的片段不出现（避免空的 " · "）。
                    const metaText = [
                      opt.contextWindow && opt.contextWindow > 0 ? formatContextWindow(opt.contextWindow) : null,
                      opt.input && opt.input.length > 0 ? opt.input.join(" · ") : null,
                    ].filter((part): part is string => !!part).join(" · ");
                    const showMeta = metaText.length > 0 || opt.reasoning === true;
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
                          {showMeta && (
                            <span style={{ display: "flex", alignItems: "center", gap: 5, overflow: "hidden", color: "var(--text-dim)", fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" }}>
                              {metaText && <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{metaText}</span>}
                              {opt.reasoning === true && <span style={reasoningBadgeStyle}>reasoning</span>}
                            </span>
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
              {filteredGroups.length === 0 && (
                <div style={{ padding: "10px 8px", fontSize: 12, lineHeight: "18px", color: "var(--text-dim)" }}>无匹配模型</div>
              )}
            </>
          )}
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
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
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
        <div
          id={panelId}
          ref={panelRef}
          role="dialog"
          aria-label="模型与推理强度"
          style={{ ...mobileSheetStyle, display: "flex", flexDirection: "column" }}
        >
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
          id={panelId}
          ref={panelRef}
          role="menu"
          aria-label="模型与推理等级"
          onKeyDown={(e) => {
            // 搜索框是单行输入：↑↓ 在输入框里没有光标意义，所以一并交给列表移动
            // （← → / Enter 等其它键不在这里拦，留给输入框自己处理）；
            // 焦点还在搜索框时，moveSeatFocus 会把第一下方向键变成「进入列表」。
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            moveSeatFocus(e.key === "ArrowDown" ? 1 : -1);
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
