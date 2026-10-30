"use client";

import { useCallback, useRef, useState } from "react";
import { ContextBreakdown } from "./ContextBreakdown";
import { formatTokenCount } from "@/lib/format-tokens";

interface SessionStats {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

interface ContextUsage {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

interface Props {
  sessionStats: SessionStats | null;
  contextUsage: ContextUsage | null;
  /** 可选：当前系统提示原文，仅用于字符数粗估分桶（无来源时面板只显示精确 used/remaining）。 */
  systemPrompt?: string | null;
}

/** Token + context-window readout in the top bar (right-aligned). */
export function TopBarSessionStats({ sessionStats, contextUsage, systemPrompt }: Props) {
  const t = sessionStats?.tokens;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ top: 0, right: 8 });

  const hasContextWindow = Boolean(contextUsage?.contextWindow);

  const closePanel = useCallback(() => setOpen(false), []);

  const togglePanel = useCallback(() => {
    if (open) {
      setOpen(false);
      return;
    }
    // 没有 contextWindow 就没有面板可展开：此时 setOpen(true) 只会把按钮切成高亮却什么都不弹
    // （`open && contextUsage && hasContextWindow` 才渲染面板），属于哑状态，直接不开。
    if (!hasContextWindow) return;
    // 打开前量一次按钮位置：面板是 fixed 定位，锚点用视口坐标
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchor({ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) });
    }
    setOpen(true);
  }, [hasContextWindow, open]);

  let ctxColor = "var(--text-muted)";
  let ctxStr: string | null = null;
  if (contextUsage?.contextWindow) {
    const pct = contextUsage.percent;
    if (pct !== null && pct > 90) ctxColor = "#ef4444";
    else if (pct !== null && pct > 70) ctxColor = "rgba(234,179,8,0.95)";
    ctxStr = pct !== null
      ? `${pct.toFixed(0)}% / ${formatTokenCount(contextUsage.contextWindow)}`
      : `? / ${formatTokenCount(contextUsage.contextWindow)}`;
  }

  const tooltipParts: string[] = [];
  if (t) {
    tooltipParts.push(`in: ${t.input.toLocaleString()}`);
    tooltipParts.push(`out: ${t.output.toLocaleString()}`);
    tooltipParts.push(`cache read: ${t.cacheRead.toLocaleString()}`);
    tooltipParts.push(`cache write: ${t.cacheWrite.toLocaleString()}`);
  }
  if (contextUsage?.contextWindow) {
    const pct = contextUsage.percent;
    tooltipParts.push(`context: ${pct !== null ? pct.toFixed(1) + "%" : "unknown"} of ${contextUsage.contextWindow.toLocaleString()} tokens`);
    tooltipParts.push("点击查看上下文用量明细");
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="topbar-session-stats"
        data-context-breakdown-trigger={hasContextWindow ? "1" : undefined}
        aria-haspopup={hasContextWindow ? "dialog" : undefined}
        aria-expanded={hasContextWindow ? open : undefined}
        aria-label={hasContextWindow ? (open ? "收起上下文用量明细" : "展开上下文用量明细") : undefined}
        onClick={togglePanel}
        title={tooltipParts.join("  |  ")}
        style={{
          display: "flex", alignItems: "center", gap: 10,
          padding: "0 8px",
          height: 28,
          border: "1px solid var(--border)",
          borderRadius: 7,
          background: open ? "var(--bg-hover)" : "var(--bg-panel)",
          fontSize: 11, color: "var(--text-muted)",
          whiteSpace: "nowrap", cursor: hasContextWindow ? "pointer" : "default",
          fontVariantNumeric: "tabular-nums",
          fontFamily: "inherit",
          transition: "background 0.12s",
        }}
      >
        {t && t.input > 0 && (
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="5" y1="8.5" x2="5" y2="1.5" /><polyline points="2 4 5 1.5 8 4" />
            </svg>
            {formatTokenCount(t.input)}
          </span>
        )}
        {t && t.output > 0 && (
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="5" y1="1.5" x2="5" y2="8.5" /><polyline points="2 6 5 8.5 8 6" />
            </svg>
            {formatTokenCount(t.output)}
          </span>
        )}
        {t && t.cacheRead > 0 && (
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8.5 5a3.5 3.5 0 1 1-1-2.45" /><polyline points="6.5 1.5 8.5 2.5 7.5 4.5" />
            </svg>
            {formatTokenCount(t.cacheRead)}
          </span>
        )}
        {ctxStr && (
          <span style={{ display: "flex", alignItems: "center", gap: 4, color: ctxColor }}>
            <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M1 9 L1 5 Q1 1 5 1 Q9 1 9 5 L9 9" /><line x1="1" y1="9" x2="9" y2="9" />
            </svg>
            {ctxStr}
          </span>
        )}
      </button>
      {open && contextUsage && hasContextWindow && (
        <ContextBreakdown
          contextUsage={contextUsage}
          systemPrompt={systemPrompt}
          anchor={anchor}
          onClose={closePanel}
        />
      )}
    </>
  );
}
