import assert from "node:assert/strict";
import test from "node:test";

const {
  SUBAGENT_POLL_DEBOUNCE_MS,
  createSubagentStatusPoller,
  subagentPollRetryDelay,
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
