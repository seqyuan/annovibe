/**
 * 一个会话的**子 agent 控制面**：能力探测 + 四个控制方法 + 事件转发。
 *
 * 它坐在 `lib/subagent-rpc-client.ts`（传输）与 `lib/subagent-control-commands.ts`
 * （HTTP 语义）之间，只做三件事：
 *
 * 1. **能力只来自证据，不猜版本号**：`subagents:rpc:v1:ready` 的载荷，或者一次
 *    `ping` 的应答。`ping` 回的 `methods[]` / `capabilities{}` / `events{}` 就是
 *    pi-subagents 自己的能力广告（`src/extension/rpc.js` `pingData()`）。
 *    `ready` 在 `session_start` 之后才发，`ping` 在没有会话时也能答（`session: {}`），
 *    所以两条路都要：先订 `ready`，首次用到时还没收到就主动 `ping` 一次。
 * 2. **stale-context 是真实存在的情况**：bridge 用**它自己扩展实例**的
 *    `state.lastUiContext` 回话。`ping.session.sessionId` 与这个 wrapper 的
 *    sessionId 不一致时，回话的是别人的会话 —— 必须判 `available: false`，
 *    而不是照着一个错的 run 列表发 `steer`。`session` 为空（会话还没起来）不算 stale。
 * 3. **事件按广告的名字订阅，绝不按猜的名字**：`ping.events` 里没有的 key 不订；
 *    名字取到的才订，且只订一次。事件载荷进 `emit()` 之前先过投影（原始
 *    `child-status` 带 `asyncDir` 绝对路径）。
 *
 * 这一层**不构造 HTTP 状态**：RPC 的三个错误类原样上抛，由 commands 层映射成
 * 501/504/409/404/422（`lib/subagent-control-commands.ts`）。它也不 stop 任何后台
 * 子 agent —— `dispose()` 只让 in-flight 请求立刻失败。
 */

import {
  createSubagentRpcClient,
  SUBAGENT_RPC_READY_EVENT,
  SubagentRpcRemoteError,
  SubagentRpcTimeoutError,
  SubagentRpcUnavailableError,
  type SubagentEventBus,
} from "./subagent-rpc-client.ts";
import {
  projectControlEvent,
  projectControlReceipt,
  projectCost,
  projectStatus,
  projectStopReceipt,
} from "./subagent-control-projection.ts";
import { parseSubagentCeilingSnapshot } from "./subagent-ceiling-model.ts";
import type {
  SubagentControlAction,
  SubagentControlCapabilities,
  SubagentControlEventPayload,
  SubagentControlReceipt,
  SubagentCostSnapshot,
  SubagentStatusResult,
  SubagentStopReceipt,
} from "./types.ts";

/**
 * 每个方法的预算。按方法给而不是一个值：
 * `ping` 只是问「在不在」，1.5 s 足够；`steer/stop` 要走执行器并落盘，15 s 是给
 * 磁盘/进程操作的上限，不是给 UI 的。
 */
export const SUBAGENT_CONTROL_TIMEOUTS = {
  ping: 1_500,
  status: 4_000,
  cost: 6_000,
  control: 15_000,
} as const;

/**
 * 「什么都做不了」的能力快照。`get_state` 在 box 还没探测过时返回它。
 * 冻结：它是共享常量，被某个调用方改一下就会污染所有会话的 `get_state`。
 */
export const ABSENT_SUBAGENT_CAPABILITIES: SubagentControlCapabilities = Object.freeze({
  available: false,
  source: "absent",
  actions: Object.freeze([]) as unknown as SubagentControlAction[],
  events: Object.freeze({ jobsChanged: false, childStatus: false, asyncComplete: false }),
});

export interface SubagentControlBoxInput {
  bus: SubagentEventBus;
  /** 这个 wrapper 的会话 id；`ping.session.sessionId` 要跟它比。 */
  sessionId: string;
  /** 转发事件（`AgentSessionWrapper.emit`）。回调抛错不能影响扩展的 emit 循环。 */
  emit: (event: Record<string, unknown>) => void;
  /**
   * 能力上限的快照（`subagentCeilingSnapshot(box)`，读内存、零 RPC）。
   *
   * 为什么搭在能力应答上而不是只留在 `get_state`：面板本来就会因为**打开抽屉**
   * 发一次 `subagent_capabilities`，所以“上限没生效”这个事实能零额外请求到达 UI。
   * 缺省 = 未接线，`ceiling` 字段为 `null`（面板不画那一行）。
   */
  ceiling?: () => unknown;
}

export interface SubagentControlTarget {
  id?: string;
  index?: number;
}

export interface SubagentControlBox {
  /** 第一次可能主动 ping 一次；之后返回缓存（`ready` 到达会刷新它）。 */
  capabilities(): Promise<SubagentControlCapabilities>;
  /** 不发 RPC 的当前值；`get_state` 用它，避免每次读状态都打一次 ping。 */
  peekCapabilities(): SubagentControlCapabilities;
  status(target?: SubagentControlTarget): Promise<SubagentStatusResult>;
  steer(input: {
    id: string;
    message: string;
    index?: number;
    mode?: "steer" | "follow_up" | "auto";
  }): Promise<SubagentControlReceipt>;
  interrupt(input: { id: string; index?: number }): Promise<SubagentControlReceipt>;
  stop(input: { id: string; childId?: string; index?: number }): Promise<SubagentStopReceipt>;
  cost(): Promise<SubagentCostSnapshot>;
  /** in-flight 请求立刻失败（不等 15 s 预算）并停掉全部订阅；不 stop 任何子 agent。 */
  dispose(reason: string): void;
  isDisposed(): boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const ACTION_CAPABILITY_KEYS: ReadonlyArray<[SubagentControlAction, string]> = [
  ["status", "status"],
  ["steer", "steer"],
  ["interrupt", "interrupt"],
  ["stop", "stop"],
  ["cost", "cost"],
];

/** `capabilities.cost` 是 `{version:1}`，`capabilities.status` 是 `true` —— 两者都算「有」。 */
function hasCapability(capabilities: Record<string, unknown>, key: string): boolean {
  const value = capabilities[key];
  if (value === true) return true;
  if (typeof value === "number") return value > 0;
  const record = asRecord(value);
  return record !== null;
}

/**
 * `ready` 载荷与 `ping` 应答是**同一个形状**（`pingData()`），所以一个解析器。
 *
 * 返回 `null` 表示载荷是畸形的（没有 `version` / 没有 `capabilities`）：调用方应丢弃，
 * 不能让一条半截载荷把能力缓存成「不可用」。
 */
function parseCapabilities(
  payload: unknown,
  source: SubagentControlCapabilities["source"],
  sessionId: string,
): SubagentControlCapabilities | null {
  const root = asRecord(payload);
  if (!root) return null;
  if (root.version !== 1) return null;
  const capabilities = asRecord(root.capabilities);
  if (!capabilities) return null;

  const actions = ACTION_CAPABILITY_KEYS
    .filter(([, key]) => hasCapability(capabilities, key))
    .map(([action]) => action);

  const events = asRecord(root.events);
  const advertised = {
    jobsChanged: typeof events?.jobsChanged === "string" && events.jobsChanged.length > 0,
    childStatus: typeof events?.childStatus === "string" && events.childStatus.length > 0,
    asyncComplete: typeof events?.asyncComplete === "string" && events.asyncComplete.length > 0,
  };

  // stale-context：bridge 回的**另一个**会话。`session: {}` 只表示扩展还没有
  // ctx（会话没起来），不是 stale —— 这时 status 会回 `no_active_session`。
  const session = asRecord(root.session);
  const answeredSessionId = typeof session?.sessionId === "string" && session.sessionId
    ? session.sessionId
    : null;
  if (answeredSessionId !== null && answeredSessionId !== sessionId) {
    return {
      available: false,
      source,
      reason: "stale-context",
      actions: [],
      events: { jobsChanged: false, childStatus: false, asyncComplete: false },
    };
  }

  const available = actions.length > 0;
  return {
    available,
    source,
    ...(available ? {} : { reason: "no-rpc" as const }),
    actions: available ? actions : [],
    events: available ? advertised : { jobsChanged: false, childStatus: false, asyncComplete: false },
  };
}

function absentCapabilities(
  reason: NonNullable<SubagentControlCapabilities["reason"]>,
): SubagentControlCapabilities {
  return {
    available: false,
    source: "absent",
    reason,
    actions: [],
    events: { jobsChanged: false, childStatus: false, asyncComplete: false },
  };
}

/** 广告的事件名（channel），只取 `ping.events` 里真的有字符串的那几个。 */
function advertisedEventChannels(
  payload: unknown,
): Array<[SubagentControlEventPayload["event"], string]> {
  const root = asRecord(payload);
  const events = asRecord(root?.events);
  const channels: Array<[SubagentControlEventPayload["event"], string]> = [];
  const add = (kind: SubagentControlEventPayload["event"], value: unknown): void => {
    if (typeof value === "string" && value) channels.push([kind, value]);
  };
  add("jobsChanged", events?.jobsChanged);
  add("childStatus", events?.childStatus);
  add("asyncComplete", events?.asyncComplete);
  return channels;
}

export function createSubagentControlBox(input: SubagentControlBoxInput): SubagentControlBox {
  const { bus, sessionId, emit } = input;
  const client = createSubagentRpcClient({ bus });
  const unsubscribers: Array<() => void> = [];

  /**
   * 把上限快照挂到能力应答上。**每次都重新读**（盒子内是纯内存），并且只走投影：
   * 闭集、计数、无路径 —— 与 `lib/subagent-control-projection.ts` 同一条规则。
   * 读快照抛错不能弄坏一个轮询端点，所以整块吞成 `null`（= 未接线）。
   */
  function withCeiling(capabilities: SubagentControlCapabilities): SubagentControlCapabilities {
    if (!input.ceiling) return capabilities;
    let ceiling = null;
    try {
      ceiling = parseSubagentCeilingSnapshot(input.ceiling());
    } catch {
      ceiling = null;
    }
    return { ...capabilities, ceiling };
  }

  let disposedReason: string | null = null;
  let resolved: SubagentControlCapabilities | null = null;
  let inflight: Promise<SubagentControlCapabilities> | null = null;
  /** 已订阅的 channel；重复订阅会让一次事件变成两条 SSE。 */
  const subscribedChannels = new Set<string>();

  function subscribeEvents(payload: unknown): void {
    if (disposedReason !== null) return;
    for (const [kind, channel] of advertisedEventChannels(payload)) {
      if (subscribedChannels.has(channel)) continue;
      subscribedChannels.add(channel);
      unsubscribers.push(bus.on(channel, (raw) => {
        const projected = projectControlEvent(kind, raw);
        if (!projected) return;
        try {
          emit(projected as unknown as Record<string, unknown>);
        } catch {
          // 一个坏监听不能让扩展的 emit 循环抛错，更不能影响其它订阅者。
        }
      }));
    }
  }

  function adopt(
    payload: unknown,
    source: SubagentControlCapabilities["source"],
  ): SubagentControlCapabilities | null {
    const caps = parseCapabilities(payload, source, sessionId);
    if (!caps) return null;
    resolved = caps;
    // 广告在 `capabilities` 之外还给了 `events`；畸形就整体丢弃，不订任何 channel。
    if (caps.available) subscribeEvents(payload);
    return caps;
  }

  // 文档顺序：先订阅（事件不重放，先订才不会漏掉订阅期间的变化），再读一次 status。
  // `ready` 在 session_start 后才发，所以它只是「更早的一次 ping」。
  unsubscribers.push(bus.on(SUBAGENT_RPC_READY_EVENT, (raw) => {
    if (disposedReason !== null) return;
    // `ready` 带真实会话身份，比之前那次 `ping`（`session: {}`）更权威，覆盖缓存。
    adopt(raw, "ready");
  }));

  async function resolveCapabilities(): Promise<SubagentControlCapabilities> {
    if (disposedReason !== null) return absentCapabilities("no-rpc");
    if (resolved) return resolved;
    if (inflight) return inflight;

    inflight = (async () => {
      try {
        const data = await client.request("ping", {}, { timeoutMs: SUBAGENT_CONTROL_TIMEOUTS.ping });
        const caps = adopt(data, "ping");
        if (caps) return resolved ?? caps;
        // ping 答了但形状不对（版本不是 1 / 没有 capabilities）：bridge 在但协议不通。
        resolved = absentCapabilities("no-rpc");
        return resolved;
      } catch (error) {
        if (disposedReason !== null) return absentCapabilities("no-rpc");
        // 超时 = 没有 bridge 应答（包没装 / 扩展没激活）。远端错误 = bridge 在但拒绝
        // 这次 ping（协议版本不符等）。两者都不可用，但原因不同，客户端看得出区别。
        const reason = error instanceof SubagentRpcTimeoutError
          ? "not-installed"
          : error instanceof SubagentRpcUnavailableError
            ? "no-rpc"
            : error instanceof SubagentRpcRemoteError
              ? "no-rpc"
              : "not-installed";
        resolved = absentCapabilities(reason);
        return resolved;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  /** 参数只带上游认识的那几个；`undefined` 不入参数（不会变成 `index: null`）。 */
  function compactParams(params: Record<string, unknown>): Record<string, unknown> {
    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) output[key] = value;
    }
    return output;
  }

  return {
    async capabilities(): Promise<SubagentControlCapabilities> {
      return withCeiling(await resolveCapabilities());
    },

    peekCapabilities(): SubagentControlCapabilities {
      if (disposedReason !== null) return withCeiling(absentCapabilities("no-rpc"));
      return withCeiling(resolved ?? ABSENT_SUBAGENT_CAPABILITIES);
    },

    async status(target?: SubagentControlTarget): Promise<SubagentStatusResult> {
      // 保证「订阅在第一次 status 之前」这条顺序即使调用方跳过 capabilities() 也成立。
      await resolveCapabilities();
      const data = await client.request(
        "status",
        compactParams({ id: target?.id, index: target?.index }),
        { timeoutMs: SUBAGENT_CONTROL_TIMEOUTS.status },
      );
      return projectStatus(data);
    },

    async steer(steerInput): Promise<SubagentControlReceipt> {
      const data = await client.request(
        "steer",
        compactParams({
          id: steerInput.id,
          message: steerInput.message,
          index: steerInput.index,
          mode: steerInput.mode,
        }),
        { timeoutMs: SUBAGENT_CONTROL_TIMEOUTS.control },
      );
      return projectControlReceipt(data);
    },

    async interrupt(interruptInput): Promise<SubagentControlReceipt> {
      const data = await client.request(
        "interrupt",
        compactParams({ id: interruptInput.id, index: interruptInput.index }),
        { timeoutMs: SUBAGENT_CONTROL_TIMEOUTS.control },
      );
      return projectControlReceipt(data);
    },

    async stop(stopInput): Promise<SubagentStopReceipt> {
      const data = await client.request(
        "stop",
        compactParams({
          id: stopInput.id,
          childId: stopInput.childId,
          index: stopInput.index,
        }),
        { timeoutMs: SUBAGENT_CONTROL_TIMEOUTS.control },
      );
      return projectStopReceipt(data);
    },

    async cost(): Promise<SubagentCostSnapshot> {
      const data = await client.request("cost", {}, { timeoutMs: SUBAGENT_CONTROL_TIMEOUTS.cost });
      return projectCost(data);
    },

    dispose(reason: string): void {
      if (disposedReason !== null) return;
      disposedReason = reason;
      resolved = null;
      // 先让 in-flight 立刻 reject（否则一次 steer 能挂满 15 s），再退订。
      client.dispose(reason);
      for (const unsubscribe of unsubscribers.splice(0)) {
        try {
          unsubscribe();
        } catch {
          // 退订失败不该阻止其余订阅被清掉。
        }
      }
      subscribedChannels.clear();
    },

    isDisposed(): boolean {
      return disposedReason !== null;
    },
  };
}
