"use client";

import { useMemo, useState, type CSSProperties } from "react";
import type { AgentMessage } from "@/lib/types";
import { extractSubagentRuns } from "@/lib/subagent-run";
import type { SubagentRun } from "@/lib/subagent-run";
import { formatRunUsageLine, truncateText } from "@/lib/subagent-run-format";
import {
  controlErrorNotice,
  deriveRowActions,
  describeCeilingHint,
  visibleCostLine,
  resolveRowStatus,
  type SubagentControlBinding,
} from "@/lib/subagent-control";
import { subagentRunKey, type SubagentDetailBundle, type SubagentRunsStatus } from "@/hooks/useSubagentRuns";
import {
  buildSubagentRows,
  hiddenRowLabel,
  isSubagentHiddenRow,
  type SubagentTreeRow,
} from "@/lib/subagent-tree-model";
import { SUBAGENT_TREE_INDENT_PX } from "@/lib/render-limits";
import type { SubagentSnapshot } from "@/lib/subagent-widget";
import { SubagentRunDetail } from "./SubagentRunDetail";

/** The one detail row that can be open at a time (`closeDetail()` takes no id). */
interface OpenDetail {
  runId: string;
  child: number;
}

interface Props {
  messages?: AgentMessage[];
  runs?: SubagentRun[];
  /**
   * The session being browsed. The panel itself makes no request — the hook in
   * `ChatWindow` owns that — but the id belongs in the shape: P1's stop / steer
   * controls act on this session, and a drill-down row is meaningless without it.
   */
  sessionId?: string | null;
  /** List-level loading / error (one line above the list, with a retry). */
  status?: SubagentRunsStatus;
  /** Drill-down records + loaders, straight from `useSubagentRuns()`. */
  detail?: SubagentDetailBundle;
  /**
   * 异步状态快照（`useExtensionUi` 解析出来的 `SubagentSnapshot`）。
   *
   * **它是唯一知道容器层级的来源**：`runs` 里只有叶子（`mergeSnapshotRuns()` 用
   * `collectLeafNodes()` 把 `workflow` / `step` 丢掉了）。传了就按树渲染（容器行 +
   * 缩进 + `+N not shown`），不传就退化成今天的平铺列表 —— 两者 DOM 不能混。
   */
  snapshot?: SubagentSnapshot | null;
  /**
   * 控制面（`hooks/useSubagentControl.ts` 或 `/smoke` 的假控制面）。
   *
   * 缺省 / `capabilities.available === false` 时**一个控制按钮都不渲染** ——
   * 没装 pi-subagents 的体验必须与加控制面之前完全一致，所以这里是「能力双门控」
   * 的唯一入口（`deriveRowActions()`）。
   */
  control?: SubagentControlBinding;
  onOpenDetail?: (runId: string, childIndex: number) => void;
  onCloseDetail?: () => void;
  /** Told when the inline detail row opens / closes (the drawer grows to 560px). */
  onDetailOpenChange?: (open: boolean) => void;
}

export type { SubagentRun } from "@/lib/subagent-run";

/** One shared empty list: a fresh literal per render defeats downstream memos. */
const EMPTY_RUNS: SubagentRun[] = [];

/**
 * 上限提示行的配色。默认态（`muted`）刻意用中性色：`off` / `dry-run` 是**默认**，
 * 不是故障；只有真的「应该有约束而没有」（`warn`）才用告警色，否则告警会变成背景噪声。
 */
function ceilingHintStyle(tone: "ok" | "warn" | "muted"): CSSProperties {
  const palette = tone === "warn"
    ? { border: "rgba(251,191,36,0.35)", background: "rgba(251,191,36,0.08)", color: "#fbbf24" }
    : tone === "ok"
      ? { border: "rgba(52,211,153,0.30)", background: "rgba(52,211,153,0.06)", color: "#34d399" }
      : { border: "var(--border)", background: "transparent", color: "var(--text-dim)" };
  return {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginBottom: 8,
    padding: "4px 8px",
    borderRadius: 5,
    border: `1px solid ${palette.border}`,
    background: palette.background,
    color: palette.color,
    fontSize: 11,
  };
}

export function SubagentPanel({
  messages,
  runs: providedRuns,
  snapshot,
  status,
  detail,
  control,
  onOpenDetail,
  onCloseDetail,
  onDetailOpenChange,
}: Props) {
  // The transcript fallback is memoised on `messages` itself: `messages ?? []`
  // allocated a fresh array every render, so the dependency never matched and the
  // list was rebuilt per frame. No live call site passes `messages` any more
  // (`ChatWindow` extracts once and hands over `runs`), so this is a rarely used
  // path — but it must not be a per-render one.
  const transcriptRuns = useMemo(
    () => (messages ? extractSubagentRuns(messages) : null),
    [messages],
  );
  const runs = providedRuns ?? transcriptRuns ?? EMPTY_RUNS;
  // 行的形状由 `lib/subagent-tree-model.ts` 决定（纯函数，单测覆盖）：没有快照时就是
  // 今天的一 run 一行，有快照时是容器 / 叶子 / 诚实行。面板只负责按顺序画。
  const tree = useMemo(() => buildSubagentRows({ runs, snapshot }), [runs, snapshot]);
  // 平铺路径的两个分段：顺序 = `runs` 的顺序（`filter` 保序，与今天逐字一致）。
  // `paused` 在控制面上是**终态**（与上游 `terminalState()` 对齐，见
  // `lib/subagent-run-states.ts`），但它仍然列在 `Active` 段：它需要人的注意力，
  // 而 `done` 的语义是「成功或失败结束了」。控制面（按钮 / pending）不受影响。
  const activeRows = tree.rows.filter((row) =>
    row.run?.status === "running" || row.run?.status === "queued" || row.run?.status === "paused");
  const doneRows = tree.rows.filter((row) =>
    row.run?.status === "completed" || row.run?.status === "failed");
  const [openDetail, setOpenDetail] = useState<OpenDetail | null>(null);
  // 错误条：通道不可用时是一行**静态说明**，不是按钮 —— `retryStatus()` 本身就被
  // 能力门控挡在门外，画个按钮就是个死按钮（审计 R6-F4）。决策在
  // `lib/subagent-control.ts` 的 `controlErrorNotice()`，单测钉住两种错误的差异。
  const notice = controlErrorNotice(control?.capabilities, control?.lastError);
  // 「上限到底生效了没有」：文案与语气全在 `describeCeilingHint()`（六种输入都有单测）。
  // `null` = 未接线（没装 pi-subagents / 老 wrapper）→ **一行都不画**，这是默认体验。
  const ceilingHint = describeCeilingHint(control?.capabilities.ceiling);

  const handleOpenDetail = (runId: string, child: number) => {
    setOpenDetail({ runId, child });
    onDetailOpenChange?.(true);
    onOpenDetail?.(runId, child);
  };

  const handleCloseDetail = () => {
    setOpenDetail(null);
    onDetailOpenChange?.(false);
    onCloseDetail?.();
  };

  // 树路径（有快照）里 Active / Completed 不再分段：一个 workflow 可以同时有在跑的和
  // 结束的 lane，按段切开就只能要么把容器复制两份（rollup 全错）、要么让子行失去父行
  // （深度缩进变成孤立的 12px）。容器行的 rollup 已经把「几条在跑 / 几条失败」讲完了。
  if (tree.rows.length === 0) return null;

  const shared = { detail, control, openDetail, onOpenDetail: handleOpenDetail, onCloseDetail: handleCloseDetail };

  return (
    <div style={{ height: "100%", overflow: "auto", padding: 12 }}>
      {/* 上限提示行：抽屉关着时整块不渲染（`SubagentFloatingPanel` 不挂它），
          所以“关着不发请求”这条仍然成立。颜色只由 tone 决定：默认态（off / dry-run）
          是 muted —— 把默认画成告警会把真告警变成背景噪声。 */}
      {ceilingHint && (
        <div
          data-testid="subagent-ceiling-hint"
          data-tone={ceilingHint.tone}
          title={ceilingHint.text}
          style={ceilingHintStyle(ceilingHint.tone)}
        >
          {ceilingHint.text}
        </div>
      )}
      {notice && (
        <div
          data-testid={notice.retryable ? "subagent-control-error" : "subagent-control-unavailable"}
          title={control?.lastError ?? undefined}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 8,
            padding: "5px 8px",
            borderRadius: 5,
            border: "1px solid rgba(248,113,113,0.35)",
            background: "rgba(248,113,113,0.06)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
            {notice.message}
          </span>
          {/* 失败后**不**自动重试（那会变成一条永不停止的 status 流）；重试只能是
              人的动作，所以可重试的失败必须有一个按钮。不可用的通道没有按钮：
              它连请求都发不出去，画出来只会是一个按了没反应的死按钮。 */}
          {notice.retryable && (
            <button
              type="button"
              data-testid="subagent-control-retry"
              onClick={control?.retryStatus}
              style={{
                marginLeft: "auto",
                flexShrink: 0,
                padding: "1px 7px",
                fontSize: 10,
                borderRadius: 4,
                border: "1px solid var(--border)",
                background: "transparent",
                color: "var(--text-muted)",
                cursor: "pointer",
              }}
            >
              重试
            </button>
          )}
        </div>
      )}
      {status?.error && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 8,
            padding: "5px 8px",
            borderRadius: 5,
            border: "1px solid rgba(248,113,113,0.35)",
            background: "rgba(248,113,113,0.06)",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
            {`读取磁盘运行记录失败：${status.error}`}
          </span>
          <button
            onClick={status.onRetry}
            style={{
              marginLeft: "auto",
              flexShrink: 0,
              padding: "1px 7px",
              fontSize: 10,
              borderRadius: 4,
              border: "1px solid var(--border)",
              background: "transparent",
              color: "var(--text-muted)",
              cursor: "pointer",
            }}
          >
            重试
          </button>
        </div>
      )}
      {status?.loading && <div style={{ marginBottom: 8, fontSize: 10, color: "var(--text-dim)" }}>读取磁盘运行记录…</div>}
      {snapshot ? (
        <div data-testid="subagent-tree">
          {tree.rows.map((row) => <SubagentRow key={row.key} row={row} {...shared} />)}
        </div>
      ) : (
        <>
          {/* 无快照 = 0.8.193 之前的那个列表，**逐字节等价**（smoke 的 drill-down 与
              用户熟悉的形态都钉它）。所以空段仍然整段不渲染：0.8.194 曾在这里无条件
              渲染两段、空的那段打 `None.`，于是这句 "逐字节等价" 当场就不成立了
              （审计 R8-F8 / C7）。`None.` 本身没有地方可去（树路径不分 Active /
              Completed，容器行的 rollup 已经把“几条在跑 / 几条失败”讲完），于是删掉。 */}
          {activeRows.length > 0 && (
            <RunSection title={`Active (${activeRows.length})`} rows={activeRows} {...shared} />
          )}
          {doneRows.length > 0 && (
            <RunSection title={`Completed (${doneRows.length})`} rows={doneRows} compact={activeRows.length > 0} {...shared} />
          )}
        </>
      )}
    </div>
  );
}

interface RunShared {
  detail?: SubagentDetailBundle;
  control?: SubagentControlBinding;
  openDetail: OpenDetail | null;
  onOpenDetail: (runId: string, child: number) => void;
  onCloseDetail: () => void;
}

function RunSection({ title, rows, compact, ...shared }: {
  title: string;
  rows: SubagentTreeRow[];
  compact?: boolean;
} & RunShared) {
  return (
    <div style={{ marginBottom: compact ? 10 : 16 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-dim)", marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {title}
      </div>
      {rows.map((row) => <SubagentRow key={row.key} row={row} {...shared} />)}
    </div>
  );
}

/** 一颗树的一行：诚实行 / 容器行 / 叶子行（叶子就是原来的 `RunCard`）。 */
function SubagentRow({ row, ...shared }: { row: SubagentTreeRow } & RunShared) {
  if (isSubagentHiddenRow(row)) return <HiddenRow row={row} />;
  if (row.isContainer) return <ContainerRow row={row} />;
  // 叶子行一定带 run（模型会给没有对应 run 的快照叶子造一条）。这里只是类型收窄。
  if (!row.run) return null;
  return <RunCard run={row.run} depth={row.depth} {...shared} />;
}

/**
 * 容器行（`workflow` / `step` / `host-step`）。
 *
 * **没有 agent 芯片、没有状态点、没有任何控制按钮**：容器在扩展里是个组织节点，不是
 * 能寻址的对象 —— stop / interrupt / steer 只对叶子有意义（它们的门控里都要求 `runId`）。
 * 右侧的 rollup 与顶部 chip 用同一条叶子口径。
 */
function ContainerRow({ row }: { row: SubagentTreeRow }) {
  const rollup = row.rollup;
  return (
    <>
      <div
        data-testid="subagent-container-row"
        data-subagent-depth={row.depth}
        data-kind={row.kind}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          marginLeft: row.depth * SUBAGENT_TREE_INDENT_PX,
          marginBottom: 6,
          padding: "6px 10px",
          borderRadius: 6,
          border: "1px dashed var(--border)",
          background: "transparent",
          fontSize: 12,
          color: "var(--text-muted)",
        }}
      >
        <span
          style={{
            flexShrink: 0,
            padding: "0 4px",
            borderRadius: 4,
            border: "1px solid var(--border)",
            fontSize: 9,
            fontWeight: 700,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            color: "var(--text-dim)",
          }}
        >
          {row.kind}
        </span>
        <span style={{ fontWeight: 600, color: "var(--text)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {row.label}
        </span>
        {rollup && (
          <span
            data-testid="subagent-container-rollup"
            title="子树里各状态的叶子数 + 直接子节点数（容器不计入 agent 数）"
            style={{ marginLeft: "auto", flexShrink: 0, color: "var(--text-dim)", fontSize: 10, whiteSpace: "nowrap" }}
          >
            {containerRollupText(rollup)}
          </span>
        )}
      </div>
      {/* 未展开的容器（深度到顶）自己带 `hidden`：它后面没有子行，注脚就跟着它。 */}
      {row.hidden !== undefined && <HiddenRow row={row} />}
    </>
  );
}

/** `+N not shown`。诚实行：不画芯片、不画按钮，只把“少了几条”说出来。 */
function HiddenRow({ row }: { row: SubagentTreeRow }) {
  return (
    <div
      data-testid="subagent-hidden-row"
      data-subagent-depth={row.depth}
      style={{
        marginLeft: row.depth * SUBAGENT_TREE_INDENT_PX,
        padding: "0 10px 6px",
        fontSize: 10,
        fontStyle: "italic",
        color: "var(--text-dim)",
      }}
    >
      {row.label || hiddenRowLabel(row.hidden ?? 0)}
    </div>
  );
}

/** 容器右侧那一行。顺序与顶部 chip 相同（最紧急的桶在左边），只打印非零桶。 */
function containerRollupText(rollup: NonNullable<SubagentTreeRow["rollup"]>): string {
  const parts: string[] = [];
  if (rollup.running > 0) parts.push(`${rollup.running} running`);
  if (rollup.failed > 0) parts.push(`${rollup.failed} failed`);
  if (rollup.queued > 0) parts.push(`${rollup.queued} queued`);
  if (rollup.complete > 0) parts.push(`${rollup.complete} complete`);
  parts.push(`${rollup.children} ${rollup.children === 1 ? "child" : "children"}`);
  return parts.join(" · ");
}

function RunCard({ run, depth = 0, detail, control, openDetail, onOpenDetail, onCloseDetail }: { run: SubagentRun; depth?: number } & RunShared) {
  const [open, setOpen] = useState(false);
  const [steerText, setSteerText] = useState("");
  const isRunning = run.status === "running";

  // 这一行的控制面判定。三层叠加，顺序不能换：
  // 1. `resolveRowStatus()` —— 本地 overlay（stopping / interrupting / gone）盖在
  //    列表状态上。它**从不凭空造出** `stopped`：`stopped` 只由权威快照
  //    （`applyAuthoritative`）写进 overlay 再原样返回。
  // 2. `deriveRowActions()` —— 「能力 × 状态」双门控。能力缺失时三项全 false。
  // 3. `runId` 存在 —— 没有 run uuid 就没有能寻址的对象，按钮不发出去。这条对
  //    `stop` / `steer` **和 `interrupt`** 都成立（0.8.190 只实现了前两个，
  //    interrupt 在没有 runId 的行上是个点了没反应的空按钮）。
  const target = run.runId ? control?.targets.get(run.runId) : undefined;
  const status = resolveRowStatus(target, run.status);
  const actions = deriveRowActions(
    {
      state: status,
      kind: run.mode === "workflow" ? "workflow" : "subagent",
      isRoot: (run.childIndex ?? 0) === 0,
    },
    control?.capabilities,
  );
  const controlRunId = run.runId;
  const busy = Boolean(controlRunId) && control?.inflight.has(controlRunId as string) === true;
  const statusColor = status === "completed"
    ? "#22c55e"
    : status === "failed"
      ? "#ef4444"
      : status === "stopping" || status === "interrupting"
        ? "#f59e0b"
        : isRunning
          ? "var(--accent)"
          : "var(--text-dim)";
  const borderColor = run.status === "failed" ? "rgba(248,113,113,0.35)" : isRunning ? "rgba(99,102,241,0.25)" : "var(--border)";
  const bg = run.status === "failed" ? "rgba(248,113,113,0.05)" : isRunning ? "rgba(99,102,241,0.05)" : "var(--bg-panel)";
  // One line, one formatter (`lib/subagent-run-format.ts`). `agent` is left out
  // on purpose: the row title next to this line already *is* the agent name.
  // The numbers are the same ones the detail view prints, from the same source.
  const meta = formatRunUsageLine({
    mode: run.mode,
    resultCount: run.resultCount,
    model: run.model,
    toolCount: run.toolCount,
    usage: run.usage,
    tokens: run.tokens,
    durationMs: run.durationMs,
    exitCode: run.exitCode,
    detached: run.detached,
  });
  // 成本行同样要过 `cost` 能力门控：`refreshCost()` 只在能力允许时才读，所以
  // 「能力缺失但 cost 还在 state 里」（`/smoke` 的缺装夹具、能力降级后的残留）
  // 不该被渲染成一行账 —— 那会让「没装插件」看起来像装了一半。
  const costLine = visibleCostLine(control?.capabilities, control?.cost);
  const hasDetails = !!(run.summary || run.outputPath || run.sessionFile || run.artifacts?.length || run.model || run.runId);
  const expandable = hasDetails || (actions.steer && Boolean(controlRunId)) || Boolean(costLine);

  // Only a run the server actually saw on disk has a child session to read. A
  // snapshot-only lane has no run directory yet; a cleaned-up run has no files.
  const drillRunId = run.runId;
  const drillChild = run.childIndex ?? 0;
  const canDrill = Boolean(drillRunId) && run.onDisk === true;
  const detailKey = drillRunId ? subagentRunKey(drillRunId, drillChild) : "";
  const detailOpen = Boolean(drillRunId) && openDetail?.runId === drillRunId && openDetail?.child === drillChild;

  const handleDetailClick = () => {
    if (!canDrill || !drillRunId) return;
    if (detailOpen) {
      onCloseDetail();
      return;
    }
    onOpenDetail(drillRunId, drillChild);
  };

  // `stop` 是不可逆的进程操作：与 fork 同一个约定，先 `window.confirm`。
  const handleStop = () => {
    if (!controlRunId || !control) return;
    const label = run.agent || "这个子 agent";
    if (typeof window !== "undefined" && !window.confirm(`停止 ${label} 的运行？`)) return;
    control.stop(controlRunId);
  };

  const submitSteer = () => {
    if (!controlRunId || !control) return;
    const message = steerText.trim();
    if (!message) return;
    control.steer(controlRunId, message);
    setSteerText("");
  };

  const handleSteerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submitSteer();
    }
  };

  return (
    <div
      data-testid="subagent-run-row"
      data-subagent-depth={depth}
      style={{
        marginLeft: depth * SUBAGENT_TREE_INDENT_PX,
        borderRadius: 6,
        border: `1px solid ${borderColor}`,
        background: bg,
        marginBottom: 6,
        fontSize: 12,
        overflow: "hidden",
      }}
    >
      {/* 头部是「一个展开按钮 + 一组控制按钮」的兄弟结构：把按钮嵌在按钮里是
          无效 HTML（浏览器会把内层按钮拆出去），所以控件放在展开按钮之外。 */}
      <div style={{ display: "flex", alignItems: "center" }}>
        <button
          data-testid="subagent-run-header"
          onClick={() => expandable && setOpen((value) => !value)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 7,
            flex: 1,
            minWidth: 0,
            border: "none",
            background: "transparent",
            padding: "8px 10px",
            color: "var(--text-muted)",
            textAlign: "left",
            cursor: expandable ? "pointer" : "default",
          }}
        >
          <StatusDot running={status === "running"} color={statusColor} />
          <span style={{ fontWeight: 650, color: "var(--text)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{run.agent}</span>
          <span data-testid="subagent-row-status" data-state={status} style={{ color: statusColor, fontSize: 10, fontWeight: 700, flexShrink: 0 }}>{status}</span>
          {target?.expired && (
            <span
              data-testid="subagent-status-hint"
              title="动作已受理，但上游还没有回终态（60 秒后降级为可重试）"
              style={{ color: "var(--text-dim)", fontSize: 10, flexShrink: 0 }}
            >
              已请求，仍在运行
            </span>
          )}
          {meta && <span style={{ color: "var(--text-dim)", fontSize: 10, marginLeft: "auto", whiteSpace: "nowrap" }}>{meta}</span>}
          {expandable && (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
              <polyline points="2 3.5 5 6.5 8 3.5" />
            </svg>
          )}
        </button>
        {((actions.interrupt && Boolean(controlRunId)) || actions.stop) && (
          <div style={{ display: "flex", alignItems: "center", gap: 3, paddingRight: 8, flexShrink: 0 }}>
            {/* 第三道门控（`runId` 存在）在这里，不是只写在注释里：没有 run uuid 时
                按钮不该出现 —— 点下去 `runAction` 会立刻 return，看起来像「按了没反应」。 */}
            {actions.interrupt && Boolean(controlRunId) && (
              <RowControlButton
                testId="subagent-interrupt"
                label={`打断 ${run.agent} 的当前步骤`}
                disabled={busy}
                onClick={() => control?.interrupt(controlRunId as string)}
              >
                <polyline points="5 2 5 6 8 8" />
              </RowControlButton>
            )}
            {actions.stop && (
              <RowControlButton
                testId="subagent-stop"
                label={`停止 ${run.agent} 的运行`}
                danger
                disabled={busy}
                onClick={handleStop}
              >
                <line x1="3" y1="3" x2="7" y2="7" />
                <line x1="7" y1="3" x2="3" y2="7" />
              </RowControlButton>
            )}
          </div>
        )}
      </div>

      {run.task && (
        <div style={{ padding: "0 10px 8px 25px", color: "var(--text-muted)", fontSize: 11, lineHeight: 1.4 }}>
          {truncateText(run.task, 150)}
        </div>
      )}

      {detail && (
        <div style={{ padding: "0 10px 8px 25px" }}>
          <button
            onClick={handleDetailClick}
            disabled={!canDrill}
            aria-label={`查看 ${run.agent} 的运行详情`}
            title={canDrill ? "查看这次运行的时间线与输出" : "还没有落盘产物（运行中或已过期）"}
            style={{
              padding: "2px 9px",
              fontSize: 10,
              borderRadius: 5,
              border: `1px solid ${detailOpen ? "var(--accent)" : "var(--border)"}`,
              background: "transparent",
              color: !canDrill ? "var(--text-dim)" : detailOpen ? "var(--accent)" : "var(--text-muted)",
              cursor: canDrill ? "pointer" : "not-allowed",
              opacity: canDrill ? 1 : 0.6,
            }}
          >
            {detailOpen ? "收起详情" : "详情"}
          </button>
        </div>
      )}

      {open && expandable && (
        <div style={{ borderTop: `1px solid ${borderColor}`, background: "var(--bg)", padding: "8px 10px", display: "flex", flexDirection: "column", gap: 7 }}>
          {run.summary && (
            <pre style={{ margin: 0, color: "var(--text-muted)", fontSize: 11, lineHeight: 1.45, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 160, overflow: "auto" }}>
              {run.summary}
            </pre>
          )}
          <PathList run={run} />
          {actions.steer && Boolean(controlRunId) && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <textarea
                data-testid="subagent-steer-input"
                value={steerText}
                onChange={(event) => setSteerText(event.target.value)}
                onKeyDown={handleSteerKeyDown}
                rows={2}
                placeholder="引导这个子 agent…（⌘/Ctrl+Enter 发送）"
                style={{
                  width: "100%",
                  resize: "vertical",
                  padding: "5px 7px",
                  fontSize: 11,
                  lineHeight: 1.4,
                  borderRadius: 5,
                  border: "1px solid var(--border)",
                  background: "var(--bg-panel)",
                  color: "var(--text)",
                  fontFamily: "inherit",
                }}
              />
              <button
                data-testid="subagent-steer-submit"
                onClick={submitSteer}
                disabled={busy || steerText.trim().length === 0}
                title="⌘/Ctrl+Enter"
                style={{
                  alignSelf: "flex-start",
                  padding: "2px 9px",
                  fontSize: 10,
                  borderRadius: 5,
                  border: "1px solid var(--border)",
                  background: "transparent",
                  color: busy || !steerText.trim() ? "var(--text-dim)" : "var(--text-muted)",
                  cursor: busy || !steerText.trim() ? "not-allowed" : "pointer",
                }}
              >
                发送
              </button>
            </div>
          )}
          {costLine && (
            <div
              data-testid="subagent-cost"
              title={costLine.lowerBound ? "还有未结算的 async 子 agent：这是成本下界" : "本会话的子 agent 成本账"}
              style={{ color: "var(--text-dim)", fontSize: 10, fontFamily: "var(--font-mono)" }}
            >
              {costLine.text}
            </div>
          )}
        </div>
      )}

      {detailOpen && drillRunId && detail && (
        <div style={{ borderTop: `1px solid ${borderColor}`, background: "var(--bg)", padding: "8px 10px" }}>
          <SubagentRunDetail
            runId={drillRunId}
            run={run}
            child={drillChild}
            detail={detail.detail[detailKey]}
            view={detail.detailView[detailKey] ?? "timeline"}
            error={detail.detailError[detailKey]}
            onShowTimeline={() => detail.onLoadDetail(drillRunId, drillChild)}
            onShowOutput={() => detail.onLoadOutput(drillRunId, drillChild)}
            onLoadEarlier={(offset) => detail.onLoadEarlier(drillRunId, drillChild, offset)}
          />
        </div>
      )}
    </div>
  );
}

/**
 * 行内控制按钮（图标）。`disabled` 只来自「这个 run 有一个控制请求在飞」——
 * 状态门控已经在 `deriveRowActions()` 里做完，走到这里的按钮都是可以按的。
 */
function RowControlButton({
  testId,
  label,
  danger,
  disabled,
  onClick,
  children,
}: {
  testId: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 20,
        height: 20,
        padding: 0,
        borderRadius: 4,
        border: "1px solid var(--border)",
        background: "transparent",
        color: disabled ? "var(--text-dim)" : danger ? "#ef4444" : "var(--text-muted)",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </button>
  );
}

function StatusDot({ running, color }: { running: boolean; color: string }) {
  return (
    <span
      style={{
        width: 8,
        height: 8,
        borderRadius: "50%",
        background: color,
        display: "inline-block",
        animation: running ? "pulse 1.5s infinite" : undefined,
        flexShrink: 0,
      }}
    />
  );
}

function PathList({ run }: { run: SubagentRun }) {
  const rows = [
    run.model ? ["model", run.model] : undefined,
    // `runId` is the on-disk run uuid (the drill-down key). `parent` is the
    // snapshot container the lane sits under — a different id space entirely.
    run.runId ? ["run", run.runId] : undefined,
    run.parentNodeId ? ["parent", run.parentNodeId] : undefined,
    run.childIndex !== undefined ? ["child", String(run.childIndex)] : undefined,
    run.outputPath ? ["output", run.outputPath] : undefined,
    run.sessionFile ? ["session", run.sessionFile] : undefined,
    ...(run.artifacts ?? []).slice(0, 4).map((path, index) => [`artifact ${index + 1}`, path] as [string, string]),
  ].filter(Boolean) as Array<[string, string]>;

  if (rows.length === 0) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      {rows.map(([label, value]) => (
        <div key={`${label}:${value}`} style={{ display: "grid", gridTemplateColumns: "58px minmax(0, 1fr)", gap: 6, fontSize: 10 }}>
          <span style={{ color: "var(--text-dim)", textTransform: "uppercase" }}>{label}</span>
          <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={value}>
            {value}
          </span>
        </div>
      ))}
    </div>
  );
}
