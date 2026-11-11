/**
 * 定时任务的时间语义 —— **纯函数，零 import，零 Date.now()**。
 *
 * 契约来源：`docs/plans/2026-11-10-automation-design-v2.md` §4（时间语义）。
 * 三条不许改的性质：
 *
 * 1. **interval 不漂移**：槽位永远由 `anchorMs`（任务的创建时间 / 最后一次改 schedule 的时间）
 *    推导，**不从 now 推导**。用 now 推进会让 15 s 一次的 tick 变成每一次都往后挪一点，
 *    半天之后「每 60 分钟」就不知道是哪个整点了。
 * 2. **daily 走本地墙钟**：`hour/minute` 是本地时间，返回值是绝对时间戳。跨 DST 那天实际间隔
 *    可能是 23 或 25 小时，仍按本地 09:00 触发 ⇒ 只能用 `new Date(y, m, d, h, m)` 构造本地
 *    时间，**不能**「上次 + 24h」，也不许手动加时区偏移（那等于把服务器时区写死）。
 * 3. **漏槽折叠成一次**：停机期间的 N 个槽只补一次，`nextRunAt` 指向下一个**未来**槽；
 *    停机超过 `MAX_CATCH_UP_LAG_MS` 干脆不补，由调用方写一条 `skipped` 记录。
 *
 * 所有时间都由调用方注入 `nowMs` —— `npm test` 不需要真等，也不需要假时钟。
 */

export type Schedule =
  | { type: "interval"; minutes: number }
  | { type: "daily"; hour: number; minute: number };

/** 最快的巡检节奏。比这更快就是在拿「无人值守」当轮询使。 */
export const MIN_INTERVAL_MINUTES = 5;

/** 连续失败后的退避表（毫秒）。索引 = 连续失败次数 - 1。 */
export const BACKOFF_MS = [30_000, 60_000, 300_000, 900_000];

/** 到这个次数就停止增长（也不清零）——退避不负责「放弃」，那是 state 的事。 */
export const MAX_CONSECUTIVE_FAILURES = 10;

/** 停机超过这个跨度就不补跑：补一次 24h 前的活比不补更危险。 */
export const MAX_CATCH_UP_LAG_MS = 24 * 60 * 60 * 1000;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * 闭集校验：未知 `type`、小时/分钟越界、非整数、`interval` 快于 `MIN_INTERVAL_MINUTES`
 * 一律 `false`。这里**不是**归一化（不把 1 分钟「修正」成 5 分钟）：一个写错的任务应该
 * 显示成「不跑」并让人看见，而不是被悄悄改成另一个节奏。
 */
export function isValidSchedule(value: unknown): value is Schedule {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as { type?: unknown; minutes?: unknown; hour?: unknown; minute?: unknown };
  if (candidate.type === "interval") {
    return isIntegerInRange(candidate.minutes, MIN_INTERVAL_MINUTES, Number.MAX_SAFE_INTEGER);
  }
  if (candidate.type === "daily") {
    return isIntegerInRange(candidate.hour, 0, 23) && isIntegerInRange(candidate.minute, 0, 59);
  }
  return false;
}

/**
 * 期望间隔（ms）：`interval` 用 minutes，`daily` 用 24h。
 *
 * 状态条的 `overdue = nextRunAt < now - 2 × 期望间隔` 用它 —— 注意 daily 用 24h 而不是
 * 「目标时刻 - now」，否则 overdue 会在每天 09:00 之后的一瞬间就成立。
 */
export function intervalMsFor(schedule: Schedule): number {
  return schedule.type === "daily" ? DAY_MS : schedule.minutes * MINUTE_MS;
}

/**
 * `anchor + k × interval`，`k` 取使结果**严格大于** now 的最小整数；
 * `daily` 取「严格晚于 now 的下一个本地 hour:minute」（`anchorMs` 对 daily 无意义，
 * 墙钟本身就是锚点）。
 */
export function nextSlotAfter(schedule: Schedule, anchorMs: number, nowMs: number): number {
  if (schedule.type === "daily") return nextLocalDailyAfter(schedule, nowMs);
  const intervalMs = schedule.minutes * MINUTE_MS;
  // 整数运算（anchor / now 都是毫秒整数，interval 也整数），所以 floor 的边界是精确的；
  // 两个 while 只是兜底：一个防浮点误差让结果 <= now，一个防算出多余的一槽。
  let k = Math.floor((nowMs - anchorMs) / intervalMs) + 1;
  while (anchorMs + k * intervalMs <= nowMs) k += 1;
  while (anchorMs + (k - 1) * intervalMs > nowMs) k -= 1;
  return anchorMs + k * intervalMs;
}

function nextLocalDailyAfter(schedule: { hour: number; minute: number }, nowMs: number): number {
  const now = new Date(nowMs);
  const sameDay = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    schedule.hour,
    schedule.minute,
    0,
    0,
  );
  if (sameDay.getTime() > nowMs) return sameDay.getTime();
  // 顺延一天：本地年月日 + 1，跨月/跨年由 Date 构造函数自己进位（不要手写 28/30/31 天）。
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    schedule.hour,
    schedule.minute,
    0,
    0,
  ).getTime();
}

/**
 * 漏槽折叠：一个任务在启动时问「我是不是漏了槽、补不补」。
 *
 * **两个时间输入不能合并**（这是 v2 §4 里一个真实的陷阱，改前实测踩到）：`anchorMs` 是
 * **网格锚点**（`createdAt` 或最后一次改 schedule 的时间），只给 `nextSlotAfter` 用；
 * `nextRunAtMs` 是任务里存的、**那个本该已经跑过的槽**，只给滞后判定用。
 *
 * 两种「看起来对」的写法都是错的：
 * - `nowMs - anchorMs > MAX_CATCH_UP_LAG_MS` ⇒ 让**任何活过 24 小时的任务永久 skipped**
 *   （anchor 是创建时间、不随运行前移），第一天之后它就再也不会跑；
 * - `prevSlot = nextSlotAfter - interval` 判滞后 ⇒ 死代码：该点在定义上落在
 *   `(now - interval, now]`，任何合法 schedule 都小于 24h。
 *
 * 正确口径是本槽的滞后：`nowMs - nextRunAtMs`。三条规则：
 * - `nextRunAtMs > nowMs` ⇒ 还没到点，欠零次，**原样返回那个槽**（不要用 anchor 重算，
 *   否则每次启动都会把 interval 任务的网格往前挪一格）；
 * - `nowMs - nextRunAtMs > MAX_CATCH_UP_LAG_MS` ⇒ 停机太久：`skipped: true`、`due: false`，
 *   但 `nextRunAt` 仍指向下一个未来槽（靠它回到正常节奏）；
 * - 否则 `due: true`，`nextRunAt` = 下一个**未来**槽（折叠，不补满漏掉的 N 次）。
 *   边界正好 24h **仍然补**（严格大于才算超）。
 */
export interface CatchUpTiming {
  /** 网格锚点：`createdAt` 或最后一次修改 schedule 的时间。 */
  anchorMs: number;
  /** 任务里存的 `nextRunAt`：那个本该已经跑过的槽。 */
  nextRunAtMs: number;
}

export function planCatchUp(
  schedule: Schedule,
  timing: CatchUpTiming,
  nowMs: number,
): { due: boolean; nextRunAt: number; skipped: boolean } {
  const { anchorMs, nextRunAtMs } = timing;
  if (nextRunAtMs > nowMs) {
    return { due: false, nextRunAt: nextRunAtMs, skipped: false };
  }
  const nextRunAt = nextSlotAfter(schedule, anchorMs, nowMs);
  if (nowMs - nextRunAtMs > MAX_CATCH_UP_LAG_MS) {
    return { due: false, nextRunAt, skipped: true };
  }
  return { due: true, nextRunAt, skipped: false };
}

/**
 * 连续失败后的退避：0 → 0，1..4 依次取表，更多（含 `>= MAX_CONSECUTIVE_FAILURES`）
 * 恒取表尾。**不返回 0、不无限增长**：退避表描述的是「下一槽之后再等多久」，
 * 而「连续失败 10 次要不要停」是 state 机（`active` → `paused`）的事，不归它管。
 */
export function backoffFor(consecutiveFailures: number): number {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) return 0;
  const index = Math.min(Math.floor(consecutiveFailures), BACKOFF_MS.length) - 1;
  return BACKOFF_MS[index];
}
