import assert from "node:assert/strict";
import test from "node:test";

const {
  SUBAGENT_POLL_DEBOUNCE_MS,
  SUBAGENT_POLL_MAX_REVIVE_MS,
  SUBAGENT_POLL_REVIVE_MS,
  createSubagentStatusPoller,
  subagentPollRetryDelay,
  subagentPollReviveDelay,
} = await import("./subagent-status-poll.ts");

/**
 * 刷新节奏控制器的单测。
 *
 * 这里钉的是 0.8.190 审计 R4-F1 那条事故：`finally { if (dirty) schedule() }` 是
 * 无条件的，而清脏标记只在成功 / 501 两种结算上发生 → 持久失败变成 3.7 请求/秒。
 * 所以本文件里最重要的断言只有两个方向：
 *
 * 1. **失败不放大请求数**（成功才重排，失败即挂起）；
 * 2. **没有任何"时间一到自己复活"的路径**（空转 10 分钟零请求）。
 *
 * 时钟是可注入的：不需要真的等 250 ms / 60 s。
 */

/** 假时钟：`advance()` 按到期时间顺序触发回调，`now` 跟着走。 */
function createFakeClock(start = 1_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();

  const clock = {
    now: () => now,
    setTimer(callback, delayMs) {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, delayMs), callback });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
  };

  return {
    clock,
    now: () => now,
    pendingTimers: () => timers.size,
    /** 推进时间并按序触发所有到期定时器。 */
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let due = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (due === null || timer.at < due.timer.at)) {
            due = { id, timer };
          }
        }
        if (!due) break;
        timers.delete(due.id);
        now = due.timer.at;
        due.timer.callback();
      }
      now = target;
    },
    /** 立即跑掉所有已到期 / 未到期的定时器（用于「就算时间无限也只会发这么多」。 */
    drain() {
      for (let guard = 0; guard < 1_000 && timers.size > 0; guard += 1) {
        const [id, timer] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        timers.delete(id);
        now = Math.max(now, timer.at);
        timer.callback();
      }
    },
  };
}

/** 让微任务 / promise 链跑完（fetch 是 async 的）。 */
async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function createCountingFetch(outcome) {
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    return outcome();
  };
  return { fetch, calls: () => calls };
}

const FAILURE = Object.assign(new Error("upstream is sad"), { code: "SUBAGENT_RPC_TIMEOUT" });

test("一次成功刷新：activate → 一次请求 → 去抖窗口内的事件合并成一次", async () => {
  const fake = createFakeClock();
  const { fetch, calls } = createCountingFetch(() => ({ ok: true }));
  const values = [];
  const errors = [];
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: (value) => values.push(value),
    onError: (error) => { errors.push(error); return false; },
    clock: fake.clock,
  });

  poller.activate();
  fake.advance(0); // activate 排的是 0 ms：假时钟要显式走一步
  await settle();
  assert.equal(calls(), 1, "activate 立刻发一次（打开面板就要看到状态）");
  assert.deepEqual(values, [{ ok: true }]);

  // 子 agent 输出期：10 条事件落在同一个 250 ms 窗口里。
  for (let i = 0; i < 10; i += 1) poller.markDirty();
  assert.equal(calls(), 1, "去抖窗口内不发");
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls(), 2, "10 条事件合并成 1 次请求");

  // 在飞期间新到的事件不叠加：落定后再补排一次。
  poller.markDirty();
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls(), 3);
  assert.equal(errors.length, 0);
  assert.equal(poller.isSuspended(), false);
});

test("连续失败不放大请求数：事件继续来，请求停在 1 次（旧实现是 3.7/s）", async () => {
  const fake = createFakeClock();
  const { fetch, calls } = createCountingFetch(() => { throw FAILURE; });
  const errors = [];
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: () => {},
    onError: (error) => { errors.push(error); return false; },
    clock: fake.clock,
  });

  poller.activate();
  fake.advance(0); // activate 排的是 0 ms：假时钟要显式走一步
  await settle();
  assert.equal(calls(), 1);
  assert.equal(errors.length, 1);
  assert.equal(poller.isSuspended(), true, "一次失败就挂起（默认 maxRetries = 0）");
  assert.equal(poller.failureCount(), 1);

  // 子 agent 还在跑，`jobs-changed` 继续来 —— 旧实现这里开始 3.7 请求/秒。
  for (let i = 0; i < 50; i += 1) {
    poller.markDirty();
    fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
    await settle();
  }
  assert.equal(calls(), 1, "挂起后一条请求都不发");
  assert.equal(errors.length, 1);

  // 就算把所有定时器都跑光，也不会自己复活。
  fake.advance(10 * 60_000);
  fake.drain();
  await settle();
  assert.equal(calls(), 1, "空转 10 分钟零请求");
});

test("连续 3 次失败只发了 3 次请求，之后停住（重试只能由人触发）", async () => {
  const fake = createFakeClock();
  const { fetch, calls } = createCountingFetch(() => { throw FAILURE; });
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: () => {},
    onError: () => false,
    clock: fake.clock,
  });

  poller.activate();
  fake.advance(0); // activate 排的是 0 ms：假时钟要显式走一步
  await settle();
  assert.equal(calls(), 1, "第 1 次失败");

  // 人工重试 2 次 → 一共 3 次失败、3 次请求。
  for (const expected of [2, 3]) {
    poller.markDirty(); // 事件同时还在来：不该有额外请求
    poller.retry();
    fake.advance(0); // retry() 排的是 0 ms
    await settle();
    assert.equal(calls(), expected, `第 ${expected} 次失败`);
    assert.equal(poller.isSuspended(), true, "每次失败后立刻挂起");
    // `retry()` 会把失败计数清零（它开始的是**新的一轮**尝试），所以这里恒为 1。
    assert.equal(poller.failureCount(), 1, "retry 重置失败计数");
  }

  // 3 次失败之后：时间空转 + 事件继续来，一条都不多发。
  for (let i = 0; i < 20; i += 1) poller.markDirty();
  fake.advance(10 * 60_000);
  fake.drain();
  await settle();
  assert.equal(calls(), 3, "连续 3 次失败只发了 3 次请求，之后停住");

  // 重试通道本身仍然 1:1（一次点击 = 一条请求），只是不再自动发生。
  poller.retry();
  fake.advance(0);
  await settle();
  assert.equal(calls(), 4, "第 4 次重试 = 第 4 条请求");
  fake.advance(10 * 60_000);
  fake.drain();
  await settle();
  assert.equal(calls(), 4);
});

test("maxRetries: 1 → 一次带退避的自动重试，然后停住（有界才允许自动重试）", async () => {
  const fake = createFakeClock();
  const { fetch, calls } = createCountingFetch(() => { throw FAILURE; });
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: () => {},
    onError: () => false,
    clock: fake.clock,
    maxRetries: 1,
  });

  poller.activate();
  fake.advance(0); // activate 排的是 0 ms：假时钟要显式走一步
  await settle();
  assert.equal(calls(), 1);

  // 第一次失败 → 排一次退避重试，**不是**立刻发。
  assert.equal(calls(), 1);
  fake.advance(subagentPollRetryDelay(1) - 1);
  await settle();
  assert.equal(calls(), 1, "退避窗口内不发");

  fake.advance(1);
  await settle();
  assert.equal(calls(), 2, "退避到点后重试一次");
  assert.equal(poller.isSuspended(), true, "重试用完就停住");

  fake.advance(10 * 60_000);
  fake.drain();
  await settle();
  assert.equal(calls(), 2);
});

test("退避是指数的且有上限", () => {
  assert.equal(subagentPollRetryDelay(1), 250);
  assert.equal(subagentPollRetryDelay(2), 500);
  assert.equal(subagentPollRetryDelay(3), 1_000);
  assert.equal(subagentPollRetryDelay(50), 30_000, "封顶 30 s");
});

test("deactivate() 之后：定时器清空、事件不再发请求、迟到应答被丢弃", async () => {
  const fake = createFakeClock();
  let release;
  let calls = 0;
  const fetch = () => {
    calls += 1;
    return new Promise((resolve) => { release = resolve; });
  };
  const values = [];
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: (value) => values.push(value),
    onError: () => false,
    clock: fake.clock,
  });

  poller.activate();
  fake.advance(0); // activate 排的是 0 ms：假时钟要显式走一步
  await settle();
  assert.equal(calls, 1);
  assert.equal(poller.isInflight(), true);

  poller.deactivate();
  assert.equal(fake.pendingTimers(), 0, "关面板必须清掉定时器");

  // 面板关着时事件还在来（SSE 是会话级的）。
  poller.markDirty();
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls, 1, "面板关闭 = 一条请求都不发");

  // 迟到的应答属于**上一个**代次：不能写进 state。
  release({ stale: true });
  await settle();
  assert.deepEqual(values, [], "代次不匹配的应答必须丢弃");
  assert.equal(poller.isInflight(), false);
});

test("通道不可用（onError 返回 true）：连 retry() 也不该再发请求", async () => {
  const fake = createFakeClock();
  let calls = 0;
  const poller = createSubagentStatusPoller({
    fetch: async () => { calls += 1; throw Object.assign(new Error("gone"), { code: "SUBAGENT_UNAVAILABLE" }); },
    onValue: () => {},
    onError: () => true,
    clock: fake.clock,
  });

  poller.activate();
  fake.advance(0); // activate 排的是 0 ms：假时钟要显式走一步
  await settle();
  assert.equal(calls, 1);
  assert.equal(poller.isSuspended(), true);

  // 人工重试仍然会（也只会有）一次请求 —— 之后又被 onError 挂起。
  poller.retry();
  fake.advance(0);
  await settle();
  assert.equal(calls, 2, "人工重试发一条，然后停住");
  assert.equal(poller.isSuspended(), true);

  const afterFirstRetry = calls;
  fake.advance(10 * 60_000);
  fake.drain();
  await settle();
  assert.equal(calls, afterFirstRetry, "不可用的通道不会被控制器无限重排");
});

// ── R6-F2：一次瞬时 504 不许让快照永久停更（有界复活） ────────────────────────
//
// 0.8.191 的 `markDirty()` 在 `suspended` 时直接 return，没有任何事件路径能复活：
// 挂起期间点 stop 永远等不到确认（行 `stopping` 满 60 s，而磁盘视图早就 complete）。
// 现在：距上次失败 ≥ 窗口的第一条事件允许**一次**探测；窗口逐次逆退（30 s → 60 s →
// 120 s… 封顶 5 min），所以一条真的坏掉的通道不会被每条事件唤醒一次。

test("一次瞬时 504 之后，30 s 到点的第一条事件只发一次探测", async () => {
  const fake = createFakeClock();
  let failing = true;
  const { fetch, calls } = createCountingFetch(() => {
    if (failing) throw FAILURE;
    return { ok: true };
  });
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: () => {},
    onError: () => false,
    clock: fake.clock,
  });

  poller.activate();
  fake.advance(0);
  await settle();
  assert.equal(calls(), 1, "第一次 504 → 挂起");
  assert.equal(poller.isSuspended(), true);

  // 复活窗口内：事件继续来，一条请求都不发（50 × 250 ms = 12.5 s < 30 s）。
  for (let i = 0; i < 50; i += 1) {
    poller.markDirty();
    fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
    await settle();
  }
  assert.equal(calls(), 1, "窗口内的事件一条请求都不发");

  // 越过 30 s 窗口：**下一条**事件允许一次探测。仍然失败 → 再挂起（不是复活）。
  fake.advance(SUBAGENT_POLL_REVIVE_MS);
  poller.markDirty();
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls(), 2, "到点后只发 1 次探测");
  assert.equal(poller.isSuspended(), true, "探测失败 → 继续挂起");
  assert.equal(poller.failureCount(), 2, "失败计数累加（复活窗口随之拉长）");

  // 第二次失败之后窗口是 60 s：12.5 s 的事件同样一条都不发。
  for (let i = 0; i < 50; i += 1) {
    poller.markDirty();
    fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
    await settle();
  }
  assert.equal(calls(), 2, "逆退窗口内不再探测");

  // 通道恢复：60 s（第二次失败后的逆退窗口）之后的第一条事件探测成功 → 自动刷新复活。
  failing = false;
  fake.advance(subagentPollReviveDelay(2));
  poller.markDirty();
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls(), 3, "探测成功 = 一条请求");
  assert.equal(poller.isSuspended(), false, "成功后恢复自动刷新");
  assert.equal(poller.failureCount(), 0);

  // 恢复之后 `markDirty()` 又回到「去抖合并」的正常节奏。
  poller.markDirty();
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls(), 4);
});

test("逆退是有上限的，且空转（没有事件）仍然零请求", async () => {
  assert.equal(subagentPollReviveDelay(1), 30_000);
  assert.equal(subagentPollReviveDelay(2), 60_000);
  assert.equal(subagentPollReviveDelay(3), 120_000);
  assert.equal(subagentPollReviveDelay(99), SUBAGENT_POLL_MAX_REVIVE_MS, "封顶 5 min");
  assert.equal(SUBAGENT_POLL_MAX_REVIVE_MS, 300_000);

  const fake = createFakeClock();
  const { fetch, calls } = createCountingFetch(() => { throw FAILURE; });
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: () => {},
    onError: () => false,
    clock: fake.clock,
  });
  poller.activate();
  fake.advance(0);
  await settle();
  assert.equal(calls(), 1);

  // 复活是**事件**驱动的：没有事件，时间再走也不会自己发请求。
  fake.advance(10 * 60_000);
  fake.drain();
  await settle();
  assert.equal(calls(), 1, "没有事件就没有观测需求（0.8.191 的「空转零请求」不变量）");
});

test("agent_settled 的 probe() 允许一次探测，但不清失败计数（退避继续累积）", async () => {
  const fake = createFakeClock();
  const { fetch, calls } = createCountingFetch(() => { throw FAILURE; });
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: () => {},
    onError: () => false,
    clock: fake.clock,
  });

  poller.activate();
  fake.advance(0);
  await settle();
  assert.equal(calls(), 1);

  // 立刻 probe（不等窗口）：一次请求，失败后仍挂起，failureCount 变成 2。
  poller.probe();
  fake.advance(0);
  await settle();
  assert.equal(calls(), 2, "probe = 一次请求");
  assert.equal(poller.isSuspended(), true);
  assert.equal(poller.failureCount(), 2, "probe 不清失败计数（retry 才清）");

  // 窗口现在是 60 s（不是 30 s）：30 s 后的第一条事件不发。
  fake.advance(SUBAGENT_POLL_REVIVE_MS);
  poller.markDirty();
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls(), 2, "退避按失败次数累积");

  // 面板关着：probe() 也不发（`activate()` 之外没有 active）。
  poller.deactivate();
  poller.probe();
  fake.advance(0);
  await settle();
  assert.equal(calls(), 2, "关闭的面板连 probe 都不发");
});

// ── R6-F9/F10/F11：三条“删掉也不红”的纪律 ──────────────────────────────────
//
// 这三条都来自审计 R6 的变异测试：删掉对应代码后 7/7 仍然全绿。区别在于处理方式：
// F9 的那一行是**真的没用**（删掉，并把注释改成真实机制）；F10/F11 是**真行为没有
// 被钉住**（补用例）。

test("一次失败结算之后不残留能自己发请求的脏标记（F9）", async () => {
  // 选的是审计建议的**方案 ①**（删掉 catch 里的 `dirty = false`，改注释），不是
  // 方案 ②（留着那行 + 加用例）。理由：那行是**不可观测**的 —— `flush()` 在
  // `await fetch()` 之前就清了脏标记，失败分支要么重新置脏（有界重试）要么挂起
  // （此后 `markDirty`/`flush` 都不看它）。留着一行永不生效的代码，只会把
  // 「任何结算都清脏标记」写成一条不存在的保证，下一个人会按它推理。
  //
  // 钉住的是**代替它的真实不变量**：每一轮结算之后最多只有一个待触发的定时器，
  // 一次失败 = 至多一条后续请求；挂起之后一个定时器都不剩。
  const fake = createFakeClock();
  const { fetch, calls } = createCountingFetch(() => { throw FAILURE; });
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: () => {},
    onError: () => false,
    clock: fake.clock,
    maxRetries: 2,
  });

  poller.activate();
  fake.advance(0);
  await settle();
  assert.equal(calls(), 1);
  assert.equal(poller.isSuspended(), false, "maxRetries: 2 → 第一次失败还没停");
  assert.equal(fake.pendingTimers(), 1, "结算后只有一个定时器（退避那一个）");

  fake.advance(subagentPollRetryDelay(1) - 1);
  await settle();
  assert.equal(calls(), 1, "退避窗口内一条都不发");
  fake.advance(1);
  await settle();
  assert.equal(calls(), 2, "第 2 轮：只有退避那一条，没有“残留脏标记”的额外请求");
  assert.equal(fake.pendingTimers(), 1, "第 2 轮结算后仍然只有一个定时器");

  fake.advance(subagentPollRetryDelay(2));
  await settle();
  assert.equal(calls(), 3, "第 3 轮：有界重试用完");
  assert.equal(poller.isSuspended(), true);
  assert.equal(poller.failureCount(), 3);
  assert.equal(fake.pendingTimers(), 0, "挂起后不剩任何定时器 = 没有脏标记能自己发请求");

  // 就算时间走到底也不会再多一条（窗口内的 markDirty 一律丢弃）。
  for (let i = 0; i < 20; i += 1) poller.markDirty();
  fake.advance(SUBAGENT_POLL_REVIVE_MS - 1);
  fake.drain();
  await settle();
  assert.equal(calls(), 3);
});

test("同一时刻只有一条在飞：在飞期间的事件不会开第二条请求（F10）", async () => {
  // 审计变异 B3：删掉 `flush()` 闸门里的 `inflight` → 7/7 全绿，而探针测到峰值并发 2。
  // 现有用例的 `markDirty()` 都发生在“没有在飞请求”的时刻，所以覆盖不到这一幕。
  const fake = createFakeClock();
  let calls = 0;
  let active = 0;
  let peak = 0;
  const pending = [];
  const fetch = () => {
    calls += 1;
    active += 1;
    peak = Math.max(peak, active);
    return new Promise((resolve) => {
      pending.push(() => {
        active -= 1;
        resolve({ ok: true });
      });
    });
  };
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: () => {},
    onError: () => false,
    clock: fake.clock,
  });

  poller.activate();
  fake.advance(0);
  await settle();
  assert.equal(calls, 1);
  assert.equal(poller.isInflight(), true);

  // 子 agent 还在输出：去抖窗口到点时请求还在飞。
  poller.markDirty();
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls, 1, "在飞期间不发第二条（删掉 inflight 闸门这里会变成 2）");
  assert.equal(peak, 1, "峰值并发 1");

  // 落定后补排一次：脏标记没丢，但也没有多出来的第二条。
  pending.shift()();
  await settle();
  fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
  await settle();
  assert.equal(calls, 2, "在飞期间的事件合并成落定后的一次");
  assert.equal(peak, 1, "全程峰值并发必须是 1");

  pending.shift()();
  await settle();
  assert.equal(poller.isInflight(), false);
  assert.equal(peak, 1);
});

test("onValue 抛异常不算通道失败：不挂起、不计失败、下一条事件照常刷新（F11）", async () => {
  // `onValue` 以前在 `try` 里：抛一次 → `failures = 1` → `suspended`，面板**永久**
  // 挂起且文案是「渲染异常」。回包已经到岸了，重发请求不会让折叠那一步变好。
  const fake = createFakeClock();
  const { fetch, calls } = createCountingFetch(() => ({ ok: true }));
  const delivered = [];
  const errors = [];
  const poller = createSubagentStatusPoller({
    fetch,
    onValue: (value) => {
      delivered.push(value);
      throw new Error("snapshot could not be folded into state");
    },
    onError: (error) => {
      errors.push(error);
      return false;
    },
    clock: fake.clock,
  });

  const originalError = console.error;
  const logged = [];
  console.error = (...args) => { logged.push(args); };
  try {
    poller.activate();
    fake.advance(0);
    await settle();
    assert.equal(calls(), 1);
    assert.equal(delivered.length, 1, "回包确实被交付了一次");
    assert.deepEqual(errors, [], "onValue 的异常不进入 onError");
    assert.equal(poller.failureCount(), 0, "不计入通道失败");
    assert.equal(poller.isSuspended(), false, "面板没有被永久挂起");
    assert.equal(logged.length, 1, "只留一行控制台记录（不是静默吞掉）");

    poller.markDirty();
    fake.advance(SUBAGENT_POLL_DEBOUNCE_MS);
    await settle();
    assert.equal(calls(), 2, "下一条事件照常刷新");
    assert.equal(poller.isSuspended(), false);
    assert.equal(poller.failureCount(), 0);
  } finally {
    console.error = originalError;
  }
});
