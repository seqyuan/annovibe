/**
 * 批量模型连接测试的队列状态机 —— 零 import，`npm test` 直接加载。
 *
 * 为什么存在：向导第三步的 `runTests` 曾是 `Promise.all` 全并发、无取消——
 * N 个模型同时打真实 completion（每个都计费），关窗 / 返回上一步后在飞请求
 * 继续跑。这里把「并发上限 / 取消 / 重测语义」纯函数化（借鉴方案 v2 P2 的
 * G1/G2 + 复审修正 B），组件只负责持有队列与渲染快照。
 *
 * 语义（被 lib/model-batch-test.test.mjs 钉住）：
 * - 并发上限默认 **2**（对端点限流的保守值）；任何时刻在飞 ≤ 上限。
 * - `start(ids)` 运行中重复调用是**幂等 no-op**（不产生重复请求）。
 * - `start(ids, { keepPass: true })`：已 `pass` 的 id 保留结果不重测——
 *   退回上一步改能力字段再前进，不该为已通过的模型重新计费（复审修正 B）。
 *   连接字段变更的失效由调用方负责（向导 enterStep2 重建 drafts 时 reset）。
 * - `retestFailed()` 只重测 fail / pending / aborted，pass 不动。
 * - `abort()`：中止在飞、清空排队、pending/testing → aborted；**在飞的迟到
 *   结果一律丢弃**（generation 栅栏），不再启动新 id。abort 后可再 start。
 * - `remove(id)`：剔除状态与排队项；在飞则单独中止该请求并让出并发槽。
 * - `run` 抛错按 fail 收敛（永不 throw 到调用方）；`reset()` = abort + 清空。
 */

export type BatchVerdict =
  | { phase: "pass"; latencyMs?: number; status?: number }
  | {
      phase: "fail";
      message: string;
      code?: string;
      actionHint?: string;
      latencyMs?: number;
      status?: number;
    };

export type BatchItemState =
  | { phase: "pending" }
  | { phase: "testing" }
  | { phase: "aborted" }
  | BatchVerdict;

export interface BatchQueue {
  start(ids: readonly string[], opts?: { keepPass?: boolean }): void;
  retestFailed(): void;
  abort(): void;
  reset(): void;
  remove(id: string): void;
  states(): Record<string, BatchItemState>;
  isRunning(): boolean;
}

export interface BatchQueueOptions {
  /** 默认 2。<=0 按 1 处理（永不退化成无上限）。 */
  concurrency?: number;
  run(id: string, signal: AbortSignal): Promise<BatchVerdict>;
  onChange?(states: Record<string, BatchItemState>): void;
}

export function createBatchQueue(options: BatchQueueOptions): BatchQueue {
  const concurrency = Math.max(1, options.concurrency ?? 2);
  let states: Record<string, BatchItemState> = {};
  let queued: string[] = [];
  const inFlight = new Map<string, AbortController>();
  let generation = 0;

  const emit = () => options.onChange?.({ ...states });
  const isRunning = () => inFlight.size > 0 || queued.length > 0;

  function pump() {
    while (inFlight.size < concurrency && queued.length > 0) {
      const id = queued.shift()!;
      // 排队期间被 remove 的 id 直接跳过。
      if (!(id in states)) continue;
      const controller = new AbortController();
      inFlight.set(id, controller);
      states[id] = { phase: "testing" };
      const gen = generation;
      const settle = (verdict: BatchVerdict) => {
        // generation 变了（abort/reset）或该 id 的在飞控制器已换人（remove 后
        // 重新 start）：迟到结果丢弃。比 controller 身份而不是只看 has(id)，
        // 否则旧请求的迟到结果会覆盖新一轮的 testing 状态。
        if (gen !== generation || inFlight.get(id) !== controller) return;
        inFlight.delete(id);
        states[id] = verdict;
        emit();
        pump();
      };
      options.run(id, controller.signal).then(settle, () => {
        settle({ phase: "fail", message: "Model test failed" });
      });
    }
    emit();
  }

  function enqueue(ids: readonly string[], keepPass: boolean) {
    if (isRunning()) return; // 幂等：运行中重复 start 不产生重复请求
    const seen = new Set<string>();
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (keepPass && states[id]?.phase === "pass") continue;
      states[id] = { phase: "pending" };
      queued.push(id);
    }
    if (queued.length > 0) pump();
    else emit();
  }

  return {
    start(ids, opts) {
      enqueue(ids, opts?.keepPass === true);
    },
    retestFailed() {
      const targets = Object.entries(states)
        .filter(([, s]) => s.phase === "fail" || s.phase === "pending" || s.phase === "aborted")
        .map(([id]) => id);
      enqueue(targets, false);
    },
    abort() {
      generation += 1;
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      queued = [];
      for (const [id, s] of Object.entries(states)) {
        if (s.phase === "testing" || s.phase === "pending") states[id] = { phase: "aborted" };
      }
      emit();
    },
    reset() {
      generation += 1;
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      queued = [];
      states = {};
      emit();
    },
    remove(id) {
      delete states[id];
      queued = queued.filter((q) => q !== id);
      const controller = inFlight.get(id);
      if (controller) {
        controller.abort();
        inFlight.delete(id);
      }
      emit();
      pump();
    },
    states() {
      return { ...states };
    },
    isRunning,
  };
}
