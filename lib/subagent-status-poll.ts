/**
 * `subagent_status` 刷新的**节奏控制器**：去抖合并、一条在飞、失败即停。
 *
 * 这个模块存在的理由是一次真实事故形态（0.8.190 审计 R4-F1）：刷新循环里
 * `finally { if (dirty) schedule() }` 是**无条件**的，而清脏标记只发生在成功与
 * 501 两种结算上。于是 504 / 502 / 404 / 409 / 500 这些"持久失败"会以
 * **3.7 请求/秒**（≈13 300/小时）一直打下去，并且每次请求都 `resetIdleTimer()`
 * —— wrapper 永不 idle 淘汰，坏通道也就永远不会自愈。
 *
 * 六条纪律，每条都对应上面那种失控方式：
 *
 * 1. **脏标记在发请求之前清，不在一段代码的末尾清。** 它是一道**发件闸门**，不是
 *    结算产物：`flush()` 在 `await fetch()` **之前**把它清掉（于是“在飞期间到达的事件”
 *    会重新置脏，落定后再补排一次），此后剩下的 `dirty` 只可能来自两种地方：
 *    ①在飞期间的新事件（成功分支）；②有界自动重试（`maxRetries > 0` 的失败分支，
 *    那里会显式重新置脏）。失败分支**不再**写一行 `dirty = false`——那行删掉 7/7
 *    仍全绿（审计 R6-F9），它用一句“任何结算都清脏标记”的假不变量掩盖了真实机制。
 *    真正挡住失败风暴的是下一行：挂起后一条请求都不发。
 * 2. **失败不自动重试。** 默认 `maxRetries: 0` —— 失败后控制器进入 `suspended`，
 *    后续 `markDirty()`（子 agent 还在输出，事件源源不断）**一条请求都不发**，
 *    重试交给人（面板上的「重试」）。
 * 3. **但挂起必须能**有界**地自愈（0.8.192，审计 R6-F2）。** 0.8.191 的挂起是永久的：
 *    一次瞬时 504 之后 `markDirty()` 直接 return，没有任何事件路径能把它叫起来 ——
 *    挂起期间发出的 stop 永远等不到确认（行 `stopping` 满 60 s，而磁盘视图早就
 *    `complete`）。现在三条**有界**的复活入口：`probe()`（`agent_settled` / 重开抽屉
 *    各一次）与“距上次失败 ≥ `subagentPollReviveDelay(failures)` 的**第一条**事件”
 *    （30 s → 60 s → 120 s … 封顶 5 min）。每条入口一次请求，再失败就重新挂起。
 *    **不要**退回“每次事件都重排”（那就是下面的 3.7 请求/秒）。
 * 4. **要保留自动重试就必须有退避 + 上限。** `maxRetries` 是显式开关，退避是
 *    指数（`retryDelayMs`），到达上限同样落到 `suspended`。它不是默认行为。
 * 5. **同一时刻只有一条在飞。** 在飞期间到达的事件只置脏，落定后再排一次。
 * 6. **代次作废。** `deactivate()`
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

/**
 * 挂起之后，**事件**驱动的复活要等多久（第一次）。
 *
 * 0.8.191 的挂起是“永久”的：一次瞬时 504 之后 `markDirty()` 直接 return，再没有任何
 * 事件路径能把它叫起来，只有人点「重试」或关开抽屉。那意味着一条抖动就把控制面快照
 * 冻住：挂起期间发出的 stop 永远等不到确认，行 `stopping` 满 60 s，而磁盘视图早就
 * `complete` 了（审计 R6-F2 实测）。
 *
 * 所以加一条**有界**复活：距上次失败 ≥这个窗口的第一条事件允许**一次**探测。不是
 * “每次事件都重排”—— 那是 0.8.190 的 3.7 请求/秒；也不是“时间到就自己发”—— 那不
 * 会有任何请求（没有事件就没有观测需求）。
 */
export const SUBAGENT_POLL_REVIVE_MS = 30_000;

/** 复活窗口的上限：失败次数多了之后退到 5 分钟一次探测，仍然在动。 */
export const SUBAGENT_POLL_MAX_REVIVE_MS = 300_000;

/** 第 `attempt` 次（从 1 开始）自动重试前的等待：250 ms、500 ms、1 s …封顶 30 s。 */
export function subagentPollRetryDelay(attempt: number): number {
  const step = Math.max(1, Math.floor(attempt));
  return Math.min(SUBAGENT_POLL_MAX_RETRY_DELAY_MS, SUBAGENT_POLL_DEBOUNCE_MS * 2 ** (step - 1));
}

/**
 * 连续第 `failures` 次失败之后，事件驱动的复活要等多久：30 s、60 s、120 s… 封顶 5 min。
 * 逆退而不是固定值：一条真的坏掉的通道不能被每条事件唤醒一次。
 */
export function subagentPollReviveDelay(failures: number): number {
  const step = Math.max(1, Math.floor(failures));
  return Math.min(SUBAGENT_POLL_MAX_REVIVE_MS, SUBAGENT_POLL_REVIVE_MS * 2 ** (step - 1));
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
  /** 挂起后事件驱动复活的基准窗口（默认 `SUBAGENT_POLL_REVIVE_MS` = 30 s）。 */
  reviveAfterMs?: number;
}

export interface SubagentStatusPoller {
  /** 面板打开（能力允许时）：置脏并立刻排一次。 */
  activate(): void;
  /** 面板关闭 / 换会话：清定时器、清脏标记、作废在飞应答（代次 +1）。 */
  deactivate(): void;
  /** 一条 `jobs-changed` / 受理回执：置脏并去抖排一次。`suspended` 时**不发**（除非复活窗口到了）。 */
  markDirty(): void;
  /**
   * `agent_settled` / 人点了面板上的「重试」之外的显式“再看一眼”：允许**一次**探测。
   *
   * 与 `retry()` 的区别：它**不**清失败计数（那让人工重试才算“新的一轮”），所以
   * 再失败时复活窗口继续逆退（`subagentPollReviveDelay()`）。一条 `agent_settled`
   * 每个 run 只有一次，所以这个入口本身是有界的。
   */
  probe(): void;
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
  const reviveAfterMs = typeof options.reviveAfterMs === "number" && Number.isFinite(options.reviveAfterMs) && options.reviveAfterMs >= 0
    ? Math.floor(options.reviveAfterMs)
    : SUBAGENT_POLL_REVIVE_MS;

  let active = false;
  let dirty = false;
  let inflight = false;
  let suspended = false;
  let failures = 0;
  /**
   * 挂起的起点（最后一次失败的结算时刻）。`null` = 没挂起。
   *
   * `null` 与 `suspended` 同时维护是刻意的：`suspended` 是“现在不发”，`suspendedAt`
   * 是“什么时候退的”—— 后者只给有界复活算窗口（`reviveDelay()`）。
   */
  let suspendedAt: number | null = null;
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

  /**
   * 挂起中是否已经到了“允许一次探测”的时间点。
   *
   * 窗口是逆退的（`subagentPollReviveDelay(failures)`）：30 s → 60 s → 120 s… 5 min。
   * 一条真的坏掉的通道被唤醒的频率因此是有上限的（最坏 5 分钟一次），而且只有在
   * **有事件**时才会发生 —— 空转零请求的不变量不变（`advance()` 本身不发请求）。
   */
  const reviveWindowElapsed = (): boolean => {
    if (suspendedAt === null) return true;
    const window = Math.max(reviveAfterMs, subagentPollReviveDelay(failures));
    return clock.now() - suspendedAt >= window;
  };

  /**
   * 折叠一条成功的回包。**独立** try/catch，不算通道失败（审计 R6-F11）。
   *
   * `onValue` 以前在 `fetch` 的 try 里：它抛一次就会被当成“这次请求失败”，
   * `failures += 1` → `suspended`，面板就此永久挂起（只有人点“重试”能救），
   * 而错误文案是“渲染异常”而不是“通道失败”。两者是完全不同的故障：回包已经
   * 到岸了，出问题的是把回包折进 state 的那一步，重发请求不会让它变好。
   * 所以：不计入 `failures`、不挂起、不重排，只留一行控制台记录。
   */
  const deliverValue = (value: T): void => {
    try {
      options.onValue(value);
    } catch (error) {
      console.error("[subagent-status-poll] onValue threw; snapshot left unapplied", error);
    }
  };

  const flush = async (): Promise<void> => {
    if (!active || inflight || suspended) return;
    if (!dirty) return;
    const token = generation;
    inflight = true;
    // 先清脏标记再发请求：在飞期间新到的事件会重新置脏，落定后再排一次。
    // 纪律 1 的全部实现就在这里 —— 失败分支没有第二处清脏标记的地方（R6-F9）。
    dirty = false;
    let retryIn: number | null = null;
    try {
      const value = await options.fetch();
      if (token !== generation) return;
      failures = 0;
      suspendedAt = null;
      deliverValue(value);
    } catch (error) {
      if (token !== generation) return;
      // 成功分支已在 `await` 之前清过脏标记；这里**没有** `dirty = false`：它删掉之后
      // 7/7 仍然全绿（审计 R6-F9），保留它只会把“任何结算都清脏标记”写成一条不存在
      // 的保证。真正拦住失败风暴的是下面的 `suspended`。
      failures += 1;
      const unavailable = options.onError(error, failures);
      if (unavailable || failures > maxRetries) {
        // 纪律 2：不自动重试 —— 停在这里，等人工 `retry()`、一次 `probe()`
        // （`agent_settled`）或**有界的**事件驱动复活（`reviveDelay()`）。
        suspended = true;
        suspendedAt = clock.now();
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
      suspendedAt = null;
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
      suspendedAt = null;
      failures = 0;
      dirty = false;
      clearTimer();
    },

    markDirty(): void {
      if (!active) return;
      if (suspended) {
        // 有界复活：只有“距上次失败 >= 逆退窗口”的第一条事件允许探测一次。
        // 窗口内的其余事件一律丢弃（它们就是 0.8.190 的 3.7 请求/秒的来源）。
        if (!reviveWindowElapsed()) return;
        suspended = false;
        suspendedAt = null;
      }
      dirty = true;
      schedule(debounceMs);
    },

    probe(): void {
      if (!active) return;
      // 不碰 `failures`：再失败时复活窗口继续逆退（只有人工 `retry()` 才是新一轮）。
      suspended = false;
      suspendedAt = null;
      dirty = true;
      clearTimer();
      schedule(0);
    },

    retry(): void {
      if (!active) return;
      suspended = false;
      suspendedAt = null;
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
