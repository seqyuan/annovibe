"use client";

/**
 * `GET /api/workbench/status` 的**节奏控制器**。状态条只负责画，节奏都在这里。
 *
 * 契约：`docs/plans/2026-11-10-workbench-status-design-v2.md` §5（v1 的"折叠 + 无任务 = 0 请求"
 * 不可达，已改成"1 次探针，之后 0 轮询"）。纪律来自 `lib/subagent-status-poll.ts` 文件头的六条，
 * 逐条对照：
 *
 * 1. ✅ **失败不自动重试。** 一次非 2xx / 网络错误就让控制器 `suspended`，此后定时器被清掉，
 *    一条请求都不发 —— 那正是 0.8.190 审计里 3.7 请求/秒那种失控形态的反面。
 * 2. ✅ **有界复活，每条入口一次请求。** 两个入口：`refresh()`（用户点击折叠行）与 `cwd` 变化。
 *    再失败就重新挂起。**没有**第三条：不在 `agent_settled` 上自动重试（那会变成"每次回复都探一次"），
 *    不订阅任何 SSE（`subagent_activity` 是 ~1/s 的瞬态通道，`lib/subagent-streaming-guards.test.mjs`
 *    就是为这条纪律存在的）。
 * 3. ✅ **同时只有一条在飞。** 每条世代内部用一个闭包变量守住，定时器只在**应答结算之后**才排下一次
 *    （`setTimeout` 链，不是 `setInterval`），所以慢服务器也不可能叠请求。
 * 4. ✅ **代次作废。** 切项目时 `generation` 自增，迟到的旧应答连 `setState` 都进不去
 *    （`cwd` 变化期间旧请求仍在飞，这是允许的 —— 它在自己那代里仍是"唯一一条在飞"）。
 * 5. ✅ **时钟可注入地只用在"多久之后"上。** 这里没有测试用的假时钟：节奏的验收在浏览器里
 *    （`scripts/ui-smoke.mjs` 数 `/api/workbench/status` 的真实请求数），所以用真实定时器。
 * 6. ⚠️ **"脏标记是发件闸门"这一条没有照抄 —— 本题不存在事件驱动的脏标记。** 侧栏没有 SSE 事件
 *    能表达"任务状态变了"，只有两种触发：定时器与 `visibilitychange`。这里对应的是
 *    "**先清定时器再发请求**"（`load()` 入口即 `clearTimer()`），保证一条应答只排一次下一次，
 *    不会因为重入排出两条链。
 *
 * 节奏（§5 表）：
 *
 * | 场景 | 挂载探针 | 轮询 |
 * |---|---|---|
 * | `automation === null`（这台机器上还没有任何任务） | 1 次 | **0** |
 * | 有任务 + 折叠 | 1 次 | 30s |
 * | 展开 | 1 次 | 10s |
 * | `document.hidden` | — | 0（回前台补 1 次） |
 * | 连续失败 | — | 挂起 |
 *
 * 量的口径：折叠 + 无任务时 30 秒内 ≤ 1 个请求（那条 1 是探针）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkbenchStatusResponse } from "@/lib/workbench-status";

/** 折叠态、且确实有任务时的轮询间隔。 */
export const WORKBENCH_POLL_COLLAPSED_MS = 30_000;
/** 展开态（明细在屏幕上）时的轮询间隔。 */
export const WORKBENCH_POLL_EXPANDED_MS = 10_000;

export interface UseWorkbenchStatusInput {
  /** 项目 cwd。变化 = 新世代（立即探针一次，旧应答丢弃）。 */
  cwd: string | null;
  /** 状态条是否展开。只决定下一次排多久，**不**额外发请求。 */
  expanded?: boolean;
}

export interface WorkbenchStatusHandle {
  status: WorkbenchStatusResponse | null;
  error: string | null;
  /** 有界复活入口：清挂起 + 立刻探一次（用户点击）。 */
  refresh: () => void;
}

export function useWorkbenchStatus({ cwd, expanded = false }: UseWorkbenchStatusInput): WorkbenchStatusHandle {
  const [status, setStatus] = useState<WorkbenchStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const generationRef = useRef(0);
  const expandedRef = useRef(expanded);
  const statusRef = useRef<WorkbenchStatusResponse | null>(null);
  /** 当前世代的"排下一次"与"立刻探一次"，由主 effect 装填。 */
  const apiRef = useRef<{ probe: () => void; rearm: () => void }>({ probe: () => {}, rearm: () => {} });

  useEffect(() => {
    const generation = ++generationRef.current;
    const isStale = () => generationRef.current !== generation;

    let inFlight = false;
    let suspended = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    setStatus(null);
    setError(null);
    statusRef.current = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const intervalMs = () => (expandedRef.current ? WORKBENCH_POLL_EXPANDED_MS : WORKBENCH_POLL_COLLAPSED_MS);

    /** 只在"有任务"时才排下一次：`automation === null` 的探针就是全部额度。 */
    const scheduleNext = () => {
      clearTimer();
      if (disposed || suspended || isStale()) return;
      if (document.visibilityState === "hidden") return;
      if (statusRef.current?.automation === null || statusRef.current === null) return;
      timer = setTimeout(() => { void load(); }, intervalMs());
    };

    async function load() {
      // 入口即清定时器：一条应答只排一次下一次（纪律 3），也不会重入成两条链。
      clearTimer();
      if (disposed || suspended || isStale()) return;
      // 隐藏期间定时器本来就被拆掉了；这条是兜底（例如应答结算时页面刚被切到后台）。
      if (document.visibilityState === "hidden") return;
      if (inFlight) return;
      inFlight = true;

      const url = cwd
        ? `/api/workbench/status?cwd=${encodeURIComponent(cwd)}`
        : "/api/workbench/status";

      let next: WorkbenchStatusResponse | null = null;
      let failure: string | null = null;
      try {
        const response = await fetch(url, { headers: { accept: "application/json" } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        next = await response.json() as WorkbenchStatusResponse;
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      } finally {
        inFlight = false;
      }

      // 代次作废：切项目之后到达的应答不许写进新项目。也不许复活已卸载的控制器。
      if (disposed || isStale()) return;

      if (failure !== null) {
        // 失败即挂起：没有定时器、没有重试，只留两个有界入口。
        suspended = true;
        clearTimer();
        setError(failure);
        return;
      }

      setError(null);
      setStatus(next);
      statusRef.current = next;
      scheduleNext();
    }

    apiRef.current = {
      probe: () => {
        suspended = false;
        void load();
      },
      rearm: () => {
        // 折叠/展开切换只改"下次多久"，不额外发请求。
        if (suspended || inFlight) return;
        scheduleNext();
      },
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        clearTimer();
        return;
      }
      // 回前台补 1 次（§5 表），之后按结算路径重新排定时器。
      clearTimer();
      void load();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    void load();

    return () => {
      disposed = true;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      // 卸载后迟到的 `refresh()` / `rearm()` 一律变成 no-op。
      apiRef.current = { probe: () => {}, rearm: () => {} };
    };
    // `expanded` 不在依赖里（它只影响下一次排多久，见下面的 effect）；`expandedRef`
    // 是 ref 而不是 state 读取，所以依赖数组本来就是完整的。
  }, [cwd]);

  useEffect(() => {
    expandedRef.current = expanded;
    apiRef.current.rearm();
  }, [expanded]);

  const refresh = useCallback(() => {
    apiRef.current.probe();
  }, []);

  return { status, error, refresh };
}
