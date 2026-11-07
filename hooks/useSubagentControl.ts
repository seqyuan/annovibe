"use client";

/**
 * 子 agent 控制面的客户端状态机（面板上那些按钮的那一半）。
 *
 * 分工：`lib/subagent-control.ts` 是纯决策（能力门控、动作矩阵、乐观状态机），
 * `lib/subagent-status-poll.ts` 是刷新节奏（去抖、一条在飞、失败即停），
 * 这里只负责**什么时候发请求**、把应答折进 state，以及不把服务端打爆。
 *
 * 七条规则，每条都对应一种真实发生过的失控方式：
 *
 * 1. **面板关闭时零请求。** 每个 fetcher 的第一行都是 `openRef` 守卫：关抽屉不是
 *    「少发一点」，是一条都不发。
 * 2. **`jobs-changed` 只置脏标记，250 ms 合并成一次 `subagent_status`。** 子 agent
 *    输出期这条事件可达 ~1 次/秒；直接一事件一请求就是每秒一次 RPC + JSONL 扫描。
 *    一次请求在飞时不再叠加：落定后如果还是脏的，再排一次。
 * 3. **失败即停，重试交给人或一个有界事件。** 0.8.190 的版本只在 501 上清脏标记，而
 *    `finally` 无条件重排 —— 504 / 502 / 404 / 409 / 500 于是变成**持久**的 3.7 请求/秒
 *    （≈13 300/小时，实测），并且每次请求都 `resetIdleTimer()`，wrapper 永不 idle
 *    淘汰。现在任何结算都清脏标记、失败后控制器挂起（一条都不再发），面板上出现一行
 *    「重试」（`retryStatus()`）。0.8.191 的挂起是**永久**的（一次瞬时 504 就让快照
 *    停更，只有人能救）；0.8.192 加回**有界**复活：`agent_settled` / 重开抽屉 /
 *    距上次失败 ≥30 s（逐次逆退到 5 min）的第一条事件 → **一次**探测。
 *    节奏逻辑在 `lib/subagent-status-poll.ts`。
 * 4. **受理不是终止**（`lib/subagent-control.ts` 的 `applyAccepted`）：`stop`
 *    成功之后行状态保持 `stopping`，等权威终态或 60 s 降级。这里**不**在回执上
 *    写 `stopped`。
 * 5. **60 s 的 `stopping` 降级不依赖 RPC。** 它由下面那个真正的定时器驱动
 *    （`nextPendingExpiry()` + `expirePending()`），所以「status 一直失败」时按钮
 *    也不会永远灰着 —— 旧实现只在成功的 status 里顺带算，等于没有。
 * 6. **每个 teardown 都作废在飞请求。** 换会话 / 关面板 / 卸载都会 `bump generation`，
 *    迟到的应答既不能写进新会话，也不能把旧面板拉回来。
 * 7. **回调 identity 稳定**（AGENTS「Hook callbacks must be identity-stable」）：
 *    所有入参镜像进 ref，返回的函数都是零依赖 `useCallback`。`handleEvent` 会被
 *    `hooks/useAgentSession.ts` 通过 ref 调用，抖动一次就是一整轮事件风暴。
 */

import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import {
  ABSENT_SUBAGENT_CONTROL_CAPABILITIES,
  applyAccepted,
  applyAuthoritative,
  applyChildStatus,
  capabilitiesAllow,
  collectAuthoritativeStates,
  expirePending,
  nextPendingExpiry,
  parseControlCapabilities,
  rollback,
  type SubagentControlBinding,
  type SubagentTargetMap,
} from "@/lib/subagent-control";
import { createSubagentStatusPoller, type SubagentStatusPoller } from "@/lib/subagent-status-poll";
import type { AgentEvent } from "@/lib/agent-event-model";
import type { SubagentControlCapabilities, SubagentCostSnapshot, SubagentStatusResult } from "@/lib/types";

export interface UseSubagentControlInput {
  sessionId: string | null | undefined;
  /** 抽屉打开。为 false 时**一个请求都不发**。 */
  open: boolean;
}

/**
 * `hooks/useAgentSession.ts` 通过 ref 拿到的两件事：SSE 事件和 `agent_settled`。
 * 用 ref 而不是 prop：`handleAgentEvent` 是零依赖 `useCallback`，任何进依赖数组的
 * 回调都会把它重建成一个新函数（AGENTS 的 identity-stable 条）。
 */
export interface SubagentControlHandle extends SubagentControlBinding {
  /** 一条 SSE 事件（或一次 `agent_settled`）。永不抛错。 */
  handleEvent: (event: AgentEvent) => void;
  /** 手动重读成本账（面板打开 + `agent_settled` 各一次）。 */
  refreshCost: () => void;
}

export function useSubagentControl({ sessionId, open }: UseSubagentControlInput): SubagentControlHandle {
  const [capabilities, setCapabilities] = useState<SubagentControlCapabilities>(ABSENT_SUBAGENT_CONTROL_CAPABILITIES);
  const [targets, setTargets] = useState<SubagentTargetMap>(() => new Map());
  const [cost, setCost] = useState<SubagentCostSnapshot | null>(null);
  const [inflight, setInflight] = useState<ReadonlySet<string>>(() => new Set());
  const [lastError, setLastError] = useState<string | null>(null);

  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const openRef = useRef(open);
  openRef.current = open;
  const capabilitiesRef = useRef(capabilities);
  capabilitiesRef.current = capabilities;

  /**
   * 会话代次：每个 teardown 加一，迟到的应答（`generation` 不匹配）直接丢弃。
   * 比 AbortController 好用的地方是它也能作废「已经发出去但还没有 fetch 句柄」的
   * 那一步 —— `sendAgentCommand` 不接 signal。
   */
  const generationRef = useRef(0);
  const costInflightRef = useRef(false);

  const errorMessage = (error: unknown): string => {
    if (error instanceof Error && error.message) return error.message;
    return "子 agent 控制请求失败";
  };

  /** 501 = 桥没了（能力快照过期）。降级成「不可用」，面板立刻收起所有按钮。 */
  const isUnavailableError = (error: unknown): boolean =>
    !!error && typeof error === "object"
    && (error as { code?: unknown }).code === "SUBAGENT_UNAVAILABLE";

  /**
   * `subagent_status` 的刷新节奏控制器（`lib/subagent-status-poll.ts`）。
   *
   * 它替掉了三个裸 ref（`dirty` / 定时器 / 在飞）与一个会无限重排的 `finally`：
   * 失败即挂起、任何结算都清脏标记、重试只能由人触发。
   *
   * 一次 render 只建一个（`ref` 守住），所以它的失败计数不会因为重渲染丢失。
   */
  const pollerRef = useRef<SubagentStatusPoller | null>(null);
  if (pollerRef.current === null) {
    pollerRef.current = createSubagentStatusPoller<SubagentStatusResult>({
      fetch: () => {
        const sid = sessionIdRef.current;
        if (!sid) return Promise.reject(new Error("子 agent 控制请求失败：没有会话"));
        return sendAgentCommand<SubagentStatusResult>(sid, { type: "subagent_status" });
      },
      onValue: (result) => {
        setLastError(null);
        setTargets((previous) => applyAuthoritative(previous, collectAuthoritativeStates(result), Date.now()));
      },
      onError: (error) => {
        if (isUnavailableError(error)) {
          // 通道没了：降级能力（面板收起按钮），并且不再自动刷新。
          capabilitiesRef.current = ABSENT_SUBAGENT_CONTROL_CAPABILITIES;
          setCapabilities(ABSENT_SUBAGENT_CONTROL_CAPABILITIES);
          return true;
        }
        // 其余错误（504 / 502 / 404 / 409 / 500）只留文案，等人在面板上按「重试」。
        setLastError(errorMessage(error));
        return false;
      },
    });
  }
  const poller = pollerRef.current;

  /**
   * 只有能力广告里有 `status` 才允许置脏 / 刷新。放在这里而不是控制器里：控制器
   * 不该知道 pi-subagents 的能力模型。
   */
  const markStatusDirty = useCallback(() => {
    if (!capabilitiesAllow(capabilitiesRef.current, "status")) return;
    poller.markDirty();
  }, [poller]);

  /** 面板上那一行「重试」：解除挂起、清失败计数、立刻发一次。 */
  const retryStatus = useCallback(() => {
    const sid = sessionIdRef.current;
    if (!sid || !openRef.current) return;
    if (!capabilitiesAllow(capabilitiesRef.current, "status")) return;
    setLastError(null);
    poller.retry();
  }, [poller]);

  const refreshCapabilities = useCallback(async (): Promise<SubagentControlCapabilities> => {
    const sid = sessionIdRef.current;
    if (!sid || !openRef.current) return ABSENT_SUBAGENT_CONTROL_CAPABILITIES;
    const generation = generationRef.current;
    try {
      const raw = await sendAgentCommand<unknown>(sid, { type: "subagent_capabilities" });
      if (generation !== generationRef.current) return capabilitiesRef.current;
      const parsed = parseControlCapabilities(raw);
      capabilitiesRef.current = parsed;
      setCapabilities(parsed);
      return parsed;
    } catch {
      // 「问能不能用」失败就当作不能用：绝不因为一次网络抖动渲染按钮。
      if (generation === generationRef.current) {
        capabilitiesRef.current = ABSENT_SUBAGENT_CONTROL_CAPABILITIES;
        setCapabilities(ABSENT_SUBAGENT_CONTROL_CAPABILITIES);
      }
      return ABSENT_SUBAGENT_CONTROL_CAPABILITIES;
    }
  }, []);

  const refreshCost = useCallback(() => {
    const sid = sessionIdRef.current;
    if (!sid || !openRef.current) return;
    if (!capabilitiesAllow(capabilitiesRef.current, "cost")) return;
    if (costInflightRef.current) return;
    costInflightRef.current = true;
    const generation = generationRef.current;
    void (async () => {
      try {
        const snapshot = await sendAgentCommand<SubagentCostSnapshot>(sid, { type: "subagent_cost" });
        if (generation !== generationRef.current) return;
        setCost(snapshot ?? null);
      } catch (error) {
        // 成本是装饰，不是操作：读不到就保持旧值，绝不因此报错或重试风暴。
        if (generation !== generationRef.current) return;
        if (isUnavailableError(error)) {
          capabilitiesRef.current = ABSENT_SUBAGENT_CONTROL_CAPABILITIES;
          setCapabilities(ABSENT_SUBAGENT_CONTROL_CAPABILITIES);
        }
      } finally {
        costInflightRef.current = false;
      }
    })();
  }, []);

  /**
   * 一条 SSE 事件。四条纪律：
   * - `subagent_activity` **只置脏标记**（合并成一次 status 读）；
   * - `subagent_child_status` 就地更新子节点（不触发请求 —— 它本身就是刷新），
   *   并且**面板关着就直接丢**：`applyChildStatus` 现在无变化时返回同一引用，但
   *   一条真的变了的 child-status 仍会 `setTargets`，而面板关着时那个渲染没有
   *   任何观察者（审计 R4-F2）。
   * - 面板关着时这些事件都不该进任何 state。
   * - `agent_settled` 是一次**有界复活**（审计 R6-F2）：挂起（一次瞬时 504）之后只有
   *   三种东西能把它叫起来 —— 人点「重试」、重开抽屉、以及这里。它不清失败计数，所以
   *   再失败时逆退窗口继续拉长（`lib/subagent-status-poll.ts`）。
   */
  const handleEvent = useCallback((event: AgentEvent) => {
    const type = event.type;
    if (type === "agent_settled") {
      refreshCost();
      // 一次 run 只结束一次，所以这个入口天然有界；面板关着 / 能力没了就一条都不发。
      if (openRef.current && capabilitiesAllow(capabilitiesRef.current, "status")) poller.probe();
      return;
    }
    if (!openRef.current) return;
    if (type === "subagent_child_status") {
      setTargets((previous) => applyChildStatus(previous, {
        runId: typeof event.runId === "string" ? event.runId : undefined,
        childId: typeof event.childId === "string" ? event.childId : undefined,
        status: typeof event.status === "string" ? event.status : undefined,
        ts: typeof event.ts === "number" ? event.ts : undefined,
      }));
      return;
    }
    if (type === "subagent_activity") {
      markStatusDirty();
    }
  }, [markStatusDirty, poller, refreshCost]);

  const setInflightFor = useCallback((runId: string, active: boolean) => {
    setInflight((previous) => {
      if (active) {
        if (previous.has(runId)) return previous;
        const next = new Set(previous);
        next.add(runId);
        return next;
      }
      if (!previous.has(runId)) return previous;
      const next = new Set(previous);
      next.delete(runId);
      return next;
    });
  }, []);

  /**
   * 一个控制动作的完整生命周期：乐观置状态 → 发命令 → 成功保持 pending（等权威
   * 终态）→ 失败回滚 + 报错。
   */
  const runAction = useCallback(async (
    runId: string,
    command: Record<string, unknown>,
    pending: "stop" | "interrupt" | null,
  ) => {
    const sid = sessionIdRef.current;
    if (!sid || !runId) return;
    const generation = generationRef.current;
    setInflightFor(runId, true);
    setLastError(null);
    if (pending) {
      setTargets((previous) => applyAccepted(previous, { runId, action: pending, now: Date.now() }));
    }
    try {
      await sendAgentCommand(sid, command);
      if (generation !== generationRef.current) return;
      // 受理已经落地，但**不**写终态：确认要看 `subagent_status`。
      markStatusDirty();
    } catch (error) {
      if (generation !== generationRef.current) return;
      if (pending) setTargets((previous) => rollback(previous, runId, errorMessage(error)));
      setLastError(errorMessage(error));
      if (isUnavailableError(error)) {
        capabilitiesRef.current = ABSENT_SUBAGENT_CONTROL_CAPABILITIES;
        setCapabilities(ABSENT_SUBAGENT_CONTROL_CAPABILITIES);
      }
    } finally {
      if (generation === generationRef.current) setInflightFor(runId, false);
    }
  }, [markStatusDirty, setInflightFor]);

  const stop = useCallback((runId: string) => {
    void runAction(runId, { type: "subagent_stop", id: runId }, "stop");
  }, [runAction]);

  const interrupt = useCallback((runId: string) => {
    void runAction(runId, { type: "subagent_interrupt", id: runId }, "interrupt");
  }, [runAction]);

  const steer = useCallback((runId: string, message: string) => {
    // `mode: "steer"` = 送进正在跑的这一轮，而不是排成 follow-up。
    void runAction(runId, { type: "subagent_steer", id: runId, message, mode: "steer" }, null);
  }, [runAction]);

  // 面板打开 → 探一次能力（`subagent_capabilities` 永远 200）→ 能用就顺手读一次
  // 成本与状态；关闭 / 换会话 → 作废在飞请求、停掉刷新控制器、清掉上一会话的 overlay。
  const sessionKey = sessionId ?? null;
  const previousSessionRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousSessionRef.current;
    previousSessionRef.current = sessionKey;
    const sessionChanged = previous !== null && previous !== sessionKey;
    if (!open || !sessionKey) {
      poller.deactivate();
      generationRef.current += 1;
      if (sessionChanged) {
        setTargets(new Map());
        setCost(null);
        setInflight(new Set());
        setLastError(null);
      }
      return;
    }
    if (sessionChanged) {
      generationRef.current += 1;
      setTargets(new Map());
      setCost(null);
      setInflight(new Set());
      setLastError(null);
    }
    void (async () => {
      const parsed = await refreshCapabilities();
      if (!openRef.current) return;
      refreshCost();
      if (capabilitiesAllow(parsed, "status")) poller.activate();
    })();
  }, [open, sessionKey, poller, refreshCapabilities, refreshCost]);

  /**
   * `stopping` / `interrupting` 的 60 s 降级：**一个真正的定时器**，不经过 RPC。
   *
   * 旧实现只在 `applyAuthoritative()` 里顺带算，而那个函数只有成功的 status 读
   * 才会跑 → status 一直失败（或请求被挂起）时行会永久停在 `stopping`，按钮全灰
   * 且不可重试。这个 effect 每次 `targets` 变化都重新对一次表：有在飞的 pending
   * 就排到最早那个到期点的后 50 ms，到点调 `expirePending()`（无变化时返回同一
   * 引用，不会自激）。
   */
  useEffect(() => {
    if (!open || !sessionKey) return;
    const deadline = nextPendingExpiry(targets);
    if (deadline === null) return;
    const delay = Math.max(0, deadline - Date.now()) + 50;
    const handle = setTimeout(() => {
      setTargets((previous) => expirePending(previous, Date.now()));
    }, delay);
    return () => clearTimeout(handle);
  }, [open, sessionKey, targets]);

  useEffect(() => () => {
    poller.deactivate();
    generationRef.current += 1;
  }, [poller]);

  return useMemo(() => ({
    capabilities,
    targets,
    inflight,
    cost,
    lastError,
    stop,
    steer,
    interrupt,
    retryStatus,
    handleEvent,
    refreshCost,
  }), [capabilities, targets, inflight, cost, lastError, stop, steer, interrupt, retryStatus, handleEvent, refreshCost]);
}

// ── 面板侧的入口 ─────────────────────────────────────────────────────────────
//
// 抽屉（`SubagentFloatingPanel`）是 `MessageList` 渲的，而控制面归 `ChatWindow`
// 所有。把 `control` 一层层当 prop 穿下去就要改 `MessageList` 的签名 —— 那是个
// 纯展示组件，为一个面板加一条横穿 props 的通道不值得。用 context 直传，和
// `SessionMediaContext` 同一个理由、同一种写法。

const SubagentControlContext = createContext<SubagentControlBinding | null>(null);

export function SubagentControlProvider({
  control,
  children,
}: {
  control: SubagentControlBinding | null;
  children: ReactNode;
}) {
  // `createElement` 而不是 JSX：这个文件是 `.ts`（纯 hook 模块），没有 JSX 语法。
  return createElement(SubagentControlContext.Provider, { value: control }, children);
}

/** 面板读到的控制面；`null` = 没有控制面（未接线 / 能力缺失），一个按钮都不许画。 */
export function useSubagentControlBinding(): SubagentControlBinding | null {
  return useContext(SubagentControlContext);
}
