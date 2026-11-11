import assert from "node:assert/strict";
import test from "node:test";

const {
  MAX_CONCURRENT_AUTOMATION_RUNS,
  claimTask,
  failureCountAfter,
  lockHolder,
  planStart,
  reconcileTask,
  recoverInterrupted,
  selectDueTasks,
  settleTask,
  summarizeAutomationForStatus,
} = await import("./automation-decisions.ts");
const { MAX_CONSECUTIVE_FAILURES } = await import("./automation-schedule.ts");

const NOW = Date.parse("2026-11-11T02:00:00.000Z");
const LIMITS = { maxConcurrent: MAX_CONCURRENT_AUTOMATION_RUNS, maxConsecutiveFailures: MAX_CONSECUTIVE_FAILURES };

function makeTask(overrides = {}) {
  return {
    id: "t1",
    name: "每日进展汇总",
    cwd: "/tmp/project",
    prompt: "把昨天的提交与失败用例汇总成三段",
    schedule: { type: "interval", minutes: 60 },
    tools: "read-only",
    state: "active",
    sessionId: null,
    nextRunAt: new Date(NOW - 60_000).toISOString(),
    lastRunAt: null,
    lastStatus: null,
    lastErrorCode: null,
    consecutiveFailures: 0,
    createdAt: new Date(NOW - 24 * 60 * 60 * 1000).toISOString(),
    updatedAt: new Date(NOW - 24 * 60 * 60 * 1000).toISOString(),
    recentRuns: [],
    ...overrides,
  };
}

test("claimTask succeeds only while the task is idle (second claim is null)", () => {
  // 顺带钉住：claim 会清掉上一次的 `lastErrorCode`，否则 `running` 会带着旧失败码上屏。
  const afterFailure = makeTask({ id: "x", lastStatus: "interrupted", lastErrorCode: "interrupted" });
  const claimedAfterFailure = claimTask(afterFailure, "run-2", NOW);
  assert.equal(claimedAfterFailure.lastErrorCode, null, "a fresh claim must not inherit the previous error code");

  const task = makeTask();
  const claimed = claimTask(task, "run-1", NOW);

  assert.ok(claimed);
  assert.equal(claimed.lastStatus, "running");
  assert.equal(claimed.runId, "run-1");
  assert.equal(claimed.lastRunAt, new Date(NOW).toISOString());
  // 纯函数：入参没被改。
  assert.equal(task.lastStatus, null);
  assert.equal(task.runId, undefined);

  // 同一个任务再 claim 一次：已经在跑 ⇒ null（这正是"一个 task 至多一个 running run"）。
  assert.equal(claimTask(claimed, "run-2", NOW + 1_000), null);

  // 选中与 claim 之间被暂停/禁用，也不许启动。
  assert.equal(claimTask({ ...task, state: "paused" }, "run-3", NOW), null);
  assert.equal(claimTask({ ...task, state: "disabled" }, "run-3", NOW), null);
});

test("settleTask: session_busy does not count as a failure, timeout does (and 10 counted failures disable)", () => {
  const task = makeTask({ lastStatus: "running", lastRunAt: new Date(NOW - 30_000).toISOString() });
  const settle = (result, from = task) => settleTask(from, { durationMs: 1_000, nextRunAt: NOW + 3600_000, ...result }, NOW, LIMITS);

  // ① 浏览器占着会话：本轮跳过，计数器纹丝不动（连 10 次也不该把任务禁掉）。
  const busy = settle({ status: "failed", errorCode: "session_busy" });
  assert.equal(busy.consecutiveFailures, 0);
  assert.equal(busy.lastStatus, "failed");
  assert.equal(busy.lastErrorCode, "session_busy");
  assert.equal(busy.state, "active");
  assert.equal(busy.runId, null, "结算必须清掉 runId");

  // ② 超时：计入。
  const timedOut = settle({ status: "timeout", errorCode: "timeout" });
  assert.equal(timedOut.consecutiveFailures, 1);
  assert.equal(timedOut.lastStatus, "timeout");

  // ③ 成功清零；④ 累计到 10 次自动 disabled，且之后的成功不会把它改回 active。
  assert.equal(settle({ status: "ok", errorCode: null }, { ...task, consecutiveFailures: 4 }).consecutiveFailures, 0);
  let failing = { ...task, consecutiveFailures: 0 };
  for (let index = 0; index < MAX_CONSECUTIVE_FAILURES - 1; index += 1) {
    failing = settle({ status: "failed", errorCode: "provider_error" }, failing);
  }
  assert.equal(failing.consecutiveFailures, 9);
  assert.equal(failing.state, "active", "第 9 次还没到线");
  failing = settle({ status: "failed", errorCode: "provider_error" }, failing);
  assert.equal(failing.consecutiveFailures, 10);
  assert.equal(failing.state, "disabled", "第 10 次连续失败自动禁用（§2.1）");
  const afterDisable = settle({ status: "ok", errorCode: null }, failing);
  assert.equal(afterDisable.state, "disabled", "只有人能把 disabled 改回 active");

  // ⑤ 同一个结算里，recentRuns 追加一条（并按上限截断由 appendRecentRun 负责）。
  const settled = settle({ status: "ok", errorCode: "downgraded", sessionId: "01a1c60e", catchUp: true });
  assert.equal(settled.recentRuns.length, 1);
  assert.deepEqual(settled.recentRuns[0], {
    at: new Date(NOW).toISOString(),
    status: "ok",
    durationMs: 1_000,
    sessionId: "01a1c60e",
    catchUp: true,
  });
  // downgraded 是一次成功的运行：留痕但清零（§5.7「不阻断本次运行」）。
  assert.equal(settled.consecutiveFailures, 0);
  assert.equal(settled.lastErrorCode, "downgraded");

  // ⑥ 说不出原因的失败按 internal 计入（否则任务永远重试）；failureCountAfter 与结算同一处规则。
  assert.equal(failureCountAfter({ ...task, consecutiveFailures: 2 }, { status: "failed", errorCode: null }), 3);
  assert.equal(settle({ status: "failed", errorCode: null }, { ...task, consecutiveFailures: 2 }).consecutiveFailures, 3);
});

test("selectDueTasks skips disabled/paused/not-yet-due/not-running-eligible tasks and sorts by nextRunAt", () => {
  const due = [
    makeTask({ id: "late", nextRunAt: new Date(NOW - 1_000).toISOString() }),
    makeTask({ id: "early", nextRunAt: new Date(NOW - 120_000).toISOString() }),
    makeTask({ id: "paused", state: "paused" }),
    makeTask({ id: "disabled", state: "disabled" }),
    makeTask({ id: "future", nextRunAt: new Date(NOW + 60_000).toISOString() }),
    makeTask({ id: "running", lastStatus: "running" }),
    makeTask({ id: "bad-schedule", schedule: { type: "weekly", day: 1 } }),
    makeTask({ id: "no-schedule", nextRunAt: null }),
    makeTask({ id: "no-schedule-key", nextRunAt: null }),
  ];
  delete due.at(-1).schedule;

  assert.deepEqual(
    selectDueTasks(due, NOW).map((task) => task.id),
    ["early", "late"],
    "只有 active + 到点 + schedule 合法 + 不在跑；升序",
  );

  // 边缘：正好等于 now 的那一槽算到点。
  assert.deepEqual(
    selectDueTasks([makeTask({ id: "exact", nextRunAt: new Date(NOW).toISOString() })], NOW).map((task) => task.id),
    ["exact"],
  );
  // 空表 / 坏值不抛。
  assert.deepEqual(selectDueTasks([], NOW), []);
});

test("at startup (stale window 0) a run that started a second ago is still a corpse", () => {
  // 回归：`recoverInterrupted()` 只在进程启动时跑一次。曾经用 16 分钟的窗口 ⇒
  // 「崩溃 → 16 分钟内重启」的任务永久卡在 `running`（selectDueTasks 永远跳过它，
  // 也没有任何错误码）。启动时我们刚拿到单实例锁，所以任何 `running` 都是尸体。
  const justStarted = makeTask({
    id: "just-started",
    lastStatus: "running",
    lastRunAt: new Date(NOW - 1_000).toISOString(),
  });
  const { tasks, recovered } = recoverInterrupted([justStarted], NOW, 0);
  assert.deepEqual(recovered, ["just-started"]);
  assert.equal(tasks[0].lastStatus, "interrupted");
  assert.equal(tasks[0].consecutiveFailures, 1);
  // 同一个任务在 16 分钟窗口下确实不会被收 —— 这就是那条 bug 的形态，钉住它。
  const withWindow = recoverInterrupted([justStarted], NOW, 16 * 60 * 1000);
  assert.deepEqual(withWindow.recovered, []);
});

test("recoverInterrupted turns only stale running tasks into interrupted and counts one failure", () => {
  const STALE_MS = 16 * 60 * 1000;
  const stale = makeTask({
    id: "stale",
    lastStatus: "running",
    lastRunAt: new Date(NOW - STALE_MS - 1_000).toISOString(),
    consecutiveFailures: 2,
    runId: "run-9",
  });
  const fresh = makeTask({
    id: "fresh",
    lastStatus: "running",
    lastRunAt: new Date(NOW - 60_000).toISOString(),
  });
  const noStart = makeTask({ id: "no-start", lastStatus: "running", lastRunAt: null });
  const idle = makeTask({ id: "idle" });

  const { tasks, recovered } = recoverInterrupted([stale, fresh, noStart, idle], NOW, STALE_MS);

  assert.deepEqual(recovered, ["stale"]);
  assert.equal(tasks[0].lastStatus, "interrupted");
  assert.equal(tasks[0].lastErrorCode, "interrupted");
  assert.equal(tasks[0].consecutiveFailures, 3, "一次中断计一次失败");
  assert.equal(tasks[0].state, "active");
  assert.equal(tasks[0].runId, null);
  // 没超时的、没有起点的、根本没在跑的：一个都不动。
  assert.equal(tasks[1].lastStatus, "running");
  assert.equal(tasks[2].lastStatus, "running");
  assert.equal(tasks[3].lastStatus, null);
  assert.deepEqual(idle, makeTask({ id: "idle" }));
  // 恢复必须把下一次推到退避之后：否则重启后第一个 tick 原地重新 claim，
  // 一个会带崩进程的任务就成了崩溃循环（实测：kill -9 重启 10 秒后 lastStatus 又变 running）。
  const recoveredAt = Date.parse(tasks[0].nextRunAt);
  assert.ok(recoveredAt > NOW, "nextRunAt must be moved forward");
  // 这条任务的连续失败是 2 → 恢复后 3，退避表第 3 档 = 5 分钟（不是 30s）。
  assert.equal(recoveredAt, NOW + 300_000, "the retry is scheduled behind backoff(3)");
  // 边界：正好等于 staleMs 不算超时（严格大于才算）。
  assert.deepEqual(
    recoverInterrupted([{ ...stale, lastRunAt: new Date(NOW - STALE_MS).toISOString() }], NOW, STALE_MS).recovered,
    [],
  );
});

test("planStart: human activity caps at 1, otherwise maxConcurrent, minus automation's own runs", () => {
  const due = [makeTask({ id: "a" }), makeTask({ id: "b" }), makeTask({ id: "c" })];
  const plan = (humanRunningCount, automationRunningCount) => planStart({
    due, humanRunningCount, automationRunningCount, limits: LIMITS,
  });

  assert.equal(MAX_CONCURRENT_AUTOMATION_RUNS, 2);
  assert.deepEqual(plan(0, 0), ["a", "b"], "没人时最多 maxConcurrent 个");
  assert.deepEqual(plan(0, 1), ["a"], "自己的在跑数量要扣掉");
  assert.deepEqual(plan(0, 2), []);
  assert.deepEqual(plan(1, 0), ["a"], "人类在跑时最多 1 个");
  assert.deepEqual(plan(1, 1), []);
  assert.deepEqual(plan(3, 0), ["a"]);
  // 上限为 0 时不启动（配置成 0 就是关掉，不是"不限"）。
  assert.deepEqual(planStart({ due, humanRunningCount: 0, automationRunningCount: 0, limits: { ...LIMITS, maxConcurrent: 0 } }), []);
  assert.deepEqual(planStart({ due: [], humanRunningCount: 0, automationRunningCount: 0, limits: LIMITS }), []);
});

test("lockHolder is self/other/none, and a dead pid reads as none", () => {
  assert.equal(lockHolder(null, 42, () => true), "none", "没有锁");
  assert.equal(lockHolder({ pid: 42 }, 42, () => true), "self", "锁上是自己 → 接管重写");
  assert.equal(lockHolder({ pid: 41 }, 42, () => true), "other", "另一个活进程 → 本进程不起 tick");
  assert.equal(lockHolder({ pid: 41 }, 42, () => false), "none", "pid 已死 → 回收");
  // isAlive 自己抛错（EPERM 之类）：拿不到证据就不能假定别人活着，否则一次异常就把定时任务永久锁死。
  assert.equal(lockHolder({ pid: 41 }, 42, () => { throw new Error("EPERM"); }), "none");
  // 坏锁（pid 0 / 非数字）：当作没有锁。
  assert.equal(lockHolder({ pid: 0 }, 42, () => true), "none");
  assert.equal(lockHolder({ pid: "41" }, 42, () => true), "none");
});

test("reconcileTask keeps a future nextRunAt (including an off-grid backoff) and repairs only nonsense", () => {
  const schedule = { type: "interval", minutes: 5 };
  const onGrid = makeTask({ id: "grid", nextRunAt: new Date(NOW + 120_000).toISOString() });
  // 退避写下的时间**不在** 5 分钟网格上：它就是恢复之后应该被保留的那个值。
  const backoff = makeTask({ id: "backoff", nextRunAt: new Date(NOW + 30_000).toISOString() });
  const past = makeTask({ id: "past", nextRunAt: new Date(NOW - 60_000).toISOString() });
  const garbage = makeTask({ id: "garbage", nextRunAt: "not-a-date" });
  const farFuture = makeTask({ id: "far", nextRunAt: new Date(NOW + 30 * 24 * 60 * 60 * 1000).toISOString() });
  const paused = makeTask({ id: "paused", state: "paused", nextRunAt: null });
  const badSchedule = makeTask({ id: "bad", schedule: { type: "interval", minutes: 1 } });

  // 窗口内的未来值（网格槽与退避）都不动 —— 实测过一次「重启把退避覆盖成网格槽」。
  assert.equal(reconcileTask(onGrid, NOW), null);
  assert.equal(reconcileTask(backoff, NOW), null, "a backoff scheduled inside the window must survive a restart");
  // 过去的留着，下一个 tick 会当补跑/重试 claim 它。
  assert.equal(reconcileTask(past, NOW), null);
  assert.equal(reconcileTask(paused, NOW), null);
  assert.equal(reconcileTask(badSchedule, NOW), null);
  // 缺失或明显离谱的才重算，且落在未来。
  for (const task of [garbage, farFuture]) {
    const repaired = reconcileTask(task, NOW);
    assert.ok(repaired, `${task.id} must be repaired`);
    assert.ok(Date.parse(repaired.nextRunAt) > NOW);
  }
  assert.deepEqual(schedule, { type: "interval", minutes: 5 });
});

test("summarizeAutomationForStatus: no task is null, and the 7 fields never carry a name/prompt/cwd/sessionId", () => {
  // ① 没有任何任务 → `null`（不是「0 个任务」）：`null` 才让客户端不产出 automation 行。
  assert.equal(summarizeAutomationForStatus([], { lockHolder: "none", nowMs: NOW }), null);
  assert.equal(summarizeAutomationForStatus(undefined, { lockHolder: "none", nowMs: NOW }), null);

  // ② 字段口径：active 计数、最早的可解析 nextRunAt、**最近一次跑过**的那条任务的 verdict。
  const tasks = [
    makeTask({ id: "later", nextRunAt: new Date(NOW + 2 * 60 * 60 * 1000).toISOString() }),
    makeTask({ id: "earlier", nextRunAt: new Date(NOW + 30 * 60 * 1000).toISOString() }),
    makeTask({
      id: "paused-oldest-run",
      state: "paused",
      nextRunAt: new Date(NOW + 5 * 60 * 60 * 1000).toISOString(),
      lastRunAt: new Date(NOW - 50 * 60 * 1000).toISOString(),
      lastStatus: "ok",
      lastErrorCode: null,
    }),
    // 最近的一次运行：排在数组**前面**，所以“按 lastRunAt 取”和“取数组最后一条”会给出不同答案。
    makeTask({
      id: "latest-run",
      state: "paused",
      nextRunAt: null,
      lastRunAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
      lastStatus: "failed",
      lastErrorCode: "provider_error",
    }),
  ];
  const automation = summarizeAutomationForStatus(tasks, { lockHolder: "self", nowMs: NOW });

  assert.equal(automation.total, 4);
  assert.equal(automation.active, 2, "只有 state === 'active' 计入（paused 不算）；paused 的 nextRunAt 也不参与最早那条");
  assert.equal(automation.nextRunAt, new Date(NOW + 30 * 60 * 1000).toISOString(), "最早的那个 active 排期");
  assert.equal(automation.lastStatus, "failed");
  assert.equal(automation.lastErrorCode, "provider_error", "lastErrorCode 必须与 lastStatus 同源");
  assert.equal(automation.overdue, false);
  assert.equal(automation.lockHolder, "self", "原样透传");

  // ③ 数据最小化：投影里**只有**这七个键（任务名 / prompt / cwd / sessionId 会被 15v 从响应体里反查）。
  assert.deepEqual(
    Object.keys(automation).sort(),
    ["active", "lastErrorCode", "lastStatus", "lockHolder", "nextRunAt", "overdue", "total"],
  );
  assert.equal(JSON.stringify(automation).includes("/tmp/project"), false);
  assert.equal(JSON.stringify(automation).includes("每日进展汇总"), false);
  assert.equal(JSON.stringify(automation).includes("把昨天的提交"), false);
});

test("summarizeAutomationForStatus: overdue is nextRunAt < now - 2 x expected interval, and junk never throws", () => {
  const hour = 60 * 60 * 1000;
  const overdueTask = makeTask({ id: "late", nextRunAt: new Date(NOW - 2 * hour - 1_000).toISOString() });
  // 正好落在 2 x 期望间隔上**不算**过期（严格小于）—— 边界写反会让每个任务每天都闪一下 warn。
  const exactlyAtLimit = makeTask({ id: "edge", nextRunAt: new Date(NOW - 2 * hour).toISOString() });
  const withinLimit = makeTask({ id: "ok-late", nextRunAt: new Date(NOW - hour).toISOString() });
  // paused / 非法 schedule / 无排期：不参与过期判定（一个不跑的任务不会过期）。
  const pausedAndLate = makeTask({ id: "paused-late", state: "paused", nextRunAt: new Date(NOW - 30 * hour).toISOString() });
  const badSchedule = makeTask({ id: "bad", schedule: { type: "interval", minutes: 1 }, nextRunAt: new Date(NOW - 30 * hour).toISOString() });
  const noSchedule = makeTask({ id: "none", nextRunAt: new Date(NOW - 30 * hour).toISOString() });
  delete noSchedule.schedule;

  assert.equal(summarizeAutomationForStatus([overdueTask], { lockHolder: "none", nowMs: NOW }).overdue, true);
  assert.equal(summarizeAutomationForStatus([exactlyAtLimit], { lockHolder: "none", nowMs: NOW }).overdue, false);
  assert.equal(summarizeAutomationForStatus([withinLimit], { lockHolder: "none", nowMs: NOW }).overdue, false);
  for (const task of [pausedAndLate, badSchedule, noSchedule]) {
    assert.equal(
      summarizeAutomationForStatus([task], { lockHolder: "none", nowMs: NOW }).overdue,
      false,
      `${task.id} must not be overdue`,
    );
  }

  // daily 用 24h（不是「目标时刻 - now」）：09:00 之后的一瞬间不该立刻过期。
  const daily = makeTask({
    id: "daily",
    schedule: { type: "daily", hour: 9, minute: 0 },
    nextRunAt: new Date(NOW - 30 * hour).toISOString(),
  });
  assert.equal(summarizeAutomationForStatus([daily], { lockHolder: "none", nowMs: NOW }).overdue, false);

  // lockHolder：other 也要原样透传（状态条把它显示成 muted），未知值兑底成 none。
  assert.equal(summarizeAutomationForStatus([withinLimit], { lockHolder: "other", nowMs: NOW }).lockHolder, "other");
  assert.equal(summarizeAutomationForStatus([withinLimit], { lockHolder: "weird", nowMs: NOW }).lockHolder, "none");

  // 脏数据：非对象、坏时间、越界 lastStatus、非字符串错误码 —— 一个都不能抛。
  const junk = summarizeAutomationForStatus(
    [null, {}, { state: "active", nextRunAt: "not-a-date", lastRunAt: "nope", lastStatus: "weird", lastErrorCode: 42 }],
    { lockHolder: "none", nowMs: NOW },
  );
  assert.equal(junk.total, 3);
  assert.equal(junk.active, 1);
  assert.equal(junk.nextRunAt, null);
  assert.equal(junk.lastStatus, null, "越界的 lastStatus 不能原样上屏");
  assert.equal(junk.lastErrorCode, null);
  assert.equal(junk.overdue, false);
});
