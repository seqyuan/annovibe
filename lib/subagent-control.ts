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
import { parseSubagentCeilingSnapshot, type SubagentCeilingSnapshotWire } from "./subagent-ceiling-model.ts";
import { SUBAGENT_LIVE_RUN_STATES, SUBAGENT_TERMINAL_RUN_STATES } from "./subagent-run-states.ts";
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

  // 能力上限：**同一份闭集投影**同时跑在服务端（`lib/subagent-control-box.ts`）和这里，
  // 所以“上限没生效”能零额外请求到达面板。`null` / 缺席 = 未接线（不画提示行）。
  const ceiling = parseSubagentCeilingSnapshot(raw.ceiling);

  // available 但一条 action 都没广告 = 不能用（与服务端的判断保持一致）。
  if (actions.length === 0) {
    return {
      available: false,
      source,
      ...(reason ? { reason } : { reason: "no-rpc" as const }),
      actions: [],
      events: { ...NO_EVENTS },
      ceiling,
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
    ceiling,
  };
}

export function capabilitiesAllow(
  capabilities: SubagentControlCapabilities | null | undefined,
  action: SubagentControlAction,
): boolean {
  if (!capabilities?.available) return false;
  // 纵深防御（审计 R6-F7）：`actions` 由网络来的形状给，畸形时 `.includes` 会抛
  // TypeError，而面板**没有**自己的 error boundary —— 一次渲染期抛错会冒到
  // `app/error.tsx` 的路由边界，整个 app shell 被换成一页「服务似乎挂了」。
  // 没有数组 = 没有广告 = 不能用，与 `available: false` 同一个答案。
  if (!Array.isArray(capabilities.actions)) return false;
  return capabilities.actions.includes(action);
}

// ── 能力 × 状态 → 动作 ───────────────────────────────────────────────────────

/** `deriveRowActions()` 读的节点事实。`state` 是**已经过 overlay 的**显示状态。 */
export interface SubagentRowNode {
  /** 显示状态：`running` / `queued` / `paused` / `stopping` / … */
  state: string;
  /** 上游节点类型（`subagent` / `workflow` / `step` / `host-step`）。 */
  kind?: string;
  /**
   * 这个 popover 行是否是一个 run 的根节点（`childIndex === 0` / 没有父容器）。
   *
   * 0.8.192 起**没有任何规则读它** —— 以前「paused 的 run 根可停」是唯一用途，而
   * paused 改成终态后 stop 不再区分根/子（见 `lib/subagent-run-states.ts` 的
   * 「paused 是终态」）。保留是因为调用方手上本来就有这个事实（删掉只是噪音），
   * 但要加“只有根才能……”的规则前，先想清楚它是否真能观测到差异。
   */
  isRoot?: boolean;
}

export interface SubagentRowActions {
  stop: boolean;
  steer: boolean;
  interrupt: boolean;
}

const NO_ACTIONS: SubagentRowActions = Object.freeze({ stop: false, steer: false, interrupt: false });

/**
 * 仍然可能变化的显示状态（`running` / `queued`），**从唯一状态表派生**。
 *
 * 这里曾经手写 `new Set(["running", "queued"])`（审计 R6-F6 数出来的第三份），
 * 而派生的 `SUBAGENT_LIVE_RUN_STATES` 全仓库零引用 —— 再加一个非终态状态时
 * `stop` 按钮会**静默消失**，正好是「派生」想要防的漂移。`paused` 不在里面：它是
 * 终态（0.8.192 与上游 `terminalState()` 对齐，见 `lib/subagent-run-states.ts`）。
 */
const LIVE_STATES: ReadonlySet<string> = new Set<string>(SUBAGENT_LIVE_RUN_STATES);

/**
 * 能力 × 状态 → 这一行能按哪些按钮。**双门控**：能力广告里没有这条 action、
 * 或当前状态不接受它，就为 `false`。
 *
 * - `stop`：`running` / `queued`（`LIVE_STATES`）。**`paused` 不在里面** ——
 *   上游把 paused 当终态并为它写 `endedAt`，对 paused 发 stop 的受理回执永远等不到
 *   一个「非 paused」的权威状态，行就灰满 60 s 再变回可点，形成永久循环
 *   （审计 R6-F1 实测）。裁决写在 `lib/subagent-run-states.ts` 的「paused 是终态」
 *   一节：选「与上游对齐」而不是「只删这一条」，因为后者挡不住
 *   「stop 一个 running、上游把它变成 paused」那条路。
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
    stop: capabilitiesAllow(capabilities, "stop") && LIVE_STATES.has(state),
    steer: capabilitiesAllow(capabilities, "steer") && LIVE_STATES.has(state),
    interrupt: capabilitiesAllow(capabilities, "interrupt") && state === "running" && !workflow,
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

/**
 * 权威终态：只有它们能清掉 `stopping` / `interrupting`。
 *
 * 列表**从 `lib/subagent-run-states.ts` 那张唯一状态表派生**（`terminal: true`
 * 的那些）。上一版在这里另写了一份，结果上游的 `rejected` / `partial` 漏了 ——
 * 被拒绝或「结束但有缺」的 run 会停在 `stopping` 60 s 且按钮全灰（审计 R4-F4）。
 * `partial` 是终态的理由：它表示「已经结束，只是有缺」；`rejected` 是「从来没跑过，
 * 也不会再变」；`paused` 同理（上游 `terminalState()` 也为它写 `endedAt`，见
 * `lib/subagent-run-states.ts` 的「paused 是终态」）。
 */
export const SUBAGENT_TERMINAL_STATES: readonly string[] = SUBAGENT_TERMINAL_RUN_STATES;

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
): SubagentTargetMap {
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
 * 顺序是「present → 终态清 pending → 消失宽限 → 60 s 降级」：
 * - present：`status` 更新，`missingSince` 清空；
 * - 终态（`SUBAGENT_TERMINAL_STATES`：`stopped` / `failed` / `complete` /
 *   `partial` / `paused` / `rejected` / `completed` / `gone`）清 `pending` **与**
 *   `expired`；
 * - 快照里没有：先记住消失时间，过了 30 s 宽限才标 `gone`（那条路径也清 `pending`）；
 * - 60 s 仍无终态：`expirePending()` 降级为 `expired`（UI 说「已请求，仍在运行」），
 *   按钮重新可用。
 *
 * 清 `pending` 的路径因此有**三条**（终态 / gone 宽限 / 60 s 降级），不是一条 ——
 * 上一版注释写「唯一」，是错的（审计 R5-N5a）。前两条在这里，第三条在
 * `expirePending()`，后者也由面板的定时器独立驱动（status 一直失败时也能降级）。
 *
 * **无变化时返回同一个 `Map` 引用**：`hooks/useSubagentControl.ts` 每条
 * `jobs-changed` 都会 `setTargets()`，返回新引用就等于把整窗聊天区按事件速率
 * 重渲染（审计 R4-F2）。
 */
export function applyAuthoritative(
  targets: SubagentTargetMap,
  states: readonly SubagentAuthoritativeState[],
  now: number,
): SubagentTargetMap {
  if (targets.size === 0) return targets;
  const observed = new Map<string, string>();
  for (const state of states) {
    if (typeof state?.runId === "string" && state.runId && typeof state.state === "string") {
      observed.set(state.runId, state.state);
    }
  }

  const next = new Map(targets);
  const at = Number.isFinite(now) ? now : Date.now();
  let changed = false;
  for (const [runId, target] of targets) {
    const state = observed.get(runId);
    let updated: SubagentTargetState = target;

    if (state !== undefined) {
      // 只在真的变了的时候新建对象：每条 `jobs-changed` 都读一次 status，
      // 无条件铺对象会让「什么都没变」也变成一次整窗重渲染（审计 R4-F2）。
      if (target.status !== state || target.missingSince !== null) {
        updated = { ...updated, status: state, missingSince: null };
      }
      // 终态到就**无条件**清 `expired`（审计 R6-F3）：`pending` 与 `expired` 是
      // 两个字段，不要互相做条件。60 s 降级（`expirePending()`）已经把 `pending`
      // 置空并写 `expired: true`，所以「先降级、后终态」这个顺序（定时器与 status
      // 应答的竞争，而不是边角）会让行同时显示 `stopped` 与「已请求，仍在运行」，
      // 而且永远不消 —— 面板那一行只看 `target.expired`。
      if (isTerminalRunState(state) && (updated.pending !== null || updated.expired)) {
        updated = { ...updated, pending: null, pendingSince: null, expired: false };
      }
    } else if (target.missingSince === null) {
      updated = { ...updated, missingSince: at };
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

    if (updated !== target) {
      next.set(runId, updated);
      changed = true;
    }
  }
  // 60 s 降级只有一份实现（`expirePending`）：它同时是面板定时器的入口，所以
  // 「status 一直失败」时那条降级也照样会发生。它无事可做时返回同一引用，所以
  // `changed === false` 时下面这行仍然返回**原来那个 Map**（无变化 → 不重渲染）。
  return expirePending(changed ? next : targets, at);
}

/**
 * `subagent_child_status` 的**就地**更新：只改已经在跟踪的 run。
 *
 * 一条 child-status **不是**权威快照：它说「这个子节点变了」，没说「run 变成
 * 什么了」。所以它只写 `childStatus`，**不碰 `pending`、也不写 `status`** ——
 * 「子节点停了」不等于「这个 run 到终态了」，清 `pending` 只能来自
 * `applyAuthoritative()`（终态 / gone 宽限）与 `expirePending()`（60 s 降级）。
 *
 * 上一版注释在这里写了「以及权威终态时清 pending」，但实现从来没做过（行为是
 * **对的**，注释是错的；审计 R4-F7）。谁要真的加那条行为，先读 `applyAuthoritative`
 * 的三条清零路径。
 *
 * 无变化（未知 run / 同样的 childStatus）返回**同一个 `Map` 引用**。
 */
export function applyChildStatus(
  targets: SubagentTargetMap,
  input: { runId?: string; childId?: string; status?: string; ts?: number },
): SubagentTargetMap {
  const runId = input?.runId;
  if (typeof runId !== "string" || !runId) return targets;
  const target = targets.get(runId);
  if (!target) return targets;
  const previousStatus = target.childStatus;
  if (
    previousStatus
    && previousStatus.childId === input.childId
    && previousStatus.status === input.status
    && previousStatus.ts === input.ts
  ) {
    return targets;
  }
  const next = new Map(targets);
  const updated: SubagentTargetState = {
    ...target,
    childStatus: { childId: input.childId, status: input.status, ts: input.ts },
  };
  next.set(runId, updated);
  return next;
}

/**
 * 60 s 降级：`pending` 挂了超过 `SUBAGENT_PENDING_TIMEOUT_MS` 就不再指望上游回
 * 终态，置 `expired`（UI 显示「已请求，仍在运行」，按钮重新可用）。
 *
 * 为什么它必须独立于 `subagent_status`：降级原本只在 `applyAuthoritative()` 里算，
 * 而那个函数只有**成功的** status 读才会调用 —— status 一直失败时行会永久停在
 * `stopping`，按钮全灰（审计 R4-F1 的副作用）。`hooks/useSubagentControl.ts` 因此
 * 另有一个**不依赖 RPC** 的定时器直接调本函数。
 *
 * 无事可做时返回**同一个 `Map` 引用**（同上：不制造无意义的重渲染）。
 */
export function expirePending(
  targets: SubagentTargetMap,
  now: number,
): SubagentTargetMap {
  if (targets.size === 0) return targets;
  const at = Number.isFinite(now) ? now : Date.now();
  let changed = false;
  const next = new Map(targets);
  for (const [runId, target] of targets) {
    if (target.pending === null || target.pendingSince === null) continue;
    if (at - target.pendingSince < SUBAGENT_PENDING_TIMEOUT_MS) continue;
    next.set(runId, { ...target, pending: null, pendingSince: null, expired: true });
    changed = true;
  }
  return changed ? next : targets;
}

/**
 * 下一次需要降级的时刻（epoch ms），没有在飞的 `pending` 时 `null`。
 * 面板的定时器用它决定「多久之后再看一眼」，而不是每 60 s 空转一次。
 */
export function nextPendingExpiry(targets: SubagentTargetMap): number | null {
  let earliest: number | null = null;
  for (const target of targets.values()) {
    if (target.pending === null || target.pendingSince === null) continue;
    const deadline = target.pendingSince + SUBAGENT_PENDING_TIMEOUT_MS;
    if (earliest === null || deadline < earliest) earliest = deadline;
  }
  return earliest;
}

/** 控制请求失败：清掉在飞动作并记下文案（行状态回到权威值）。 */
export function rollback(
  targets: SubagentTargetMap,
  runId: string,
  error: string | null,
): SubagentTargetMap {
  const target = targets.get(runId);
  if (!target) return targets;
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
 * **从不凭空返回** `stopped`：`stopped` 只来自权威快照（`applyAuthoritative` 写进
 * `status` 后由这里原样返回）。上一版注释写的是「永远不会返回 `stopped`」，那是
 * 字面假话 —— `resolveRowStatus(undefined, "stopped")` 就是 `"stopped"`（审计 R5-N5b）。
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
  /**
   * 面板上那一行「重试」：`subagent_status` 失败后**不会**自动重试（那会变成
   * 3.7 请求/秒），所以人必须有一个按钮。`null` 的 binding 就没有这条。
   */
  retryStatus: () => void;
}

// ── 展示 ─────────────────────────────────────────────────────────────────────

/**
 * 金额 → `$0.0123`。四位小数是刻意的：子 agent 的账本常见 $0.00xx，
 * 两位小数会把它们全显示成 `$0.00`。非有限 / 负数按 0 处理（与服务端
 * `pickAmount()` 一致）。
 *
 * `MAX_COST_AMOUNT` 是一个**显示**上限，不是经济判断：`toFixed()` 在 |x| ≥ 1e21 时
 * 退回指数写法（`$1e+21`），那是任何账本都读不出来的数字，而账本是最容易被截图
 * 引用的东西（审计 R6-F8）。钳在 1e15 之后 `toFixed(4)` 永远给十进制，而且这个值
 * 仍远在 `Number.MAX_SAFE_INTEGER` 之内（4 位小数不丢精度）。
 */
export const MAX_COST_AMOUNT = 1e15;

/** 一个成本字段的数值形态：非有限 / 非正 → 0，超过显示上限 → 钳住。 */
function costAmount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(value, MAX_COST_AMOUNT);
}

export function formatCostAmount(value: unknown): string {
  return `$${costAmount(value).toFixed(4)}`;
}

/** 成本行的三段账，`unresolvedAsyncChildren > 0` 时 `lowerBound` 为真。 */
export interface SubagentCostLine {
  parent: string;
  children: string;
  total: string;
  lowerBound: boolean;
  text: string;
}

/**
 * The cost ledger the panel may print, or `null`.
 *
 * Audit F6: the ledger used to render whenever `control.cost` was non-null, while
 * every button next to it was gated on `capabilities.actions` — so a stale cost
 * snapshot (installed-then-removed extension, or the smoke fixture) produced a
 * `$` line under "no capabilities". The panel calls this instead, and the test
 * below pins the gate rather than the formatting.
 */
export function visibleCostLine(
  capabilities: SubagentControlCapabilities | null | undefined,
  cost: SubagentCostSnapshot | null | undefined,
): SubagentCostLine | null {
  if (!capabilitiesAllow(capabilities, "cost")) return null;
  return formatCostLine(cost);
}

// ── 能力上限的提示行 ─────────────────────────────────────────────────────────

/** 提示的语气：ok = 真的在强制；warn = 应该有约束而没有；muted = 本来就不该有。 */
export type SubagentCeilingHintTone = "ok" | "warn" | "muted";

export interface SubagentCeilingHint {
  text: string;
  tone: SubagentCeilingHintTone;
}

/** 文案前缀，单独导出是为了让测试与面板不会各写一份。 */
export const SUBAGENT_CEILING_HINT_PREFIX = "子 agent 能力上限：";
/**
 * Appended when an enforced ceiling excludes `read`: agents that load skills lazily
 * fail to launch rather than starting with fewer tools, so the user has to be told
 * *before* the launch, not after the error.
 */
export const SUBAGENT_CEILING_READ_EXCLUDED = "（父会话未开 read：需要读取 skill 的子 agent 会启动失败）";

/**
 * `denyExtensions: true` 时接在后面的一句（项目未信任 → 子 agent 不继承扩展 / `mcp:`）。
 *
 * 只描述**已被注册的 ceiling**里那个字段：语义是“pi-subagents 收到 `denyExtensions: true`”，
 * 不是“这些扩展已经停了”（扩展根本没被加载 ≠ 被拦）。这也是它只出现在 `enforce +
 * registered` 那一支的原因：另外两种状态里没有任何注册可描述。
 */
export const SUBAGENT_CEILING_EXTENSIONS_CLOSED = "（项目未信任：扩展与 MCP 对子 agent 关闭）";

/**
 * 「上限到底生效了没有」一句话。
 *
 * 为什么这不是“再一个状态条”：ceiling 的失败模式是 **fail-open** —— loader 坏掉时
 * 子 agent 照旧拿到全部工具，而唯一的痕迹是 `get_state` 里一个 JSON 字段和一行
 * `console.warn`。用户不会去翻 JSON，所以这个事实必须画在面板上。
 * 反之 `dry-run`/`off` 是**默认**，也不是错误：它们是 muted，不是红色告警 ——
 * 把默认状态画成告警会让告警变成背景噪声。
 *
 * 六种输入（全部钉在 `subagent-control.test.mjs`）：
 *
 * | mode | status | 文案 | tone |
 * |---|---|---|---|
 * | `off` | — | `子 agent 能力上限：关闭` | muted |
 * | `dry-run` | — | `子 agent 能力上限：dry-run（只记录，未强制）` | muted |
 * | `enforce` | `registered` | `子 agent 能力上限：已强制 · N 个工具` | ok |
 * | `enforce` | `not-synced` | `子 agent 能力上限：未生效（enforce 已开启但尚未同步）` | **warn** |
 * | `enforce` | `too-old`/`unavailable`/`failed` | `子 agent 能力上限：不可用（<闭集短码>）` | **warn** |
 * | *anything else* | — | 不画（`null`） | — |
 *
 * “anything else”包括：`null`/`undefined`（未接线 —— 没装 pi-subagents 的体验必须
 * 与加 ceiling 之前一模一样）、畸形对象、以及 `enforce` 配一个不自洽的状态
 * （`off` / `dry-run`：服务端永远不会那样组合，静默不画比猜一个文案安全）。
 *
 * 绝不抛：这段代码在渲染期跑，而面板**没有**自己的 error boundary，一次抛错会冒到
 * `app/error.tsx` 把整个 app shell 换成“服务似乎挂了”。
 */
export function describeCeilingHint(
  ceiling: SubagentCeilingSnapshotWire | null | undefined,
): SubagentCeilingHint | null {
  const view = parseSubagentCeilingSnapshot(ceiling);
  if (!view) return null;
  const prefix = SUBAGENT_CEILING_HINT_PREFIX;
  if (view.mode === "off") return { text: `${prefix}关闭`, tone: "muted" };
  if (view.mode === "dry-run") {
    return { text: `${prefix}dry-run（只记录，未强制）`, tone: "muted" };
  }
  // mode === "enforce"：只有这一支可能真的在约束子 agent。
  switch (view.status) {
    case "registered": {
      // `denyExtensions` 只在**真的注册了**这一支后面补一句：dry-run 什么都没注册、
      // not-synced 也没有 handle，那两处说“扩展已关闭”都是谎话（它们已经各自有一句说明）。
      const extensions = view.denyExtensions ? SUBAGENT_CEILING_EXTENSIONS_CLOSED : "";
      // `read` 是特例：排除它时 pi-subagents 会让**需要懒加载 skill 的 agent 直接 launch 失败**
      // （`… excludes required tool 'read' for lazy skill loading.`）。计数为 0 不是同一个信号
      // —— 空清单只对带 skill 的 agent 才是致命的 —— 所以这里按 `allowsRead` 单独说一句，
      // 而且必须在**失败发生之前**说（tech-debt §23 第 5 条）。
      if (view.allowsRead === false) { // tri-state: only a definite `false` warns
        return {
          text: `${prefix}已强制 · ${view.allowedTools} 个工具${extensions}${SUBAGENT_CEILING_READ_EXCLUDED}`,
          tone: "warn",
        };
      }
      return { text: `${prefix}已强制 · ${view.allowedTools} 个工具${extensions}`, tone: "ok" };
    }
    case "not-synced":
      // enforce 已开、但此刻在 pi-subagents 的注册表里没有任何 handle：
      // 子 agent 还是拿到全部工具。这是**唯一**必须用 warn 说的 fail-open 窗口。
      return { text: `${prefix}未生效（enforce 已开启但尚未同步）`, tone: "warn" };
    case "too-old":
    case "unavailable":
    case "failed":
      return { text: `${prefix}不可用（${view.reason ?? view.status}）`, tone: "warn" };
    default:
      return null;
  }
}

/** 面板错误条要画什么；`null` = 不画。 */
export interface SubagentControlNotice {
  /** 已经拼好的用户可见文案。 */
  message: string;
  /** `true` 才画「重试」按钮；`false` 是一行静态说明（按钮按了也不会有请求）。 */
  retryable: boolean;
}

/** 通道不可用时那一行静态说明的文案（没有按钮）。 */
export const SUBAGENT_UNAVAILABLE_NOTICE = "pi-subagents 未安装或不可用";

/**
 * 控制面的错误条策略 —— 一个纯决策，所以它可以被单测钉住（审计 R6-F4 这条路径
 * 一个断言都没有）。
 *
 * 两种情况必须分开：
 *
 * - **通道不可用**（501 `SUBAGENT_UNAVAILABLE` / 能力快照缺失）：不可重试。
 *   `retryStatus()` 的第二行就是能力门控，能力撤了它连 `setLastError(null)` 都
 *   不做 —— 画一个按钮就是**死按钮**，而它会是面板上唯一还活着的控件（其他按钮
 *   都随能力一起消失），那片红框也永远消不掉。
 * - **其余失败**（504 / 502 / 404 / 409 / 500）：可重试。控制器失败即挂起、
 *   不会自动重试（那会变成 3.7 请求/秒），人必须有一个按钮。
 *
 * `lastError` 为 `null` 时不画：没有失败的请求就没有错误条。
 */
export function controlErrorNotice(
  capabilities: SubagentControlCapabilities | null | undefined,
  lastError: string | null | undefined,
): SubagentControlNotice | null {
  const message = typeof lastError === "string" ? lastError.trim() : "";
  if (!message) return null;
  if (!capabilitiesAllow(capabilities, "status")) {
    return { message: SUBAGENT_UNAVAILABLE_NOTICE, retryable: false };
  }
  return { message: `控制请求失败：${message}`, retryable: true };
}

export function formatCostLine(cost: SubagentCostSnapshot | null | undefined): SubagentCostLine | null {
  if (!cost) return null;
  const parentValue = costAmount(cost.parent?.cost);
  const childrenValue = costAmount(cost.childTotal?.cost);
  // `total` 缺失时回退到 `parent + children`（审计 R6-F8）：今天的 `projectCost()`
  // 恒写 `total`，所以这只在投影被绕过 / 上游改了字段时出现 —— 而那时打印
  // `total $0.0000` 配上 `parent $1.0000`，等于把账本读成「白跑」。判定看字段**在不在**
  // （有限数），不看值大不大：上游明确报 0 就照抄 0。
  const totalDeclared = typeof cost.total?.cost === "number" && Number.isFinite(cost.total.cost);
  const parent = formatCostAmount(cost.parent?.cost);
  const children = formatCostAmount(cost.childTotal?.cost);
  const total = formatCostAmount(totalDeclared ? cost.total?.cost : parentValue + childrenValue);
  const lowerBound = (cost.unresolvedAsyncChildren ?? 0) > 0;
  return {
    parent,
    children,
    total,
    lowerBound,
    text: `parent ${parent} · children ${children} · total ${total}${lowerBound ? " (下界)" : ""}`,
  };
}
