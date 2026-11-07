/**
 * `subagent_status` 刷新的**节奏控制器**：去抖合并、一条在飞、失败即停。
 *
 * 这个模块存在的理由是一次真实事故形态（0.8.190 审计 R4-F1）：刷新循环里
 * `finally { if (dirty) schedule() }` 是**无条件**的，而清脏标记只发生在成功与
 * 501 两种结算上。于是 504 / 502 / 404 / 409 / 500 这些"持久失败"会以
 * **3.7 请求/秒**（≈13 300/小时）一直打下去，并且每次请求都 `resetIdleTimer()`
 * —— wrapper 永不 idle 淘汰，坏通道也就永远不会自愈。
 *
 * 五条纪律，每条都对应上面那种失控方式：
 *
 * 1. **任何结算都清脏标记。** 不是"成功才清"：一条失败的应答也是结算。
 * 2. **失败不自动重试。** 默认 `maxRetries: 0` —— 失败后控制器进入 `suspended`，
 *    后续 `markDirty()`（子 agent 还在输出，事件源源不断）**一条请求都不发**，
 *    重试交给人在面板上按「重试」。
 * 3. **要保留自动重试就必须有退避 + 上限。** `maxRetries` 是显式开关，退避是
 *    指数（`retryDelayMs`），到达上限同样落到 `suspended`。它不是默认行为。
 * 4. **同一时刻只有一条在飞。** 在飞期间到达的事件只置脏，落定后再排一次。
 * 5. **代次作废。** `deactivate()`
 *    （关面板 / 换会话）后迟到的应答必须被丢弃，不能写进新会话。
 *
 * 时钟是可注入的（`SubagentPollClock`）：`npm test` 用假时钟断言"连续失败只发了
 * 有限条请求"、"空转 10 分钟零请求"，不需要真的等。
 *
 * 除 `import type` 外零导入（不碰 React / 网络），`npm test` 直接加载。
 */

export interface SubagentPollClock {
  /** 当前时间（ms）。只用于测试断言，不影响去抖语义。 */
  now(): number;
  /** 排一个一次性定时器，返回句柄（交给 `clearTimer`）。 */
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
}

/** 生产时钟：`setTimeout` / `Date.now`。 */
export const SUBAGENT_POLL_CLOCK: SubagentPollClock = {
  now: () => Date.now(),
  setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** 事件合并窗口：一次人类可感知的刷新节流，不是采样率。 */
export const SUBAGENT_POLL_DEBOUNCE_MS = 250;

/** 自动重试（只有在 `maxRetries > 0` 时才用到）的退避上限。 */
export const SUBAGENT_POLL_MAX_RETRY_DELAY_MS = 30_000;

/** 第 `attempt` 次（从 1 开始）自动重试前的等待：250 ms、500 ms、1 s …封顶 30 s。 */
export function subagentPollRetryDelay(attempt: number): number {
  const step = Math.max(1, Math.floor(attempt));
  return Math.min(SUBAGENT_POLL_MAX_RETRY_DELAY_MS, SUBAGENT_POLL_DEBOUNCE_MS * 2 ** (step - 1));
}

export interface SubagentStatusPollerOptions<T> {
  /** 发一次 `subagent_status` 读。控制器保证同一时刻最多一条在飞。 */
  fetch: () => Promise<T>;
  /** 成功：折进 state。 */
  onValue: (value: T) => void;
  /**
   * 失败：展示 / 降级。返回 `true` = 通道不可用（能力广告过期），控制器就此停住，
   * 连人工「重试」也不该再发（调用方会先把能力降级成不可用）。
   */
  onError: (error: unknown, failureCount: number) => boolean;
  clock?: SubagentPollClock;
  debounceMs?: number;
  /**
   * 允许的**自动**重试次数。默认 `0`：失败即停。
   *
   * 之所以留这个开关而不是硬编码 0：某些链路（例如一次网络抖动）值得自动续一次，
   * 但那必须是**有界 + 有退避**的，见 `subagentPollRetryDelay()`。没有上限的重试
   * 就是上面 R4-F1 那条 3.7 请求/秒。
   */
  maxRetries?: number;
  retryDelayMs?: (attempt: number) => number;
}

export interface SubagentStatusPoller {
  /** 面板打开（能力允许时）：置脏并立刻排一次。 */
  activate(): void;
  /** 面板关闭 / 换会话：清定时器、清脏标记、作废在飞应答（代次 +1）。 */
  deactivate(): void;
  /** 一条 `jobs-changed` / 受理回执：置脏并去抖排一次。`suspended` 时**不发**。 */
  markDirty(): void;
  /** 人在面板上按「重试」：解除挂起、清失败计数、立刻排一次。 */
  retry(): void;
  /** 失败后停住了（等 `retry()` 或 `deactivate()`）。 */
  isSuspended(): boolean;
  /** 连续失败次数（成功即归零）。 */
  failureCount(): number;
  /** 是否有一条请求在飞（诊断 / 测试用）。 */
  isInflight(): boolean;
}

/**
 * 建一个控制器。所有状态都在闭包里，没有全局变量 —— 每个面板一份。
 */
export function createSubagentStatusPoller<T>(
  options: SubagentStatusPollerOptions<T>,
): SubagentStatusPoller {
  const clock = options.clock ?? SUBAGENT_POLL_CLOCK;
  const debounceMs = typeof options.debounceMs === "number" && Number.isFinite(options.debounceMs) && options.debounceMs >= 0
    ? Math.floor(options.debounceMs)
    : SUBAGENT_POLL_DEBOUNCE_MS;
  const maxRetries = typeof options.maxRetries === "number" && Number.isFinite(options.maxRetries) && options.maxRetries > 0
    ? Math.floor(options.maxRetries)
    : 0;
  const retryDelay = options.retryDelayMs ?? subagentPollRetryDelay;

  let active = false;
  let dirty = false;
  let inflight = false;
  let suspended = false;
  let failures = 0;
  /**
   * 代次：`deactivate()` / `activate()` 都 +1。迟到的应答（代次不匹配）直接丢弃，
   * 连 `failureCount` 都不动 —— 一次关面板不该让下一次打开带着上次的失败计数。
   */
  let generation = 0;
  let timer: unknown = null;
  let hasTimer = false;

  const clearTimer = (): void => {
    if (!hasTimer) return;
    hasTimer = false;
    const handle = timer;
    timer = null;
    clock.clearTimer(handle);
  };

  const schedule = (delayMs: number): void => {
    if (!active || hasTimer) return;
    hasTimer = true;
    timer = clock.setTimer(() => {
      hasTimer = false;
      timer = null;
      void flush();
    }, delayMs);
  };

  const flush = async (): Promise<void> => {
    if (!active || inflight || suspended) return;
    if (!dirty) return;
    const token = generation;
    inflight = true;
    // 先清脏标记再发请求：在飞期间新到的事件会重新置脏，落定后再排一次。
    dirty = false;
    let retryIn: number | null = null;
    try {
      const value = await options.fetch();
      if (token !== generation) return;
      failures = 0;
      options.onValue(value);
    } catch (error) {
      if (token !== generation) return;
      // 纪律 1：**任何**结算都清脏标记（成功分支已在上面清过，这里覆盖失败）。
      dirty = false;
      failures += 1;
      const unavailable = options.onError(error, failures);
      if (unavailable || failures > maxRetries) {
        // 纪律 2：不自动重试 —— 停在这里，等 `retry()`（或关面板）。
        suspended = true;
      } else {
        // 纪律 3：有界 + 退避的自动重试。`dirty` 必须重新置上：`flush()` 的
        // 第一道闸门就是它，否则这一次重试会在排到时被自己挡掉。
        dirty = true;
        retryIn = retryDelay(failures);
      }
    } finally {
      if (token === generation) {
        inflight = false;
        if (retryIn !== null && !suspended) schedule(retryIn);
        else if (!suspended && dirty) schedule(debounceMs);
      }
    }
  };

  return {
    activate(): void {
      active = true;
      generation += 1;
      inflight = false;
      suspended = false;
      failures = 0;
      dirty = true;
      clearTimer();
      schedule(0);
    },

    deactivate(): void {
      active = false;
      generation += 1;
      inflight = false;
      suspended = false;
      failures = 0;
      dirty = false;
      clearTimer();
    },

    markDirty(): void {
      if (!active || suspended) return;
      dirty = true;
      schedule(debounceMs);
    },

    retry(): void {
      if (!active) return;
      suspended = false;
      failures = 0;
      dirty = true;
      clearTimer();
      schedule(0);
    },

    isSuspended: () => suspended,
    failureCount: () => failures,
    isInflight: () => inflight,
  };
}
