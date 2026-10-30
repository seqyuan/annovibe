"use client";

import { useEffect, useRef } from "react";
import { buildContextBreakdown } from "@/lib/context-breakdown";
import { formatTokenCount } from "@/lib/format-tokens";

interface ContextUsageLike {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

interface Props {
  contextUsage: ContextUsageLike;
  /** 可选：当前系统提示原文，仅用于字符数粗估。 */
  systemPrompt?: string | null;
  /** 触发按钮的位置（getBoundingClientRect 换算后的视口坐标）。 */
  anchor: { top: number; right: number };
  onClose: () => void;
}

const PANEL_WIDTH = 260;

/** 上下文用量弹出面板：精确 used/window + 字符数粗估分桶。 */
export function ContextBreakdown({
  contextUsage,
  systemPrompt,
  anchor,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const tokensKnown = contextUsage.tokens !== null;

  const breakdown = buildContextBreakdown({
    contextWindow: contextUsage.contextWindow,
    tokens: contextUsage.tokens ?? 0,
    systemPrompt,
  });

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      // 触发按钮自己负责开关，不要在这里先关一次再被 onClick 打开
      if (target instanceof Element && target.closest("[data-context-breakdown-trigger]")) return;
      if (panelRef.current?.contains(target)) return;
      onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [onClose]);

  const pct = breakdown.percent;
  const usedColor = pct > 0.9 ? "#ef4444" : pct > 0.7 ? "rgba(234,179,8,0.95)" : "var(--accent)";
  const pctLabel = `${(pct * 100).toFixed(pct > 0 && pct < 0.1 ? 1 : 0)}%`;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="上下文用量"
      tabIndex={-1}
      style={{
        // fixed 而非 absolute：`.topbar-session-stats` 在移动端有 overflow-x:auto，
        // absolute 会被裁剪；fixed 的包含块是视口，不受祖先 overflow 影响。
        position: "fixed",
        top: anchor.top,
        right: anchor.right,
        zIndex: 60,
        width: PANEL_WIDTH,
        boxSizing: "border-box",
        padding: "10px 12px 9px",
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: 10,
        boxShadow: "0 12px 28px rgba(0, 0, 0, 0.18)",
        color: "var(--text-muted)",
        fontSize: 11,
        lineHeight: 1.5,
        fontVariantNumeric: "tabular-nums",
        outline: "none",
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>上下文用量</span>
        <span style={{ color: "var(--text)", whiteSpace: "nowrap" }}>
          {tokensKnown ? formatTokenCount(breakdown.used) : "—"}
          <span style={{ color: "var(--text-dim)" }}> / {formatTokenCount(breakdown.window)}</span>
        </span>
      </div>

      <div
        aria-hidden="true"
        title={tokensKnown ? `已用 ${pctLabel}` : "用量未知"}
        style={{
          display: "flex",
          height: 6,
          borderRadius: 3,
          overflow: "hidden",
          background: "var(--border)",
          marginBottom: 8,
        }}
      >
        <div style={{ width: `${pct * 100}%`, height: "100%", background: usedColor, transition: "width 0.2s" }} />
        <div style={{ flex: 1, height: "100%", background: "var(--bg-hover)" }} />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        {breakdown.segments.map((segment) => (
          <Row
            key={segment.key}
            label={segment.label}
            estimated={segment.estimated}
            value={formatTokenCount(segment.tokens)}
          />
        ))}
        <Row
          label="剩余"
          value={tokensKnown ? formatTokenCount(breakdown.remaining) : "—"}
          dim
        />
      </div>

      <div style={{ marginTop: 8, paddingTop: 7, borderTop: "1px solid var(--border)", fontSize: 10, color: "var(--text-dim)" }}>
        精确用量来自 pi 的 usage 统计；分桶为字符数粗估
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  estimated = false,
  dim = false,
}: {
  label: string;
  value: string;
  estimated?: boolean;
  dim?: boolean;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <span style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, color: dim ? "var(--text-dim)" : undefined }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
        {estimated && (
          <span
            style={{
              flexShrink: 0,
              padding: "0 4px",
              fontSize: 9,
              lineHeight: "13px",
              color: "var(--text-dim)",
              border: "1px solid var(--border)",
              borderRadius: 4,
            }}
          >
            估算
          </span>
        )}
      </span>
      <span style={{ color: dim ? "var(--text-dim)" : "var(--text)", whiteSpace: "nowrap" }}>{value}</span>
    </div>
  );
}
