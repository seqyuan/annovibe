"use client";

/**
 * 工作台状态条：侧栏里的一行"永远在视线里"的项目状态。
 *
 * 契约：`docs/plans/2026-11-10-workbench-status-design-v2.md` §5–§7。这个组件是**纯展示**
 * ——文字、tone、格式化全部来自 `lib/workbench-status.ts` 的两个纯函数，这里只摆位置；
 * 唯一的 IO 是 `useWorkbenchStatus()`（探针 + 有界轮询 + 挂起）。
 *
 * 为什么 `runtime` 不经过网络：`runningSessionIds` / `selectedSessionId` 已经是侧栏自己的
 * state（`components/SessionSidebar.tsx`），由 `lib/running-session-feed.ts` 的既有通道喂。
 * 状态条**不许**订阅 SSE，**不许**把 `useAgentSession` 的 `get_state` 快照提升上来
 * （§1 的否决理由：为一行数字重构 `AppShell` ↔ `ChatWindow` 的状态归属，收益与风险不成比例）。
 *
 * 数据属性是 smoke 的定位点，改名等于删断言：
 * `data-workbench-strip` / `data-workbench-line` / `data-tone` /
 * `data-workbench-collapsed` / `data-workbench-error`。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  WORKBENCH_PHRASE_SEPARATOR,
  summarizeCollapsed,
  summarizeExpanded,
} from "@/lib/workbench-status";
import type { WorkbenchEnvironmentInput, WorkbenchInput, WorkbenchTone } from "@/lib/workbench-status";
import { useWorkbenchStatus } from "@/hooks/useWorkbenchStatus";

/** 与 `lib/workspace-memory.ts` 同风格：localStorage 只是记忆，读写都 try/catch。 */
const COLLAPSED_KEY = "annovibe:workbench-strip-collapsed";

/**
 * 探针回来之前的占位环境：**全绿**（"还没有观察"），不是 `unknown`。
 *
 * `unknown` 是"我读了但读不出来"，那要配一句 muted 的"信任状态未知"；首屏给这个占位
 * 会在一个健康项目上凭空造出一句诊断。没有观察就什么都不说（AGENTS 的"detached"口径）。
 */
const UNOBSERVED_ENVIRONMENT: WorkbenchEnvironmentInput = { projectTrust: "not-required", imGateway: "stopped" };

const TONE_COLOR: Record<WorkbenchTone, string> = {
  ok: "var(--accent)",
  warn: "#f59e0b",
  muted: "var(--text-dim)",
};

function readCollapsed(): boolean {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

function writeCollapsed(collapsed: boolean) {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, String(collapsed));
  } catch {
    // 隐私模式 / 配额满：状态条只是丢了记忆，不影响功能。
  }
}

export interface WorkbenchStatusStripProps {
  cwd: string | null;
  /** `AppShell` 的 `versionStatus` 已持有，只多传这一个 boolean（§3）。 */
  updateAvailable: boolean;
  selectedSessionId: string | null;
  runningSessionIds: Set<string>;
}

export function WorkbenchStatusStrip({
  cwd,
  updateAvailable,
  selectedSessionId,
  runningSessionIds,
}: WorkbenchStatusStripProps) {
  // 默认折叠；真实值在 effect 里读，避免 SSR/CSR 首帧不一致（本仓库其他 localStorage
  // 状态同款写法，见 `SessionSidebar` 的 `loadCollapsedProjects`）。
  const [collapsed, setCollapsed] = useState(true);
  useEffect(() => {
    setCollapsed(readCollapsed());
  }, []);

  const { status, error, refresh } = useWorkbenchStatus({ cwd, expanded: !collapsed });

  // 时钟：用快照自己的 `generatedAt`（**服务端**算 overdue 的时刻），不在 render 里读
  // `Date.now()` —— 渲染必须是纯的（`react-hooks/purity`），而且这两个值本来就一致：
  // 过期与否由服务端判定，行文案只需要“哪一刻的快照”。
  const now = useMemo(() => {
    const stamp = status ? Date.parse(status.generatedAt) : Number.NaN;
    return Number.isNaN(stamp) ? 0 : stamp;
  }, [status]);

  const input = useMemo<WorkbenchInput>(() => ({
    automation: status?.automation ?? null,
    runtime: { selectedSessionId, runningSessionCount: runningSessionIds.size },
    // 没有 cwd 就没什么可说的（"没给 cwd" 的应答是 `unknown`，而首屏的 unknown 不是诊断）。
    environment: cwd === null ? UNOBSERVED_ENVIRONMENT : (status?.environment ?? UNOBSERVED_ENVIRONMENT),
    updateAvailable,
    now,
  }), [status, selectedSessionId, runningSessionIds, updateAvailable, now, cwd]);

  const summary = useMemo(() => summarizeCollapsed(input), [input]);
  const lines = useMemo(() => (collapsed ? [] : summarizeExpanded(input)), [collapsed, input]);

  const toggle = useCallback(() => {
    setCollapsed((previous) => {
      const next = !previous;
      writeCollapsed(next);
      return next;
    });
    // 错误态下的点击是**有界复活**入口（§5）：一次请求，再失败继续挂起。
    if (error !== null) refresh();
  }, [error, refresh]);

  // 空态：三行全空 → 整条不渲染（侧栏保持干净）。
  if (summary === null && error === null) return null;

  const tone: WorkbenchTone = error !== null ? "muted" : summary?.tone ?? "muted";
  const phrases = error !== null
    ? ["状态不可用"]
    : (summary?.text.split(WORKBENCH_PHRASE_SEPARATOR) ?? []);

  return (
    <div role="status" aria-live="polite">
      <button
        type="button"
        data-workbench-strip=""
        data-tone={tone}
        data-workbench-collapsed={collapsed ? "true" : "false"}
        {...(error !== null ? { "data-workbench-error": "true" } : {})}
        aria-expanded={!collapsed}
        title={error ?? undefined}
        onClick={toggle}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          height: 30,
          padding: "0 10px",
          boxSizing: "border-box",
          border: "none",
          borderTop: "1px solid var(--border)",
          background: "none",
          color: error !== null ? "var(--text-dim)" : "var(--text-muted)",
          fontSize: 11,
          textAlign: "left",
          cursor: "pointer",
          overflow: "hidden",
          whiteSpace: "nowrap",
          textOverflow: "ellipsis",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.background = "none"; }}
        onFocus={(event) => {
          event.currentTarget.style.outline = "1px solid var(--accent)";
          event.currentTarget.style.outlineOffset = "-1px";
        }}
        onBlur={(event) => {
          event.currentTarget.style.outline = "none";
          event.currentTarget.style.outlineOffset = "0";
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: TONE_COLOR[tone],
            flexShrink: 0,
          }}
        />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {phrases.map((phrase, index) => (
            <span key={`${phrase}-${index}`}>
              {index > 0 ? <span style={{ color: "var(--text-dim)" }}>{WORKBENCH_PHRASE_SEPARATOR}</span> : null}
              {phrase}
            </span>
          ))}
        </span>
      </button>

      {!collapsed ? (
        <div
          role="region"
          aria-label="工作台状态"
          style={{ padding: "6px 10px 10px", display: "flex", flexDirection: "column", gap: 6 }}
        >
          {lines.map((line) => (
            <div
              key={line.id}
              data-workbench-line={line.id}
              data-tone={line.tone}
              style={{ fontSize: 11, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 2 }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ color: "var(--text-dim)" }}>{line.label}</span>
                <span>{line.value}</span>
                {line.href ? <a href={line.href} style={{ color: "var(--accent)" }}>→</a> : null}
              </div>
              {line.detail ? (
                <div style={{ fontSize: 12, color: "var(--text-dim)" }}>{line.detail}</div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
