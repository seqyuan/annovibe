"use client";

/**
 * Drill-down pane for one subagent child: `GET /api/sessions/[id]/subagents/[runId]`.
 *
 * Deliberately **not** a `MessageView` reuse: rendering the child transcript as
 * messages would pull whole tool results (base64 images included) into the
 * browser, which is exactly what the timeline projection (`lib/subagent-timeline.ts`)
 * drops on the server. Everything here is a bounded preview and two flags
 * (`truncated`, `hasMedia`).
 *
 * The two pages are two different requests (`view=timeline` / `view=output`),
 * never `view=full` — see `hooks/useSubagentRuns.ts`.
 *
 * Two rendering rules exist because real child sessions have them:
 *
 * - `kind === "entry"` (and any row whose content was empty) has **no text**
 *   (`compaction` / `session_info` / `model_change`). It renders as a divider with
 *   its kind label; a blank line would read as lost content.
 * - A `truncated` row (line > 64 KB) has no preview at all — it shows its size
 *   instead of pretending the entry is empty.
 */

import { useState } from "react";
import type { SubagentRunDetailRecord, SubagentTimelineItem } from "@/lib/types";
import type { SubagentRun } from "@/lib/subagent-run";
import { formatRunUsageLine } from "@/lib/subagent-run-format";

export type SubagentDetailTab = "timeline" | "output";

interface Props {
  runId: string;
  /** Transcript row, for the header fields the disk summary may not carry. */
  run: SubagentRun;
  /** Index of the child being drilled into. */
  child: number;
  /** The route's response plus the hook's client-only `stalled` flag. */
  detail?: SubagentRunDetailRecord;
  view: SubagentDetailTab;
  /** Detail-level failure (this row only; the panel stays put). */
  error?: string;
  onShowTimeline: () => void;
  onShowOutput: () => void;
  onLoadEarlier: (offset: number) => void;
}

/**
 * Why "加载更早" turns into text instead of a button.
 *
 * `MAX_TIMELINE_BYTES_READ` is 4 MB and it is checked at line boundaries, so one
 * entry larger than that fills a whole page by itself: every further request
 * lands on the same offset and returns the same empty page. Saying so is the
 * only honest option — silently dropping the button made 200 older entries look
 * like they never existed (`docs/tech-debt.md` §20 item 2).
 */
const STALLED_EARLIER_TEXT = "更早的记录被一条超大消息挡住（单次读取上限 4 MB）";

/**
 * The `degraded` closed set (`lib/types.ts` → `SubagentRunDetailResponse`).
 * A value this build does not know is printed as-is rather than invented.
 */
const DEGRADED_TEXT: Record<string, string> = {
  "no-session": "子会话不存在（可能已被清理）",
  unreadable: "读取失败",
  budget: STALLED_EARLIER_TEXT,
  "no-artifact": "没有输出文件（artifacts 可能已过期）",
};

const CHIP: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  padding: "1px 5px",
  borderRadius: 4,
  border: "1px solid var(--border)",
  color: "var(--text-dim)",
  whiteSpace: "nowrap",
};

function formatBytes(bytes: number | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "?";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function degradedText(value: string): string {
  return DEGRADED_TEXT[value] ?? value;
}

function kindColor(item: SubagentTimelineItem): string {
  if (item.isError) return "#ef4444";
  switch (item.kind) {
    case "user": return "#60a5fa";
    case "assistant": return "#a78bfa";
    case "toolCall": return "#f59e0b";
    case "toolResult": return "#22c55e";
    case "thinking": return "#94a3b8";
    case "custom": return "#38bdf8";
    default: return "var(--text-dim)";
  }
}

export function SubagentRunDetail({
  runId,
  run,
  child,
  detail,
  view,
  error,
  onShowTimeline,
  onShowOutput,
  onLoadEarlier,
}: Props) {
  // Disk meta first: it is written by the extension that actually ran the child.
  const summary = detail?.summary ?? null;
  const agent = summary?.agent ?? run.agent;
  const model = summary?.model ?? run.model;
  const exitCode = summary?.exitCode ?? run.exitCode;
  const detached = summary?.detached ?? run.detached;
  const toolCount = run.toolCount ?? summary?.toolCount;
  const durationMs = run.durationMs ?? summary?.durationMs;
  const usage = summary?.usage ?? run.usage;

  // `agent` and the exit state are rendered as their own chips, so the usage line
  // (the shared formatter) is asked for the numbers only — no duplicated `exit 0`.
  const usageLine = formatRunUsageLine({
    mode: run.mode,
    resultCount: run.resultCount,
    model,
    toolCount,
    usage,
    tokens: run.tokens,
    durationMs,
  });
  const sessionBytes = summary?.sessionBytes ?? run.sessionBytes;
  const timeline = detail?.timeline ?? null;
  const output = detail?.output ?? null;

  return (
    <div
      data-testid="subagent-run-detail"
      data-run-id={runId}
      data-view={view}
      style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 11 }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <span style={{ fontWeight: 700, color: "var(--text)", fontSize: 12 }}>{agent}</span>
        <span style={CHIP}>child {child}</span>
        <ExitChip exitCode={exitCode} />
        {detached && <span style={{ ...CHIP, color: "#f59e0b", borderColor: "rgba(245,158,11,0.4)" }}>detached</span>}
        {sessionBytes !== undefined && <span style={CHIP}>{formatBytes(sessionBytes)}</span>}
      </div>
      {usageLine && (
        <div style={{ color: "var(--text-dim)", fontSize: 10, lineHeight: 1.4 }}>{usageLine}</div>
      )}

      <div style={{ display: "flex", gap: 4 }}>
        <TabButton active={view === "timeline"} onClick={onShowTimeline}>时间线</TabButton>
        <TabButton active={view === "output"} onClick={onShowOutput}>输出</TabButton>
      </div>

      {error && <Notice>{`详情加载失败：${error}`}</Notice>}

      {view === "timeline" && (
        <TimelinePane
          detail={detail}
          timeline={timeline}
          error={error}
          onLoadEarlier={onLoadEarlier}
        />
      )}
      {view === "output" && <OutputPane output={output} degraded={detail?.degraded?.output} error={error} />}
    </div>
  );
}

function ExitChip({ exitCode }: { exitCode: number | undefined }) {
  // `-2` is the detached receipt marker, never an exit status (S7 rule): the
  // `detached` badge next to this chip carries that state instead.
  if (exitCode === undefined || exitCode === -2) return null;
  const ok = exitCode === 0;
  return (
    <span
      style={{
        ...CHIP,
        color: ok ? "#22c55e" : "#ef4444",
        borderColor: ok ? "rgba(34,197,94,0.4)" : "rgba(239,68,68,0.4)",
      }}
    >
      {`exit ${exitCode}`}
    </span>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      style={{
        padding: "3px 9px",
        fontSize: 11,
        borderRadius: 5,
        border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
        background: active ? "var(--bg-selected)" : "transparent",
        color: active ? "var(--accent)" : "var(--text-dim)",
        cursor: "pointer",
      }}
    >
      {children}
    </button>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <div style={{ color: "var(--text-dim)", lineHeight: 1.5 }}>{children}</div>;
}

function TimelinePane({ detail, timeline, error, onLoadEarlier }: {
  detail?: SubagentRunDetailRecord;
  timeline: SubagentRunDetailRecord["timeline"];
  error?: string;
  onLoadEarlier: (offset: number) => void;
}) {
  const degraded = detail?.degraded?.timeline;
  // Set by the hook when the byte budget blocked the requested depth: the server
  // says "there is more", but no offset can reach it from here.
  const stalled = detail?.stalled === true;
  if (!timeline) {
    // The row above already prints the error; a failed request must not also
    // claim "加载中" forever.
    if (error) return null;
    if (degraded) return <Notice>{degradedText(degraded)}</Notice>;
    return <Notice>加载中…</Notice>;
  }

  const items = timeline.items;
  if (items.length === 0) {
    if (stalled) return <Notice>{STALLED_EARLIER_TEXT}</Notice>;
    return <Notice>{timeline.fileBytes === 0 ? "子会话是空文件（运行刚启动或已损坏）" : "子会话里还没有可显示的记录"}</Notice>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {stalled ? (
        // A disabled-looking button would still invite a click that cannot work.
        <div style={{ marginBottom: 4 }}>
          <Notice>{STALLED_EARLIER_TEXT}</Notice>
        </div>
      ) : (
        timeline.hasEarlier && (
          <button
            onClick={() => onLoadEarlier(items.length)}
            style={{
              alignSelf: "flex-start",
              marginBottom: 4,
              padding: "2px 8px",
              fontSize: 10,
              borderRadius: 5,
              border: "1px solid var(--border)",
              background: "transparent",
              color: "var(--text-dim)",
              cursor: "pointer",
            }}
          >
            加载更早
          </button>
        )
      )}
      {items.map((item, index) => (
        <TimelineRow key={`${item.entryId}:${item.bytes}:${item.ts ?? ""}:${index}`} item={item} />
      ))}
    </div>
  );
}

function TimelineRow({ item }: { item: SubagentTimelineItem }) {
  // A 64 KB+ line is reported by size: it has no preview by construction.
  if (item.truncated) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "2px 0" }}>
        <Dot color={kindColor(item)} />
        <KindChip item={item} />
        <span style={{ color: "var(--text-dim)", fontSize: 10 }}>{`大条目 · ${formatBytes(item.bytes)}`}</span>
      </div>
    );
  }

  // No text and no tool name: `entry` rows (`compaction` / `session_info` /
  // `model_change`) and contentless thinking. A divider, never a blank line.
  // An image-only entry keeps a normal row: `[image]` is its content.
  if (!item.text && !item.toolName && !item.hasMedia) {
    return (
      <div
        title={item.entryId}
        style={{ display: "flex", alignItems: "center", gap: 6, margin: "3px 0", color: "var(--text-dim)" }}
      >
        <span style={{ flex: 1, height: 1, background: "var(--border)" }} />
        <span style={{ fontSize: 9, textTransform: "uppercase", letterSpacing: "0.06em" }}>{item.kind}</span>
        <span style={{ flex: 1, height: 1, background: "var(--border)" }} />
      </div>
    );
  }

  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 6, padding: "2px 0" }}>
      <span style={{ paddingTop: 4, display: "inline-flex" }}><Dot color={kindColor(item)} /></span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
          <KindChip item={item} />
          {item.toolName && (
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text)" }}>{item.toolName}</span>
          )}
          {item.hasMedia && <span style={{ fontSize: 9, color: "var(--text-dim)" }}>[image]</span>}
        </div>
        {item.text && (
          <div
            style={{
              color: "var(--text-muted)",
              lineHeight: 1.4,
              whiteSpace: "pre-wrap",
              overflow: "hidden",
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
            }}
          >
            {item.text}
          </div>
        )}
      </div>
    </div>
  );
}

function Dot({ color }: { color: string }) {
  return <span style={{ width: 6, height: 6, borderRadius: "50%", background: color, display: "inline-block", flexShrink: 0 }} />;
}

function KindChip({ item }: { item: SubagentTimelineItem }) {
  return (
    <span style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", color: kindColor(item), flexShrink: 0 }}>
      {item.kind}
    </span>
  );
}

function OutputPane({ output, degraded, error }: {
  output: SubagentRunDetailRecord["output"];
  degraded?: "no-artifact" | "unreadable";
  error?: string;
}) {
  if (!output) {
    // The row above already prints the error; a failed request must not also
    // claim "加载中" forever.
    if (error) return null;
    if (degraded) return <Notice>{degradedText(degraded)}</Notice>;
    return <Notice>加载中…</Notice>;
  }

  // The window size is measured, not assumed: the hook lets the route use its own
  // default (`OUTPUT_TAIL_DEFAULT_BYTES`, 32 KB), so a constant here would drift.
  const windowKb = Math.max(1, Math.round(new TextEncoder().encode(output.text).length / 1024));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ color: "var(--text-dim)", fontSize: 10 }}>
          {output.truncated
            ? `只显示尾部 ${windowKb} KB（共 ${formatBytes(output.bytes)}）`
            : `${formatBytes(output.bytes)}`}
        </span>
        <CopyButton text={output.text} />
      </div>
      <pre
        style={{
          margin: 0,
          padding: 8,
          maxHeight: 260,
          overflow: "auto",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: 5,
          fontFamily: "var(--font-mono)",
          fontSize: 10,
          lineHeight: 1.45,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          color: "var(--text-muted)",
        }}
      >
        {output.text || "（没有内容）"}
      </pre>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1_200);
        }).catch(() => {});
      }}
      style={{
        marginLeft: "auto",
        padding: "2px 8px",
        fontSize: 10,
        borderRadius: 5,
        border: "1px solid var(--border)",
        background: "transparent",
        color: copied ? "var(--accent)" : "var(--text-dim)",
        cursor: "pointer",
      }}
    >
      {copied ? "已复制" : "复制"}
    </button>
  );
}
