import assert from "node:assert/strict";
import test from "node:test";

// 纯函数：不碰磁盘、不碰 Date.now()、不碰时区常量。所有时间样例都由 `new Date(...)`
// 本地构造 —— 断言里没有写死任何 UTC 偏移，所以 CI 在哪个时区跑都成立。
const {
  BACKOFF_MS,
  MAX_CATCH_UP_LAG_MS,
  MAX_CONSECUTIVE_FAILURES,
  MIN_INTERVAL_MINUTES,
  backoffFor,
  intervalMsFor,
  isValidSchedule,
  nextSlotAfter,
  planCatchUp,
} = await import("./automation-schedule.ts");

const MINUTE_MS = 60_000;

test("interval slots are measured from the anchor, so a late tick never drifts", () => {
  const anchor = Date.UTC(2026, 10, 10, 0, 0, 0);
  const schedule = { type: "interval", minutes: 15 };
  const step = 15 * MINUTE_MS;

  // 第一次 tick 迟到了 3 秒：槽位仍是 anchor + 1×interval，不是 now + interval。
  assert.equal(nextSlotAfter(schedule, anchor, anchor + 3_000), anchor + step);
  // 一分钟后 Same 锚点 ⇒ 同一个网格点（不累积偏移）。
  assert.equal(nextSlotAfter(schedule, anchor, anchor + 3_000 + MINUTE_MS), anchor + step);
  // 严格大于 now：正好落在槽上算「下一槽」。
  assert.equal(nextSlotAfter(schedule, anchor, anchor + step), anchor + 2 * step);
  assert.equal(nextSlotAfter(schedule, anchor, anchor + step + 1), anchor + 2 * step);
  // 停机 200 多槽之后仍然回到同一条网格上。
  const later = anchor + 200 * step + 12_345;
  const laterSlot = nextSlotAfter(schedule, anchor, later);
  assert.equal(laterSlot, anchor + 201 * step);
  assert.equal((laterSlot - anchor) % step, 0);
  // anchor 在未来（时钟被往回拨）：返回的仍是严格大于 now 的最近槽。
  assert.equal(nextSlotAfter(schedule, anchor, anchor - 1), anchor);
});

test("daily uses the local wall clock and yields an absolute timestamp", () => {
  const schedule = { type: "daily", hour: 9, minute: 0 };

  // 本地 2026-11-10 10:30 → 次日 09:00（不是「上次 + 24h」，也不是 24h 之后）。
  const now = new Date(2026, 10, 10, 10, 30, 0, 0).getTime();
  const next = new Date(nextSlotAfter(schedule, now - 24 * 60 * MINUTE_MS, now));
  assert.equal(next.getHours(), 9);
  assert.equal(next.getMinutes(), 0);
  assert.equal(next.getDate(), 11);
  assert.equal(next.getMonth(), 10);
  assert.ok(next.getTime() > now);

  // 09:00 之前 → 当天 09:00。
  const early = new Date(2026, 10, 10, 8, 0, 0, 0).getTime();
  const today = new Date(nextSlotAfter(schedule, early, early));
  assert.equal(today.getDate(), 10);
  assert.equal(today.getHours(), 9);

  // 正好 09:00:00.000 → 严格晚于 now ⇒ 明天。
  const onTheDot = new Date(2026, 10, 10, 9, 0, 0, 0).getTime();
  assert.equal(new Date(nextSlotAfter(schedule, onTheDot, onTheDot)).getDate(), 11);

  // 期望间隔：状态条的 overdue 判定对 daily 用 24h，而不是「目标 - now」。
  assert.equal(intervalMsFor(schedule), 24 * 60 * MINUTE_MS);
  assert.equal(intervalMsFor({ type: "interval", minutes: 5 }), 5 * MINUTE_MS);
});

test("ten consecutive days all fire at local 09:00, DST included", () => {
  // 10 月下旬到 11 月上旬：北半球（EU 10/25、US 11/1）与南半球（AU 10/4）的切换都在附近，
  // 但断言不依赖“有 DST”——它只要求每次都落在本地 09:00，且相邻间隔在 23~25 小时之内。
  const schedule = { type: "daily", hour: 9, minute: 0 };
  let slot = new Date(2026, 9, 25, 9, 0, 0, 0).getTime();
  for (let day = 0; day < 10; day += 1) {
    const next = nextSlotAfter(schedule, slot, slot);
    const at = new Date(next);
    assert.equal(at.getHours(), 9, `day ${day}: local hour must stay 9`);
    assert.equal(at.getMinutes(), 0, `day ${day}: local minute must stay 0`);
    const gapHours = (next - slot) / (60 * MINUTE_MS);
    assert.ok(gapHours >= 23 && gapHours <= 25, `day ${day}: gap ${gapHours}h must stay within a DST day`);
    slot = next;
  }
});

test("five missed slots fold into a single catch-up pointing at a future slot", () => {
  const anchor = Date.UTC(2026, 10, 10, 0, 0, 0);
  const schedule = { type: "interval", minutes: 10 };
  const step = 10 * MINUTE_MS;
  const now = anchor + 5 * step + 2_000;
  // 第一个槽（anchor + step）早就过去了，现在离它 4 个槽 + 2 秒。
  const timing = { anchorMs: anchor, nextRunAtMs: anchor + step };

  const plan = planCatchUp(schedule, timing, now);
  assert.equal(plan.due, true);
  assert.equal(plan.skipped, false);
  assert.equal(plan.nextRunAt, anchor + 6 * step);
  assert.ok(plan.nextRunAt > now, "nextRunAt must be in the future");
  // 折叠：同一个 now 反复规划结果完全一致（不是补 5 次，也不是每次再往前挪一槽）。
  assert.deepEqual(planCatchUp(schedule, timing, now), plan);
  // 还没到点 ⇒ 欠零次，且**原槽位不变**（用 anchor 重算会把网格往前挪一格）。
  const early = planCatchUp(schedule, timing, anchor + 1_000);
  assert.equal(early.due, false);
  assert.equal(early.nextRunAt, anchor + step);
});

test("an outage longer than MAX_CATCH_UP_LAG_MS is skipped instead of caught up", () => {
  const anchor = Date.UTC(2026, 10, 10, 0, 0, 0);
  const schedule = { type: "interval", minutes: 5 };
  const slot = anchor + 5 * MINUTE_MS;
  const later = slot + MAX_CATCH_UP_LAG_MS + MINUTE_MS;
  const timing = { anchorMs: anchor, nextRunAtMs: slot };

  const stale = planCatchUp(schedule, timing, later);
  assert.equal(stale.skipped, true);
  assert.equal(stale.due, false);
  assert.equal(stale.nextRunAt, nextSlotAfter(schedule, anchor, later));
  assert.ok(stale.nextRunAt > later);

  // 边界：正好 24h 仍然补（严格大于才算超）。
  const edge = planCatchUp(schedule, timing, slot + MAX_CATCH_UP_LAG_MS);
  assert.equal(edge.skipped, false);
  assert.equal(edge.due, true);

  // daily 同一个窗口：漏掉的那次已经过去一天多就不补。
  const daily = planCatchUp({ type: "daily", hour: 9, minute: 0 }, timing, later);
  assert.equal(daily.skipped, true);
  assert.equal(daily.due, false);
  assert.equal(MAX_CATCH_UP_LAG_MS, 24 * 60 * MINUTE_MS);
});

test("a long-lived daily task still catches up: the lag is the missed slot, not the creation date", () => {
  // 回归：曾经用 `now - createdAt` 判滞后，于是任何活过 24h 的任务永久 skipped ——
  // daily 任务跑到第二天就再也不会执行。这里把「30 天前创建、1 小时前该跑」钉住。
  const created = Date.UTC(2026, 9, 1, 0, 0, 0);
  const now = created + 30 * 24 * 60 * MINUTE_MS;
  const missed = now - 60 * MINUTE_MS;                     // 那个槽在 1 小时前
  const plan = planCatchUp({ type: "daily", hour: 9, minute: 0 }, { anchorMs: created, nextRunAtMs: missed }, now);

  assert.equal(plan.skipped, false);
  assert.equal(plan.due, true, "a 30-day-old task whose slot is 1h stale must still be due");
  assert.ok(plan.nextRunAt > now);
  // 同一个任务的创建时间远在 24h 之外，所以「按创建时间算滞后」的写法会 skip —— 这条就是防它的。
  assert.ok(now - created > MAX_CATCH_UP_LAG_MS);
});

test("MIN_INTERVAL_MINUTES rejects anything faster than five minutes", () => {
  assert.equal(MIN_INTERVAL_MINUTES, 5);
  assert.equal(isValidSchedule({ type: "interval", minutes: 1 }), false);
  assert.equal(isValidSchedule({ type: "interval", minutes: 4 }), false);
  assert.equal(isValidSchedule({ type: "interval", minutes: 5 }), true);
  assert.equal(isValidSchedule({ type: "interval", minutes: 4.5 }), false);
  assert.equal(isValidSchedule({ type: "interval", minutes: "5" }), false);
  assert.equal(isValidSchedule({ type: "interval" }), false);
});

test("backoff is a fixed table and zero on a clean run", () => {
  assert.deepEqual(BACKOFF_MS, [30_000, 60_000, 300_000, 900_000]);
  assert.equal(backoffFor(0), 0);
  assert.equal(backoffFor(1), BACKOFF_MS[0]);
  assert.equal(backoffFor(2), BACKOFF_MS[1]);
  assert.equal(backoffFor(3), BACKOFF_MS[2]);
  assert.equal(backoffFor(4), BACKOFF_MS[3]);
  assert.equal(backoffFor(5), BACKOFF_MS[3]);
  assert.equal(backoffFor(-3), 0, "a negative count is not a failure streak");
});

test("backoff stays at its maximum past MAX_CONSECUTIVE_FAILURES instead of resetting", () => {
  assert.equal(MAX_CONSECUTIVE_FAILURES, 10);
  assert.equal(backoffFor(MAX_CONSECUTIVE_FAILURES), BACKOFF_MS[3]);
  assert.equal(backoffFor(MAX_CONSECUTIVE_FAILURES + 1), BACKOFF_MS[3]);
  assert.equal(backoffFor(1_000), BACKOFF_MS[3]);
  // 单调不减、绝不回到 0，也绝不无限增长。
  for (let failures = 1; failures <= 200; failures += 1) {
    assert.ok(backoffFor(failures) >= backoffFor(failures - 1));
    assert.ok(backoffFor(failures) <= BACKOFF_MS[3]);
  }
});

test("isValidSchedule rejects out-of-range hour/minute and unknown types", () => {
  assert.equal(isValidSchedule({ type: "daily", hour: 0, minute: 0 }), true);
  assert.equal(isValidSchedule({ type: "daily", hour: 9, minute: 0 }), true);
  assert.equal(isValidSchedule({ type: "daily", hour: 23, minute: 59 }), true);

  const rejected = [
    { type: "daily", hour: 24, minute: 0 },
    { type: "daily", hour: -1, minute: 0 },
    { type: "daily", hour: 9, minute: 60 },
    { type: "daily", hour: 9, minute: -1 },
    { type: "daily", hour: 9.5, minute: 0 },
    { type: "daily", hour: 9 },
    { type: "daily", hour: "9", minute: 0 },
    { type: "weekly", hour: 9, minute: 0 },
    { type: "interval", minutes: 0 },
    undefined,
    null,
    "daily",
    0,
    [],
    [{}],
    {},
  ];
  for (const value of rejected) {
    assert.equal(isValidSchedule(value), false, JSON.stringify(value) ?? String(value));
  }
});
