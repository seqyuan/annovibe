/**
 * 子 agent 控制面的**客户端纯逻辑**：SSE 事件的识别与瘦身、能力快照的解析、
 * 「能力 × 状态 → 可用动作」的判定，以及 stop / interrupt 的乐观状态机。
 *
 * 为什么这些要单独成一个纯模块：面板按钮的每一条规则都是**可以被单测钉住的
 * 决策**，混在 React 里就只能靠手工点。这里除 `import type` 与投影层的
 * `stripAbsolutePaths()` 之外零导入（不碰 fs / SDK / 网络 / React），所以
 * `npm test` 直接加载（见 `subagent-control.test.mjs`）。
 *
 * 三条纪律：
 *
 * 1. **能力只来自服务端已经投影过的快照。** `parseControlCapabilities()` 是闭合
 *    枚举：未知的 action / source / reason 一律丢弃，`available: false` 时
 *    `actions` 强制为空 —— 「按钮能按」永远等于「广告里真有这条 action」。
 * 2. **受理不是终止。** `stop` 的回执只有 `stopping`（见 `SubagentStopReceipt`
 *    的注释）。`applyAccepted()` 之后行状态是 `stopping`，只有**权威终态**
 *    （`stopped` / `failed` / `complete`）或 60 s 超时降级能清掉它 —— 这条
 *    约束就是「按钮不会假装 stopped」的全部依据。
 * 3. **路径不出服务端。** 转发到 SSE 的载荷走白名单逐字段挑（`runId` /
 *    `childId` / `status` / `agent` / `label` / `stepIndex` / `ts` / `reason`），
 *    字符串再过一遍 `stripAbsolutePaths()`；`asyncDir` 这类字段**没有**进白名单
 *    的入口，不是靠事后删除。
 */

import { stripAbsolutePaths } from "./subagent-control-projection.ts";
import type {
  SubagentControlAction,
  SubagentControlCapabilities,
  SubagentControlCapabilitySource,
  SubagentControlUnavailableReason,
  SubagentCostSnapshot,
} from "./types.ts";

// ── SSE 事件 ─────────────────────────────────────────────────────────────────

/**
 * 只转发两个事件类型（其余总线事件 —— `async-started` / `process-terminal` /
 * `steering-notice` / `control-event` —— 不转发：它们要么没有客户端动作，要么
 * 每次都重复了 `jobs-changed` 已经说的事）。
 */
export const SUBAGENT_CONTROL_EVENT_TYPES = ["subagent_activity", "subagent_child_status"] as const;

export type SubagentControlEventType = (typeof SUBAGENT_CONTROL_EVENT_TYPES)[number];

/** `subagent_activity` 的闭合原因集合。 */
export const SUBAGENT_ACTIVITY_REASONS = ["jobs-changed", "async-complete"] as const;

export type SubagentActivityReason = (typeof SUBAGENT_ACTIVITY_REASONS)[number];

/**
 * `jobs-changed`：某个 async run 的 job 列表变了（子 agent 输出期可达 ~1 次/秒）。
 * 客户端**只置脏标记**，不据此推断任何状态。
 */
export interface SubagentActivityEvent {
  type: "subagent_activity";
  reason: SubagentActivityReason;
  runId?: string;
  ts?: number;
}

/** 一个子节点的状态变了。身份 + 状态，没有内容，也没有路径。 */
export interface SubagentChildStatusEvent {
  type: "subagent_child_status";
  runId?: string;
  childId?: string;
  status?: string;
  agent?: string;
  label?: string;
  stepIndex?: number;
  ts?: number;
}

export type SubagentControlWireEvent = SubagentActivityEvent | SubagentChildStatusEvent;

/**
 * 这两个类型是**控制面事件**，不是流式事件。`hooks/useAgentSession.ts` 用它在
 * 更新 `lastStreamActivityAtRef` 之前放行：`jobs-changed` 不能续命 25 s 的
 * stall 自愈（否则一条安静但卡死的流永远等不到兜底重载）。
 */
export function isSubagentControlEvent(type: unknown): type is SubagentControlEventType {
  return type === "subagent_activity" || type === "subagent_child_status";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const WIRE_ID_MAX = 200;
const WIRE_SHORT_MAX = 64;

function pickWireId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const stripped = stripAbsolutePaths(trimmed);
  return stripped.length > WIRE_ID_MAX ? stripped.slice(0, WIRE_ID_MAX) : stripped;
}

function pickWireShort(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const stripped = stripAbsolutePaths(trimmed);
  return stripped.length > WIRE_SHORT_MAX ? stripped.slice(0, WIRE_SHORT_MAX) : stripped;
}

function pickWireInt(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : undefined;
}

function defined<T extends Record<string, unknown>>(input: T): T {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value;
  }
  return output as T;
}

/**
 * 总线载荷（`SubagentControlEventPayload`，已过 `projectControlEvent()`）→
 * 可以下发给浏览器的 SSE 事件。
 *
 * 白名单是**唯一**的过滤手段：`asyncDir` / `sessionFile` / `step` 描述这类字段
 * 在这张表里没有位置，所以它们不是「被删掉」，而是从来没有被读出来。
 * 非三种事件（或形状不对）返回 `null`：调用方必须丢弃，不能转发一条半截事件。
 */
export function toSubagentWireEvent(payload: unknown): SubagentControlWireEvent | null {
  const record = asRecord(payload);
  if (!record) return null;
  const event = record.event;
  if (event === "jobsChanged") {
    return defined({
      type: "subagent_activity" as const,
      reason: "jobs-changed" as const,
      runId: pickWireId(record.runId),
      ts: pickWireInt(record.ts),
    });
  }
  if (event === "asyncComplete") {
    return defined({
      type: "subagent_activity" as const,
      reason: "async-complete" as const,
      runId: pickWireId(record.runId),
      ts: pickWireInt(record.ts),
    });
  }
  if (event === "childStatus") {
    return defined({
      type: "subagent_child_status" as const,
      runId: pickWireId(record.runId),
      childId: pickWireId(record.childId),
      status: pickWireShort(record.status),
      agent: pickWireShort(record.agent),
      // 上游 `child-status` 用 `label` / `name` 两种写法；两个都认，仍然只留短标签。
      label: pickWireShort(record.label ?? record.name),
      stepIndex: pickWireInt(record.stepIndex),
      ts: pickWireInt(record.ts),
    });
  }
  return null;
}

/**
 * `hooks/useAgentSession.ts` 认的最小面：一条事件进，零返回。用接口而不是具体的
 * hook 类型，免得 `hook → hook` 的循环依赖（事件模型只该知道「有人接」）。
 */
export interface SubagentControlEventSink {
  handleEvent: (event: { type: string; [key: string]: unknown }) => void;
}

// ── 能力快照 ─────────────────────────────────────────────────────────────────

/** 闭合的 action 集合；顺序就是 `actions[]` 的规范顺序。 */
export const SUBAGENT_CONTROL_ACTIONS: readonly SubagentControlAction[] = [
  "status",
  "steer",
  "interrupt",
  "stop",
  "cost",
];

const CAPABILITY_SOURCES: readonly SubagentControlCapabilitySource[] = ["ready", "ping", "absent"];
const UNAVAILABLE_REASONS: readonly SubagentControlUnavailableReason[] = [
  "not-installed",
  "no-rpc",
  "stale-context",
];

const NO_EVENTS = Object.freeze({ jobsChanged: false, childStatus: false, asyncComplete: false });

/**
 * 「什么都做不了」。**不要**从 `lib/subagent-control-box.ts` 引那份常量：
 * 那个文件会把 RPC 客户端一起拉进浏览器包，而这里只需要四个字段。
 */
export const ABSENT_SUBAGENT_CONTROL_CAPABILITIES: SubagentControlCapabilities = Object.freeze({
  available: false,
  source: "absent",
  actions: Object.freeze([]) as unknown as SubagentControlAction[],
  events: NO_EVENTS,
});

/**
 * `raw.actions` 是服务端投影后的形状（`lib/subagent-control-box.ts` 的
 * `SubagentControlCapabilities`）；`raw.capabilities{}` 是 pi-subagents
 * `pingData()` 的原始形状。两种都认，但**前者一旦存在就是唯一权威** ——
 * 服务端已经做完「版本 / stale-context」的判断，客户端不再复算。
 *
 * `cost` 在原始形状里是 `{version: 1}`：别的版本意味着账本的字段不是我们投影的
 * 那几个，所以「键在」不等于「能用」。
 */
function advertisesAction(
  raw: Record<string, unknown>,
  bag: Record<string, unknown> | null,
  action: SubagentControlAction,
): boolean {
  if (Array.isArray(raw.actions)) {
    return raw.actions.some((value) => value === action);
  }
  const value = bag?.[action] ?? raw[action];
  if (value === true) return true;
  const record = asRecord(value);
  if (action === "cost") return record !== null && record.version === 1;
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  return record !== null;
}

/**
 * `get_state.subagentControl` / `subagent_capabilities` 的应答 → 客户端能力快照。
 *
 * 任何畸形输入都退化成「不可用」，而不是抛错或猜一半：`available: false` 是正常
 * 答案（没装 pi-subagents / 没有 bridge / bridge 属于别的会话），面板据此**一个
 * 控制按钮都不渲染**。
 */
export function parseControlCapabilities(input: unknown): SubagentControlCapabilities {
  const raw = asRecord(input);
  if (!raw) return ABSENT_SUBAGENT_CONTROL_CAPABILITIES;

  const bag = asRecord(raw.capabilities);
  // An explicit `available` always wins (the server's projected shape). A bare
  // `pingData()` payload has no such field, so absence of the key means "derive
  // it from the advertised capabilities" — never "assume yes".
  const available = raw.available === true || (raw.available === undefined && bag !== null);
  const source = CAPABILITY_SOURCES.find((value) => value === raw.source) ?? "absent";
  const reason = UNAVAILABLE_REASONS.find((value) => value === raw.reason);

  const actions: SubagentControlAction[] = available
    ? SUBAGENT_CONTROL_ACTIONS.filter((action) => advertisesAction(raw, bag, action))
    : [];

  // available 但一条 action 都没广告 = 不能用（与服务端的判断保持一致）。
  if (actions.length === 0) {
    return {
      available: false,
      source,
      ...(reason ? { reason } : { reason: "no-rpc" as const }),
      actions: [],
      events: { ...NO_EVENTS },
    };
  }

  const events = asRecord(raw.events);
  return {
    available: true,
    source,
    ...(reason ? { reason } : {}),
    actions,
    events: {
      jobsChanged: events?.jobsChanged === true,
      childStatus: events?.childStatus === true,
      asyncComplete: events?.asyncComplete === true,
    },
  };
}

export function capabilitiesAllow(
  capabilities: SubagentControlCapabilities | null | undefined,
  action: SubagentControlAction,
): boolean {
  if (!capabilities?.available) return false;
  return capabilities.actions.includes(action);
}

// ── 能力 × 状态 → 动作 ───────────────────────────────────────────────────────

/** `deriveRowActions()` 读的节点事实。`state` 是**已经过 overlay 的**显示状态。 */
export interface SubagentRowNode {
  /** 显示状态：`running` / `queued` / `paused` / `stopping` / … */
  state: string;
  /** 上游节点类型（`subagent` / `workflow` / `step` / `host-step`）。 */
  kind?: string;
  /** 这个 popover 行是否是一个 run 的根节点（`childIndex === 0` / 没有父容器）。 */
  isRoot?: boolean;
}

export interface SubagentRowActions {
  stop: boolean;
  steer: boolean;
  interrupt: boolean;
}

const NO_ACTIONS: SubagentRowActions = Object.freeze({ stop: false, steer: false, interrupt: false });

const LIVE_STATES = new Set(["running", "queued"]);

/**
 * 能力 × 状态 → 这一行能按哪些按钮。**双门控**：能力广告里没有这条 action、
 * 或当前状态不接受它，就为 `false`。
 *
 * - `stop`：`running` / `queued`，或 `paused` 且是 run 根节点（paused 的子步骤
 *   没有可停的进程；只有 run 根能把自己收掉）。
 * - `steer`：`running` / `queued` —— 已经结束的东西没有输入通道。
 * - `interrupt`：`running` 且 `kind !== "workflow"`（workflow 容器没有「当前
 *   步骤」可打断，只有它的 step 子节点有）。
 *
 * `stopping` / `interrupting` 不在任何一条里：**受理之后就按不动了**，直到权威
 * 终态落地（这是「不会重复发 stop」和「不会显示 stopped」的同一份规则）。
 */
export function deriveRowActions(
  node: SubagentRowNode | null | undefined,
  capabilities: SubagentControlCapabilities | null | undefined,
): SubagentRowActions {
  if (!node || !capabilities?.available) return NO_ACTIONS;
  const state = node.state;
  const workflow = node.kind === "workflow";
  return {
    stop: capabilities.actions.includes("stop")
      && (LIVE_STATES.has(state) || (state === "paused" && node.isRoot === true)),
    steer: capabilities.actions.includes("steer") && LIVE_STATES.has(state),
    interrupt: capabilities.actions.includes("interrupt") && state === "running" && !workflow,
  };
}

// ── stop / interrupt 的乐观状态机 ────────────────────────────────────────────

/**
 * 受理之后等权威终态的上限。到点就**降级**成「已请求，仍在运行」（`expired`），
 * 而不是让一行永远钉在 `stopping`：上游可能根本没回终态（detached 收据），
 * 一个永远的 `stopping` 既不能重试也不能解释。
 */
export const SUBAGENT_PENDING_TIMEOUT_MS = 60_000;

/**
 * 权威快照里消失的 run 保留多久。上游清理 run 目录的时序与快照生成有先后，
 * 立刻标 `gone` 会让面板在相邻两次快照之间闪一下。
 */
export const SUBAGENT_GONE_GRACE_MS = 30_000;

/** 权威终态：只有它们能清掉 `stopping` / `interrupting`。 */
export const SUBAGENT_TERMINAL_STATES = ["stopped", "failed", "complete", "completed", "gone"] as const;

export type SubagentPendingAction = "stop" | "interrupt";

/** 一个 run 的本地 overlay。**只承载本地事实**，权威状态另行传入/覆盖。 */
export interface SubagentTargetState {
  runId: string;
  /** 已受理、尚未看到终态的动作；`null` 表示没有在飞的控制请求。 */
  pending: SubagentPendingAction | null;
  /** `pending` 的受理时间（60 s 降级的基准）。 */
  pendingSince: number | null;
  /** 最近一次权威快照里这个 run 的状态。 */
  status: string | null;
  /** 第一次在权威快照里消失的时间（30 s 宽限的基准）。 */
  missingSince: number | null;
  /** 60 s 降级过：动作已请求，但上游没回终态。 */
  expired: boolean;
  /** 最近一次控制请求的失败文案（行内展示，等待下一次成功清掉）。 */
  lastError: string | null;
  /** 最近一条 `subagent_child_status`（就地更新用，不是权威快照）。 */
  childStatus?: { childId?: string; status?: string; ts?: number };
}

export type SubagentTargetMap = ReadonlyMap<string, SubagentTargetState>;

export function createTargetState(runId: string): SubagentTargetState {
  return {
    runId,
    pending: null,
    pendingSince: null,
    status: null,
    missingSince: null,
    expired: false,
    lastError: null,
  };
}

export function isTerminalRunState(state: string | null | undefined): boolean {
  if (typeof state !== "string") return false;
  return (SUBAGENT_TERMINAL_STATES as readonly string[]).includes(state);
}

/**
 * 动作**已受理**：乐观置 `stopping` / `interrupting` 并开始计时。
 *
 * 这里**不**写 `status`：受理回执不是状态观测，权威状态仍然由快照给出。
 */
export function applyAccepted(
  targets: SubagentTargetMap,
  input: { runId: string; action: SubagentPendingAction; now: number },
): Map<string, SubagentTargetState> {
  const previous = targets.get(input.runId) ?? createTargetState(input.runId);
  const next = new Map(targets);
  next.set(input.runId, {
    ...previous,
    pending: input.action,
    pendingSince: Number.isFinite(input.now) ? input.now : Date.now(),
    expired: false,
    lastError: null,
  });
  return next;
}

/** 一次 `subagent_status` 应答能提供的权威事实（只有 run 的身份 + 状态）。 */
export interface SubagentAuthoritativeState {
  runId: string;
  state: string;
}

/**
 * 把权威快照折进 overlay。**只更新已经在跟踪的 run**：从没被操作过的行不需要
 * overlay，凭空造条目只会让 `targets` 变成第二份 run 列表。
 *
 * 顺序是「present → 终态清 pending → 60 s 降级 → 消失宽限」：
 * - present：`status` 更新，`missingSince` 清空；
 * - 终态（`stopped` / `failed` / `complete`）清 `pending` —— **唯一**的清零途径；
 * - 60 s 仍无终态：降级为 `expired`（UI 说「已请求，仍在运行」），按钮重新可用；
 * - 快照里没有：先记住消失时间，过了 30 s 宽限才标 `gone`。
 */
export function applyAuthoritative(
  targets: SubagentTargetMap,
  states: readonly SubagentAuthoritativeState[],
  now: number,
): Map<string, SubagentTargetState> {
  if (targets.size === 0) return new Map(targets);
  const observed = new Map<string, string>();
  for (const state of states) {
    if (typeof state?.runId === "string" && state.runId && typeof state.state === "string") {
      observed.set(state.runId, state.state);
    }
  }

  const next = new Map(targets);
  const at = Number.isFinite(now) ? now : Date.now();
  for (const [runId, target] of targets) {
    const state = observed.get(runId);
    let updated: SubagentTargetState = target;

    if (state !== undefined) {
      updated = { ...updated, status: state, missingSince: null };
      if (updated.pending !== null && isTerminalRunState(state)) {
        updated = { ...updated, pending: null, pendingSince: null, expired: false };
      }
    } else {
      updated = { ...updated, missingSince: target.missingSince ?? at };
    }

    if (
      updated.pending !== null
      && updated.pendingSince !== null
      && at - updated.pendingSince >= SUBAGENT_PENDING_TIMEOUT_MS
    ) {
      updated = { ...updated, pending: null, pendingSince: null, expired: true };
    }

    if (
      state === undefined
      && updated.missingSince !== null
      && at - updated.missingSince >= SUBAGENT_GONE_GRACE_MS
      // 已知终态的 run 不标 `gone`：`gone` 是「我不知道它怎么了」的意思。快照有
      // 界（`omit` / 列表上限），一个已 `stopped` 的 run 从快照里滑出去很正常，
      // 把它写成 `gone` 反而擦掉了一个已经观测到的事实。
      && !isTerminalRunState(updated.status)
    ) {
      updated = { ...updated, status: "gone", pending: null, pendingSince: null, expired: false };
    }

    if (updated !== target) next.set(runId, updated);
  }
  return next;
}

/**
 * `subagent_child_status` 的**就地**更新：只改已经在跟踪的 run。
 *
 * 一条 child-status **不是**权威快照：它说「这个子节点变了」，没说「run 变成
 * 什么了」。所以它只写 `childStatus`（以及权威终态时清 `pending`），绝不据此
 * 猜 run 的状态。
 */
export function applyChildStatus(
  targets: SubagentTargetMap,
  input: { runId?: string; childId?: string; status?: string; ts?: number },
): Map<string, SubagentTargetState> {
  const runId = input?.runId;
  if (typeof runId !== "string" || !runId) return new Map(targets);
  const target = targets.get(runId);
  if (!target) return new Map(targets);
  const next = new Map(targets);
  const updated: SubagentTargetState = {
    ...target,
    childStatus: { childId: input.childId, status: input.status, ts: input.ts },
  };
  next.set(runId, updated);
  return next;
}

/** 控制请求失败：清掉在飞动作并记下文案（行状态回到权威值）。 */
export function rollback(
  targets: SubagentTargetMap,
  runId: string,
  error: string | null,
): Map<string, SubagentTargetState> {
  const target = targets.get(runId);
  if (!target) return new Map(targets);
  const next = new Map(targets);
  next.set(runId, { ...target, pending: null, pendingSince: null, lastError: error });
  return next;
}

/**
 * 这一行**显示成**什么状态。
 *
 * 优先级：`gone`（宽限期已过）→ 在飞动作（`stopping` / `interrupting`）→ 控制面的
 * **终态**观测 → 行列表的权威状态 → overlay 的记录 → `unknown`。
 *
 * 为何终态要跳到行列表前面：`stop` 成功之后，**控制面**已经看到
 * `stopped`/`failed`/`complete`，而面板的行列表（来自会话文件 / 磁盘快照，靠
 * 3 s 轮询刷新）还可能写着 `running`。让旧列表盖住新观测会让行从 `stopping`
 * 回跳到 `running`（一个回合内看起来像“没停住”）。非终态的 overlay 值（`running`
 * 之类）不抢先：行列表那份更新。
 *
 * 永远不会返回 `stopped`：`stopped` 只能来自权威快照（`applyAuthoritative`）。
 */
export function resolveRowStatus(
  target: SubagentTargetState | undefined,
  authoritative: string | null | undefined,
): string {
  if (!target) return authoritative ?? "unknown";
  if (target.status === "gone") return "gone";
  if (target.pending === "stop") return "stopping";
  if (target.pending === "interrupt") return "interrupting";
  if (isTerminalRunState(target.status) && !isTerminalRunState(authoritative ?? null)) {
    return target.status as string;
  }
  return authoritative ?? target.status ?? "unknown";
}

// ── 权威状态提取 ─────────────────────────────────────────────────────────────

function asString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function childExitState(child: Record<string, unknown>): string | null {
  // detached 收据（`exitCode: -2`）不是观测：上游把结果改写了但进程还在，
  // 任何由它推出的终态都是在编故事（AGENTS「A detached subagent receipt is
  // not a status」）。所以 detached 行整个跳过。
  if (child.detached === true) return null;
  if (child.stopped === true) return "stopped";
  const exitCode = typeof child.exitCode === "number" && Number.isFinite(child.exitCode)
    ? child.exitCode
    : null;
  if (exitCode !== null) return exitCode === 0 ? "complete" : "failed";
  if (child.interrupted === true) return "failed";
  return "running";
}

function pushNodeState(
  output: SubagentAuthoritativeState[],
  seen: Set<string>,
  runId: string | null,
  state: string | null,
): void {
  if (!runId || !state || seen.has(runId)) return;
  seen.add(runId);
  output.push({ runId, state });
}

/**
 * `subagent_status` 的投影应答 → 「这些 run 现在是什么状态」。
 *
 * 两个来源：`asyncSnapshot.runs[]`（每个节点自带闭合枚举 `state`）与
 * `snapshot.results[]`（前台子节点，状态要由 `exitCode` / `stopped` 推）。
 * 只做**保守**推断：推不出来的（detached、没有 exitCode 的）跳过，让 60 s
 * 降级去处理，而不是在这里猜一个终态。
 */
export function collectAuthoritativeStates(result: unknown): SubagentAuthoritativeState[] {
  const root = asRecord(result);
  const snapshot = asRecord(root?.snapshot);
  const output: SubagentAuthoritativeState[] = [];
  const seen = new Set<string>();

  pushNodeState(output, seen, asString(snapshot?.runId), snapshot ? snapshotTopState(snapshot) : null);

  const asyncSnapshot = asRecord(snapshot?.asyncSnapshot);
  if (Array.isArray(asyncSnapshot?.runs)) {
    for (const raw of asyncSnapshot.runs) {
      const node = asRecord(raw);
      if (!node) continue;
      pushNodeState(output, seen, asString(node.id), asString(node.state));
    }
  }

  if (Array.isArray(snapshot?.results)) {
    for (const raw of snapshot.results) {
      const child = asRecord(raw);
      if (!child) continue;
      pushNodeState(output, seen, asString(child.runId), childExitState(child));
    }
  }

  return output;
}

/** `snapshot` 顶层的 `stopped` / `isError` 是前台 run 自己的状态线索。 */
function snapshotTopState(snapshot: Record<string, unknown>): string | null {
  if (snapshot.stopped === true) return "stopped";
  if (snapshot.isError === true) return "failed";
  return null;
}

// ── 面板绑定 ─────────────────────────────────────────────────────────────────

/**
 * 面板需要的全部控制面（数据 + 三个动作）。`hooks/useSubagentControl.ts` 返回的
 * 对象满足它，`/smoke` 的假控制面也满足它 —— 面板只认这个形状，不认 hook。
 *
 * `capabilities.available === false`（或整个 binding 为 `null`）时，面板**一个
 * 控制按钮都不渲染**：没装插件的体验与加控制面之前完全一致。
 */
export interface SubagentControlBinding {
  capabilities: SubagentControlCapabilities;
  /** 本地 overlay，键是 run id。只包含被操作过的 run。 */
  targets: SubagentTargetMap;
  /** 正在发控制请求的 run（按钮置灰，不重复发）。 */
  inflight: ReadonlySet<string>;
  cost: SubagentCostSnapshot | null;
  /** 最近一次控制请求的失败文案（行内展示）。 */
  lastError: string | null;
  stop: (runId: string) => void;
  steer: (runId: string, message: string) => void;
  interrupt: (runId: string) => void;
}

// ── 展示 ─────────────────────────────────────────────────────────────────────

/**
 * 金额 → `$0.0123`。四位小数是刻意的：子 agent 的账本常见 $0.00xx，
 * 两位小数会把它们全显示成 `$0.00`。非有限 / 负数按 0 处理（与服务端
 * `pickAmount()` 一致）。
 */
export function formatCostAmount(value: unknown): string {
  const amount = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  return `$${amount.toFixed(4)}`;
}

/** 成本行的三段账，`unresolvedAsyncChildren > 0` 时 `lowerBound` 为真。 */
export interface SubagentCostLine {
  parent: string;
  children: string;
  total: string;
  lowerBound: boolean;
  text: string;
}

export function formatCostLine(cost: SubagentCostSnapshot | null | undefined): SubagentCostLine | null {
  if (!cost) return null;
  const parent = formatCostAmount(cost.parent?.cost);
  const children = formatCostAmount(cost.childTotal?.cost);
  const total = formatCostAmount(cost.total?.cost);
  const lowerBound = (cost.unresolvedAsyncChildren ?? 0) > 0;
  return {
    parent,
    children,
    total,
    lowerBound,
    text: `parent ${parent} · children ${children} · total ${total}${lowerBound ? " (下界)" : ""}`,
  };
}
