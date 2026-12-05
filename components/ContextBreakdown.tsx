"use client";

/**
 * Context panel — the ring's detail drawer (coder-style layout).
 *
 * Rebuilt from the old top-bar `ContextBreakdown` (which only knew context
 * usage). It now carries, top to bottom:
 *   ① context occupancy (percent + segment bar + estimated buckets)
 *   ② thinking level (single entry — the composer seat no longer shows it)
 *   ③ context budget (read-only "follow model" until session overrides land)
 *   ④ session token consumption (in / out / cache)
 *   ⑤ the compaction action, with its cost stated BEFORE the click
 *
 * Anchoring: the trigger lives in the composer (viewport bottom), so the
 * desktop panel opens UPWARD (`bottom = vh - trigger.top + 6`); mobile uses
 * the composer's bottom-sheet styles. `role="dialog"` + focus + Escape +
 * outside-click are kept from the old panel — they were the one dialog in
 * this codebase that did a11y right.
 */

import { useEffect, useRef, type CSSProperties } from "react";
import { buildContextBreakdown } from "@/lib/context-breakdown";
import type { PromptSectionChars } from "@/lib/prompt-sections";
import { formatTokenCount } from "@/lib/format-tokens";
import { composerLevelsFor, THINKING_LEVEL_DESC, type ComposerThinkingLevel } from "@/lib/thinking-levels";
import { describeThinkingAvailability } from "@/lib/thinking-hints";
import { contextRingPressure, CONTEXT_RING_COLORS, ringPercentLabel } from "@/lib/context-ring";
import { CONTEXT_BUDGET_TIERS, budgetForTier } from "@/lib/context-budget";

export interface ContextPanelThinking {
  level: ComposerThinkingLevel | undefined;
  availableLevels?: string[] | null;
  levelMap?: Record<string, string | null> | null;
  onChange?: (level: ComposerThinkingLevel) => void;
  onRemember?: (level: ComposerThinkingLevel) => void;
  /** Idle-gated (`set_thinking_level`): disabled while the agent runs. */
  disabled?: boolean;
}

export interface ContextPanelBudget {
  /** 模型**声明**的窗口（不是生效后的）——未知时控件禁用。 */
  modelWindow: number | null;
  /** 当前覆盖（已钳制的绝对 tokens）；null = 跟随模型。 */
  budget: number | null;
  onChange?: (budget: number | null) => void;
  /** Idle-gated (`set_context_budget`)。 */
  disabled?: boolean;
}

export interface ContextPanelCompact {
  onCompact?: () => void;
  onAbort?: () => void;
  isCompacting?: boolean;
  error?: string | null;
  info?: string | null;
  /** 摘要重试进度（P2a）；仅压缩中显示。 */
  retry?: { attempt: number; maxAttempts: number; errorMessage?: string; actionHint?: string } | null;
  /** `agentRunning` — compaction is idle-gated server-side; the UI blocks first. */
  disabled?: boolean;
}

export interface ContextUsageLike {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
  /** 组合时记下的精确字符数分段；null/缺失 ⇒ 退回 2 段粗估（老服务端）。 */
  sections?: PromptSectionChars | null;
}

export interface SessionStatsLike {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** compaction + branch_summary 摘要小计（P2b）；null = 无摘要用量 / 老服务端。 */
  summary?: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
}

interface Props {
  contextUsage: ContextUsageLike | null;
  /** 可选：当前系统提示原文，仅用于字符数粗估（5 段实测落地后退役）。 */
  systemPrompt?: string | null;
  sessionStats: SessionStatsLike | null;
  thinking?: ContextPanelThinking;
  compact?: ContextPanelCompact;
  budget?: ContextPanelBudget;
  /**
   * Desktop upward anchor: trigger's viewport top + right offset, plus the
   * viewport height measured at the same instant. The ring re-measures all
   * three per frame while the panel is open, so this never goes stale.
   */
  anchor: { top: number; right: number; viewportHeight: number };
  isMobile: boolean;
  mobileSheetStyle?: CSSProperties;
  mobileSheetBackdropStyle?: CSSProperties;
  /** Hover-preview channel: entering the panel cancels the grace close. */
  onPanelEnter?: () => void;
  onPanelLeave?: () => void;
  onClose: () => void;
}

const PANEL_WIDTH = 280;

const sectionTitleStyle: CSSProperties = {
  fontSize: 10, fontWeight: 600, color: "var(--text-dim)",
  textTransform: "uppercase", letterSpacing: "0.07em",
  margin: "10px 0 5px",
};

export function ContextBreakdown({
  contextUsage,
  systemPrompt,
  sessionStats,
  thinking,
  compact,
  budget,
  anchor,
  isMobile,
  mobileSheetStyle,
  mobileSheetBackdropStyle,
  onPanelEnter,
  onPanelLeave,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const tokensKnown = contextUsage !== null && contextUsage.tokens !== null;

  const breakdown = buildContextBreakdown({
    contextWindow: contextUsage?.contextWindow ?? 0,
    tokens: contextUsage?.tokens ?? 0,
    systemPrompt,
    sections: contextUsage?.sections ?? null,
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
      // The trigger owns open/close; don't close here only to be reopened by its onClick.
      if (target instanceof Element && target.closest("[data-context-ring-trigger]")) return;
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
  const usedColor = CONTEXT_RING_COLORS[contextRingPressure(tokensKnown ? pct * 100 : null)];
  const pctLabel = `${(pct * 100).toFixed(pct > 0 && pct < 0.1 ? 1 : 0)}%`;
  const headlinePercent = ringPercentLabel(contextUsage?.percent ?? null);
  // 分段实测路径（服务端发了组合时的精确字符数）—— 文案跟着变，不能拿「粗估」
  // 一笔抹掉已经精确的那一半。
  const hasMeasuredSections = breakdown.segments.some((s) => s.chars !== undefined);

  const levels = thinking ? composerLevelsFor(thinking.availableLevels) : [];
  // 档位列表是模型相关的，而 `composerLevelsFor(null)` 对**未声明**档位的模型返回全部 7 档。
  // 没有这一行灰字，用户选 `high` 会被 pi 静默钳掉而 UI 毫无表示（0.8.203「状态词假装事实」
  // 的同一类错误）。它原本在已删除的 effort pane 里，随思考强度一起搬过来——
  // `lib/thinking-hints.ts` 因此重新有唯一消费者，不是死模块。
  const thinkingAvailability = thinking ? describeThinkingAvailability(thinking.availableLevels) : null;
  const activeLevel = thinking?.level ?? "auto";
  const compactDisabled = !compact?.onCompact || compact.disabled === true || compact.isCompacting === true;

  // Read from the anchor, not from `window` at render time: the two must come
  // from the same measurement, or a resize between them tilts the panel.
  const vh = anchor.viewportHeight;
  const desktopStyle: CSSProperties = {
    // fixed: the composer toolbar can scroll horizontally on mobile; fixed
    // escapes any ancestor overflow (kept from the old top-bar panel).
    position: "fixed",
    bottom: Math.max(8, vh - anchor.top + 6),
    right: anchor.right,
    zIndex: 500,
    width: PANEL_WIDTH,
    maxHeight: "min(64dvh, 560px)",
    overflowY: "auto",
    boxSizing: "border-box",
    padding: "10px 12px 11px",
    background: "var(--bg-panel)",
    border: "1px solid var(--border)",
    borderRadius: 10,
    boxShadow: "0 -8px 28px rgba(0, 0, 0, 0.18)",
    color: "var(--text-muted)",
    fontSize: 11,
    lineHeight: 1.5,
    fontVariantNumeric: "tabular-nums",
    outline: "none",
  };
  const mobileStyle: CSSProperties = {
    ...(mobileSheetStyle ?? { position: "fixed", left: 8, right: 8, bottom: 8, zIndex: 500 }),
    boxSizing: "border-box",
    padding: "10px 12px 11px",
    background: "var(--bg-panel)",
    color: "var(--text-muted)",
    fontSize: 11,
    lineHeight: 1.5,
    fontVariantNumeric: "tabular-nums",
    outline: "none",
    overflowY: "auto",
  };

  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="上下文窗口"
      tabIndex={-1}
      onMouseEnter={onPanelEnter}
      onMouseLeave={onPanelLeave}
      style={isMobile ? mobileStyle : desktopStyle}
    >
      {/* ① header + cost note */}
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>上下文窗口</span>
        <span style={{ fontSize: 13, fontWeight: 650, color: tokensKnown ? usedColor : "var(--text-dim)" }}>{headlinePercent}</span>
      </div>
      <div style={{ marginTop: 3, fontSize: 10.5, color: "var(--text-dim)", lineHeight: 1.5 }}>
        展示当前任务的上下文占用；压缩会摘要早期内容，需等待片刻。
      </div>

      {tokensKnown ? (
        <>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginTop: 7 }}>
            <span style={{ color: "var(--text)", whiteSpace: "nowrap" }}>
              {formatTokenCount(breakdown.used)}
              <span style={{ color: "var(--text-dim)" }}> / {formatTokenCount(breakdown.window)}</span>
            </span>
            <span style={{ color: "var(--text-dim)" }}>{pctLabel}</span>
          </div>
          <div
            aria-hidden="true"
            title={`已用 ${pctLabel}`}
            style={{ display: "flex", height: 6, borderRadius: 3, overflow: "hidden", background: "var(--border)", margin: "6px 0 7px" }}
          >
            <div style={{ width: `${pct * 100}%`, height: "100%", background: usedColor, transition: "width 0.2s" }} />
            <div style={{ flex: 1, height: "100%", background: "var(--bg-hover)" }} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }} data-context-segments={breakdown.segments.length}>
            {breakdown.segments.map((segment) => (
              <Row
                key={segment.key}
                label={segment.label}
                estimated={segment.estimated}
                value={formatTokenCount(segment.tokens)}
                // The char count IS measured; the token figure is not. Showing
                // the real number on hover keeps the estimate honest.
                title={segment.chars !== undefined ? `${segment.chars.toLocaleString()} 字符（精确）· 4 字符 ≈ 1 token` : undefined}
              />
            ))}
            <Row label="剩余" value={formatTokenCount(breakdown.remaining)} dim />
          </div>
          <div style={{ marginTop: 6, fontSize: 10, color: "var(--text-dim)" }}>
            {hasMeasuredSections
              ? "总用量来自 pi 的 usage 统计；分段字符数精确，token 为 4 字符≈1 token 粗估"
              : "精确用量来自 pi 的 usage 统计；分桶为字符数粗估"}
          </div>
        </>
      ) : (
        <div style={{ marginTop: 7, fontSize: 11, color: "var(--text-dim)" }}>
          用量未知 — 首轮对话后由 pi 报告
        </div>
      )}

      {/* ② thinking level — the single entry point */}
      {thinking?.onChange && (
        <>
          <div style={sectionTitleStyle}>推理强度</div>
          {thinkingAvailability?.hint && (
            <div
              data-thinking-availability-hint={thinkingAvailability.kind}
              style={{
                marginBottom: 4, fontSize: 10, lineHeight: 1.45,
                // unknown 比 unsupported 更淡：前者只是「没声明」，后者是「明确不支持」。
                color: thinkingAvailability.kind === "unsupported" ? "var(--text-muted)" : "var(--text-dim)",
                opacity: thinkingAvailability.kind === "unknown" ? 0.75 : 1,
              }}
            >
              {thinkingAvailability.hint}
            </div>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }} role="radiogroup" aria-label="推理强度">
            {levels.map((level) => {
              const isActive = activeLevel === level;
              const mappedValue = level !== "auto" ? thinking.levelMap?.[level] : undefined;
              const displayLabel = level === "auto"
                ? "auto"
                : mappedValue != null && mappedValue !== level ? mappedValue : level;
              return (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  disabled={thinking.disabled === true}
                  title={THINKING_LEVEL_DESC[level]}
                  onClick={() => { if (!isActive) thinking.onChange!(level); }}
                  style={{
                    padding: "3px 8px",
                    fontSize: 11,
                    fontFamily: "var(--font-mono)",
                    borderRadius: 6,
                    border: `1px solid ${isActive ? "var(--accent)" : "var(--border)"}`,
                    background: isActive ? "var(--bg-selected)" : "var(--bg)",
                    color: isActive ? "var(--text)" : "var(--text-muted)",
                    cursor: thinking.disabled ? "not-allowed" : "pointer",
                    opacity: thinking.disabled ? 0.5 : 1,
                  }}
                >
                  {displayLabel}
                </button>
              );
            })}
          </div>
          {thinking.disabled && (
            <div style={{ marginTop: 4, fontSize: 10, color: "var(--text-dim)" }}>运行中不可切换，空闲后生效</div>
          )}
          {thinking.onRemember && activeLevel !== "auto" && (
            <button
              type="button"
              disabled={thinking.disabled === true}
              onClick={() => thinking.onRemember!(activeLevel)}
              style={{
                marginTop: 5, padding: 0, border: "none", background: "none",
                fontSize: 10.5, color: "var(--accent)", cursor: thinking.disabled ? "not-allowed" : "pointer",
                textDecoration: "underline", textUnderlineOffset: 2,
              }}
            >
              记住该模型的推理强度
            </button>
          )}
        </>
      )}

      {/* ③ context budget — 只缩不涨；相对档位对任何模型都成立 */}
      {budget && (budget.modelWindow ?? 0) > 0 && (
        <>
          <div style={sectionTitleStyle}>上下文预算</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }} role="radiogroup" aria-label="上下文预算">
            {CONTEXT_BUDGET_TIERS.map((tier) => {
              const tierBudget = budgetForTier(tier, budget.modelWindow);
              const isActive = tierBudget === null
                ? budget.budget === null
                : budget.budget === tierBudget;
              const label = tier === 1 ? "跟随模型" : `${Math.round(tier * 100)}%`;
              return (
                <button
                  key={tier}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  data-context-budget-tier={tier}
                  disabled={budget.disabled === true || !budget.onChange}
                  title={tierBudget === null
                    ? `模型上限 ${formatTokenCount(budget.modelWindow ?? 0)}`
                    : `${formatTokenCount(tierBudget)}（模型上限 ${formatTokenCount(budget.modelWindow ?? 0)}）`}
                  onClick={() => { if (!isActive) budget.onChange?.(tierBudget); }}
                  style={{
                    padding: "3px 8px", fontSize: 11, fontFamily: "var(--font-mono)", borderRadius: 6,
                    border: `1px solid ${isActive ? "var(--accent)" : "var(--border)"}`,
                    background: isActive ? "var(--bg-selected)" : "var(--bg)",
                    color: isActive ? "var(--text)" : "var(--text-muted)",
                    cursor: budget.disabled ? "not-allowed" : "pointer",
                    opacity: budget.disabled ? 0.5 : 1,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div style={{ marginTop: 4, fontSize: 10, color: "var(--text-dim)" }}>
            模型上限 {formatTokenCount(budget.modelWindow ?? 0)}
            {budget.budget !== null && ` · 当前 ${formatTokenCount(budget.budget)}`}
            {" · 只缩不涨，提前压缩"}
          </div>
          {budget.disabled && (
            <div style={{ marginTop: 2, fontSize: 10, color: "var(--text-dim)" }}>运行中不可改，空闲后生效</div>
          )}
        </>
      )}

      {/* ④ session consumption */}
      {sessionStats && (
        <>
          <div style={sectionTitleStyle}>会话消耗</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <Row label="输入" value={formatTokenCount(sessionStats.tokens.input)} title={sessionStats.tokens.input.toLocaleString()} />
            <Row label="输出" value={formatTokenCount(sessionStats.tokens.output)} title={sessionStats.tokens.output.toLocaleString()} />
            <Row label="缓存读" value={formatTokenCount(sessionStats.tokens.cacheRead)} title={sessionStats.tokens.cacheRead.toLocaleString()} />
            <Row label="缓存写" value={formatTokenCount(sessionStats.tokens.cacheWrite)} title={sessionStats.tokens.cacheWrite.toLocaleString()} />
            {sessionStats.summary && (
              <Row
                label="其中摘要"
                dim
                value={formatTokenCount(sessionStats.summary.input + sessionStats.summary.output + sessionStats.summary.cacheRead + sessionStats.summary.cacheWrite)}
                title="压缩 / 分支摘要调用的用量（已计入上方总数）"
              />
            )}
          </div>
          <div style={{ marginTop: 4, fontSize: 10, color: "var(--text-dim)" }}>
            含摘要与全部历史（压缩掉的内容、其他分支也计入），不随分页变化
          </div>
        </>
      )}

      {/* ⑤ compaction — the remedy lives next to the pressure reading */}
      {compact?.onCompact && (
        <div style={{ marginTop: 10, paddingTop: 9, borderTop: "1px solid var(--border)" }}>
          <button
            type="button"
            data-context-compact-button="1"
            disabled={compactDisabled}
            onClick={() => compact.onCompact!()}
            title={compact.isCompacting
              ? "正在压缩，请等待完成"
              : compact.disabled
                ? "Agent 运行中，空闲后才能压缩"
                : "摘要早期对话以释放上下文（会消耗少量 token）"}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
              width: "100%", minHeight: 32, padding: "6px 10px",
              border: "1px solid var(--border)", borderRadius: 8,
              background: compactDisabled ? "var(--bg)" : "var(--bg-hover)",
              color: compactDisabled ? "var(--text-dim)" : "var(--text)",
              fontSize: 12, fontWeight: 600,
              cursor: compactDisabled ? "not-allowed" : "pointer",
            }}
          >
            {compact.isCompacting ? (
              <>
                <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "50%", border: "2px solid var(--text-dim)", borderTopColor: "var(--accent)", animation: "spin 0.8s linear infinite" }} />
                压缩中…
              </>
            ) : (
              <>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="4 14 10 14 10 20" /><polyline points="20 10 14 10 14 4" />
                  <line x1="14" y1="10" x2="21" y2="3" /><line x1="3" y1="21" x2="10" y2="14" />
                </svg>
                压缩上下文
              </>
            )}
          </button>
          {compact.isCompacting && compact.onAbort && (
            <button
              type="button"
              onClick={() => compact.onAbort!()}
              style={{ marginTop: 5, width: "100%", padding: "3px 0", border: "none", background: "none", fontSize: 10.5, color: "var(--text-muted)", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 2 }}
            >
              中止压缩
            </button>
          )}
          {compact.error && (
            <div role="alert" style={{ marginTop: 6, padding: "6px 8px", fontSize: 11, lineHeight: 1.45, color: "#ef4444", background: "rgba(239,68,68,0.06)", border: "1px solid rgba(239,68,68,0.25)", borderRadius: 6 }}>
              {compact.error}
            </div>
          )}
          {compact.info && (
            <div role="status" style={{ marginTop: 6, padding: "6px 8px", fontSize: 11, lineHeight: 1.45, color: "var(--text-muted)", background: "var(--bg-subtle)", borderRadius: 6 }}>
              {compact.info}
            </div>
          )}
          {compact.isCompacting && compact.retry && (
            <div
              role="status"
              data-compact-retry={compact.retry.attempt}
              style={{ marginTop: 6, padding: "6px 8px", fontSize: 11, lineHeight: 1.45, color: "var(--text-muted)", background: "var(--bg-subtle)", borderRadius: 6 }}
            >
              <div>压缩中… · 第 {compact.retry.attempt}{compact.retry.maxAttempts ? `/${compact.retry.maxAttempts}` : ""} 次重试</div>
              {compact.retry.errorMessage && (
                <div style={{ marginTop: 2, color: "var(--text-dim)" }}>{compact.retry.errorMessage}</div>
              )}
              {compact.retry.actionHint && (
                <div style={{ marginTop: 2, color: "var(--text-dim)" }}>{compact.retry.actionHint}</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (isMobile) {
    return (
      <>
        <div
          aria-hidden="true"
          onClick={onClose}
          style={mobileSheetBackdropStyle ?? { position: "fixed", inset: 0, zIndex: 490, background: "rgba(15,23,42,0.18)" }}
        />
        {panel}
      </>
    );
  }
  return panel;
}

function Row({ label, value, estimated = false, dim = false, title }: {
  label: string;
  value: string;
  estimated?: boolean;
  dim?: boolean;
  title?: string;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <span style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0, color: dim ? "var(--text-dim)" : undefined }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
        {estimated && (
          <span style={{ flexShrink: 0, padding: "0 4px", fontSize: 9, lineHeight: "13px", color: "var(--text-dim)", border: "1px solid var(--border)", borderRadius: 4 }}>
            估算
          </span>
        )}
      </span>
      <span title={title} style={{ color: dim ? "var(--text-dim)" : "var(--text)", whiteSpace: "nowrap" }}>{value}</span>
    </div>
  );
}
