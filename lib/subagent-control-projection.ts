/**
 * pi-subagents 控制回包的**纯投影层**：把 RPC 的原始 `data` 变成可以过网络的形状。
 *
 * 三条纪律（每条都有单测，改这里先看 `subagent-control-projection.test.mjs`）：
 *
 * 1. **绝对路径一律不出服务端。** `status` 回包里的 `details.asyncDir` /
 *    `results[].sessionFile`、`cost` 回包里的 `children[].sessionFile`、`ping` 的
 *    `session.cwd|sessionFile` 都是 `/Users/...` 这类真实路径 —— 直接下发等于把服务端
 *    文件系统布局交给浏览器。这里用**白名单**逐字段挑，不是黑名单删：pi-subagents
 *    加一个新路径字段时，投影默认把它丢掉（黑名单会默认下发）。
 * 2. **未知字段丢弃。** 白名单之外的一切（`messages` / `finalOutput` / `task` /
 *    `nativeMachine` / `artifactPaths` …）都不出现在快照里 —— 面板只需要「能控制谁」，
 *    内容由已有的 drill-down 路由负责，那条路径自己有自己的字节预算。
 * 3. **形状收敛，不转发。** 数字非有限值归 0（`usage` 的每个计数都过一遍），列表截断
 *    （普通列表 20、子节点 8），字符串过路径过滤并限长。
 *
 * 依赖纪律：除 `import type` 外零导入（不碰 fs / SDK / 网络），所以 `npm test` 直接加载。
 */

import type {
  SubagentControlEventPayload,
  SubagentControlReceipt,
  SubagentCostChildSnapshot,
  SubagentCostSnapshot,
  SubagentStatusAsyncSnapshot,
  SubagentStatusChildSnapshot,
  SubagentStatusFleetEntrySnapshot,
  SubagentStatusFleetSnapshot,
  SubagentStatusNodeSnapshot,
  SubagentStatusResult,
  SubagentStatusSnapshot,
  SubagentStopReceipt,
  SubagentUsageSnapshot,
} from "./types.ts";

export const PROJECTION_LIMITS = {
  /** 任意列表的上限。 */
  list: 20,
  /** 「一个 run 里的并行子节点」这类列表的上限（比 list 更紧）。 */
  children: 8,
  /** 文案字符上限。 */
  text: 2_048,
  /** async 快照的嵌套深度。 */
  nodeDepth: 4,
  /** 单个标识符（id / childId / agent）字符上限。 */
  id: 200,
  /** 模型名 / 状态名这类短字段上限。 */
  short: 64,
} as const;

/**
 * 绝对路径的样子：`/…` 或 `C:\…` / `\\server\…`，后面至少 8 个非空白非引号字符。
 *
 * 已知副作用：URL（`https://host/path`）的路径段也会变成 `<path>`。这是有意的取舍 ——
 * 这段文案来自扩展，宁可让链接不可读，也不让一个 `error.message` 里的
 * `/Users/me/.pi/agent/...` 落到浏览器（见 `docs/tech-debt.md` 里同类判断）。
 */
const ABSOLUTE_PATH_PATTERN = /(?:[A-Za-z]:)?[\\/][^\s"']{8,}/g;

/** 只做路径替换，不截断。 */
export function stripAbsolutePaths(text: string): string {
  return text.replace(ABSOLUTE_PATH_PATTERN, "<path>");
}

/**
 * 把 RPC 的 `error.message` 变成可以 `expose: true` 的领域错误文案：
 * 去掉绝对路径 + 截到 `maxLength` 字符。
 */
export function redactSubagentText(text: unknown, maxLength: number = PROJECTION_LIMITS.text): string {
  const raw = typeof text === "string" ? text : "";
  if (!raw) return "";
  const stripped = stripAbsolutePaths(raw);
  const limit = Number.isFinite(maxLength) && maxLength > 0
    ? Math.floor(maxLength)
    : PROJECTION_LIMITS.text;
  return stripped.length > limit ? stripped.slice(0, limit) : stripped;
}

// ── 基础取值器 ────────────────────────────────────────────────────────────────
// 每个都返回 `undefined` 表示「字段不在白名单里 / 形状不对」，由调用方决定是丢掉
// 还是换成默认值。**没有一个会原样透传对象**。

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(raw: unknown, maxLength: number = PROJECTION_LIMITS.id): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const stripped = stripAbsolutePaths(trimmed);
  return stripped.length > maxLength ? stripped.slice(0, maxLength) : stripped;
}

function pickId(raw: unknown): string | undefined {
  return pickString(raw, PROJECTION_LIMITS.id);
}

function pickShort(raw: unknown): string | undefined {
  return pickString(raw, PROJECTION_LIMITS.short);
}

function pickNumber(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

/** 非有限 / 负数 / 非数字一律 0：`usage` 的每个计数都走这里。 */
function pickCount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(raw));
}

/** 金额：不是计数，**不能** floor（`cost: 0.5` 必须保持 0.5）。 */
function pickAmount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return 0;
  return raw;
}

function pickBoolean(raw: unknown): boolean | undefined {
  return typeof raw === "boolean" ? raw : undefined;
}

function pickEnum<T extends string>(raw: unknown, allowed: readonly T[]): T | undefined {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : undefined;
}

/** 只保留白名单里的数组元素数量；不是数组就是空。 */
function pickArray(raw: unknown, max: number): unknown[] {
  if (!Array.isArray(raw)) return [];
  return raw.length > max ? raw.slice(0, max) : raw;
}

/** 把 `undefined` 字段整个去掉，而不是写成 `key: undefined`（JSON 一样，但测试更直白）。 */
function defined<T extends Record<string, unknown>>(input: T): T {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value;
  }
  return output as T;
}

function usageSnapshot(raw: unknown): SubagentUsageSnapshot {
  const record = asRecord(raw) ?? {};
  return {
    input: pickCount(record.input),
    output: pickCount(record.output),
    cacheRead: pickCount(record.cacheRead),
    cacheWrite: pickCount(record.cacheWrite),
    cost: pickAmount(record.cost),
    turns: pickCount(record.turns),
  };
}

function pickTokens(raw: unknown): { input: number; output: number; total: number } {
  const record = asRecord(raw) ?? {};
  return {
    input: pickCount(record.input),
    output: pickCount(record.output),
    total: pickCount(record.total),
  };
}

const MODES = ["single", "parallel", "chain", "workflow", "management"] as const;
const CONTEXTS = ["fresh", "fork", "mixed"] as const;
const CHILD_CONTEXTS = ["fresh", "fork"] as const;
const OUTPUT_STATES = ["present", "absent", "unknown"] as const;
const ASYNC_STATES = [
  "queued", "running", "complete", "failed", "partial", "paused", "stopped", "rejected",
] as const;
const ASYNC_KINDS = ["subagent", "workflow", "step", "host-step"] as const;

// ── status ────────────────────────────────────────────────────────────────────

/** One `details.results[]` row: identity + state + usage, no content. */
function projectChild(raw: unknown, fallbackIndex: number): SubagentStatusChildSnapshot | null {
  const record = asRecord(raw);
  if (!record) return null;
  return defined({
    index: (() => {
      const index = pickNumber(record.index);
      return index !== undefined && Number.isInteger(index) && index >= 0 ? index : fallbackIndex;
    })(),
    agent: pickShort(record.agent) ?? "subagent",
    runId: pickId(record.runId),
    workflowKey: pickId(record.workflowKey),
    model: pickShort(record.model),
    requestedModel: pickShort(record.requestedModel),
    thinking: pickShort(record.thinking),
    context: pickEnum(record.context, CHILD_CONTEXTS),
    exitCode: pickNumber(record.exitCode),
    processSignal: pickShort(record.processSignal ?? undefined),
    detached: pickBoolean(record.detached),
    interrupted: pickBoolean(record.interrupted),
    timedOut: pickBoolean(record.timedOut),
    stopped: pickBoolean(record.stopped),
    contextOverflow: pickBoolean(record.contextOverflow),
    outputPartial: pickBoolean(record.outputPartial),
    outputState: pickEnum(record.outputState, OUTPUT_STATES),
    // `error` 是子 agent 的失败文案：可能带路径。
    error: pickString(record.error, PROJECTION_LIMITS.text),
    usage: usageSnapshot(record.usage),
  });
}

function projectFleet(raw: unknown): SubagentStatusFleetSnapshot | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const entries: SubagentStatusFleetEntrySnapshot[] = [];
  for (const item of pickArray(record.entries, PROJECTION_LIMITS.list)) {
    const entry = asRecord(item);
    if (!entry) continue;
    const key = pickId(entry.key);
    const agent = pickShort(entry.agent);
    if (!key || !agent) continue;
    entries.push(defined({
      key,
      agent,
      role: pickShort(entry.role),
      model: pickShort(entry.model),
      effort: pickShort(entry.effort),
      startedAt: pickNumber(entry.startedAt),
      // `goal` 是上游自己已经按 public display 规则清过的调用方面向文本。
      goal: pickString(entry.goal, 512),
      tokens: pickTokens(entry.tokens),
    }));
  }
  return {
    totalActive: pickCount(record.totalActive),
    omitted: pickCount(record.omitted),
    entries,
  };
}

function projectAsyncNode(raw: unknown, depth: number): SubagentStatusNodeSnapshot | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = pickId(record.id);
  const label = pickString(record.label ?? record.name, PROJECTION_LIMITS.short);
  const state = pickEnum(record.state, ASYNC_STATES) ?? pickShort(record.state);
  if (!id || !state) return null;
  const activity = asRecord(record.activity);
  const children = depth <= 0
    ? []
    : pickArray(record.children, PROJECTION_LIMITS.children)
      .map((child) => projectAsyncNode(child, depth - 1))
      .filter((child): child is SubagentStatusNodeSnapshot => child !== null);
  return defined({
    id,
    kind: pickEnum(record.kind, ASYNC_KINDS) ?? pickShort(record.kind) ?? "subagent",
    label: label ?? id,
    state,
    agent: pickShort(record.agent),
    model: pickShort(record.model),
    thinking: pickShort(record.thinking),
    startedAt: pickNumber(record.startedAt),
    updatedAt: pickNumber(record.updatedAt),
    endedAt: pickNumber(record.endedAt),
    activity: activity
      ? defined({
        state: pickShort(activity.state),
        currentTool: pickShort(activity.currentTool),
        turnCount: pickNumber(activity.turnCount),
        toolCount: pickNumber(activity.toolCount),
      })
      : undefined,
    children,
  });
}

function projectAsyncSnapshot(raw: unknown): SubagentStatusAsyncSnapshot | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const omitted = asRecord(record.omitted);
  const runs = pickArray(record.runs, PROJECTION_LIMITS.list)
    .map((run) => projectAsyncNode(run, PROJECTION_LIMITS.nodeDepth))
    .filter((run): run is SubagentStatusNodeSnapshot => run !== null);
  return defined({
    generatedAt: pickNumber(record.generatedAt),
    omitted: omitted
      ? {
        runs: pickCount(omitted.runs),
        children: pickCount(omitted.children),
        byteLimitExceeded: pickBoolean(omitted.byteLimitExceeded) ?? false,
      }
      : undefined,
    runs,
  });
}

/**
 * `status` 的成功回包 → `{ snapshot, text? }`。
 *
 * 原始形状是 `dataFromToolResult()`：`{ text, details: Details, ... }`，另加 bridge
 * 追加的 `fleet` / `asyncSnapshot`。`details` 里的 `asyncDir` / `artifacts.dir` /
 * `truncation.artifactPath` / `results[].sessionFile` 全部不进来。
 */
export function projectStatus(data: unknown): SubagentStatusResult {
  const root = asRecord(data);
  const details = asRecord(root?.details);
  const results: SubagentStatusChildSnapshot[] = [];
  for (const item of pickArray(details?.results, PROJECTION_LIMITS.list)) {
    const child = projectChild(item, results.length);
    if (child) results.push(child);
  }
  const snapshot: SubagentStatusSnapshot = defined({
    mode: pickEnum(details?.mode, MODES),
    runId: pickId(details?.runId ?? root?.runId),
    toolCallId: pickId(details?.toolCallId ?? root?.toolCallId),
    asyncId: pickId(details?.asyncId),
    context: pickEnum(details?.context, CONTEXTS),
    background: pickBoolean(details?.background),
    timedOut: pickBoolean(details?.timedOut),
    stopped: pickBoolean(details?.stopped),
    isError: pickBoolean(root?.isError),
    results,
    fleet: projectFleet(root?.fleet),
    asyncSnapshot: projectAsyncSnapshot(root?.asyncSnapshot),
  });
  const text = redactSubagentText(root?.text);
  return text ? { snapshot, text } : { snapshot };
}

// ── cost ──────────────────────────────────────────────────────────────────────

function projectCostChild(raw: unknown): SubagentCostChildSnapshot | null {
  const record = asRecord(raw);
  if (!record) return null;
  const label = pickString(record.label, 256);
  if (!label) return null;
  return defined({
    label,
    agent: pickShort(record.agent),
    runId: pickId(record.runId),
    usage: usageSnapshot(record.usage),
  });
}

/**
 * `cost` 回包 → 同一份账，但 `children[].sessionFile` 被剥掉。
 *
 * 形状照 `SubagentCostReport`（`pi-subagents/src/slash/subagent-cost.d.ts`）。
 */
export function projectCost(data: unknown): SubagentCostSnapshot {
  const root = asRecord(data);
  const children = pickArray(root?.children, PROJECTION_LIMITS.list)
    .map(projectCostChild)
    .filter((child): child is SubagentCostChildSnapshot => child !== null);
  return {
    version: 1,
    parent: usageSnapshot(root?.parent),
    children,
    childTotal: usageSnapshot(root?.childTotal),
    total: usageSnapshot(root?.total),
    unresolvedAsyncChildren: pickCount(root?.unresolvedAsyncChildren),
  };
}

// ── 控制回执 ──────────────────────────────────────────────────────────────────

const DELIVERY_STATUSES = ["delivered", "queued"] as const;
const STOP_STATES = [
  "stopping", "stopped", "queued", "running", "paused", "complete", "failed",
] as const;

/**
 * `steer` / `interrupt` 回执。
 *
 * `executeChecked()` 把 `AgentToolResult` 转成 `{ text, details }`，所以回执字段在
 * `details` 里；`details.steering` 是 `SteerActionResult`（带 `deliveryStatus`）。
 * 三层都试一遍是刻意的：上游换层不会让 UI 拿到一个空对象。
 */
export function projectControlReceipt(data: unknown): SubagentControlReceipt {
  const root = asRecord(data);
  const details = asRecord(root?.details);
  const steering = asRecord(details?.steering);
  const runId = pickId(root?.runId)
    ?? pickId(details?.runId)
    ?? pickId(steering?.sourceRunId)
    ?? pickId(steering?.replacementRunId);
  const deliveryStatus = pickEnum(root?.deliveryStatus, DELIVERY_STATUSES)
    ?? pickEnum(details?.deliveryStatus, DELIVERY_STATUSES)
    ?? pickEnum(steering?.deliveryStatus, DELIVERY_STATUSES);
  return defined({ ok: true as const, runId, deliveryStatus }) as SubagentControlReceipt;
}

/**
 * `stop` 回执。`state` 原样来自上游，`stopping` **只是受理回执**，不是终止证明 ——
 * 见 `SubagentStopReceipt` 的注释与 `lib/types.ts`。
 */
export function projectStopReceipt(data: unknown): SubagentStopReceipt {
  const root = asRecord(data);
  return defined({
    ok: true as const,
    runId: pickId(root?.runId),
    state: pickEnum(root?.state, STOP_STATES),
    childId: pickId(root?.childId),
  }) as SubagentStopReceipt;
}

// ── 事件 ──────────────────────────────────────────────────────────────────────

/**
 * `subagent:jobs-changed` / `subagent:child-status` / `subagent:async-complete`
 * 的**瘦身**投影。
 *
 * 原始 `child-status` 载荷带着 `asyncDir`（绝对路径）和整段 step 描述；这里只留
 * 「变了什么」需要的身份与状态，客户端收到后应自己去读一次 `subagent_status`
 * （文档要求的做法：订阅 - 读一次 - 变了再读），而不是从这个载荷推断全貌。
 */
export function projectControlEvent(
  event: SubagentControlEventPayload["event"],
  raw: unknown,
): SubagentControlEventPayload | null {
  const record = asRecord(raw);
  // `jobs-changed` 的载荷只有 `{ version: 1 }`；没有 record 也要发一条，
  // 否则客户端会以为订阅没生效。
  if (!record && event !== "jobsChanged") return null;
  const source = record ?? {};
  return defined({
    type: "subagent_control_event" as const,
    event,
    runId: pickId(source.runId),
    childId: pickId(source.childId),
    status: pickShort(source.status),
    agent: pickShort(source.agent),
    stepIndex: (() => {
      const index = pickNumber(source.stepIndex);
      return index !== undefined && Number.isInteger(index) && index >= 0 ? index : undefined;
    })(),
    ts: pickNumber(source.ts),
  }) as SubagentControlEventPayload;
}
