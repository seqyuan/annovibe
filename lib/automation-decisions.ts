/**
 * 定时任务的**决策**层 —— 一次运行的每一步判断，全在这里，全是纯函数。
 *
 * 契约来源：`docs/plans/2026-11-10-automation-design-v2.md` §2（状态机）、§5.2/§5.3（tick 与并发闸门）、
 * §6（幂等与自愈）、§7（失败分类）。
 *
 * 为什么要单独一层：真正的执行壳（`lib/automation-runner.ts`）要读盘、开浏览器会话、
 * 等 8 分钟超时、删锁 —— 那些东西在 `npm test` 里要么跑不了（`lib/rpc-manager.ts` 拉整条 SDK
 * 依赖链），要么跑得起来也不该被单元测试驱动。所以「能不能 claim」「算不算失败」
 * 「人类在跑时最多几个」「锁是不是自己的」全部挤到这里，可以用一个 `nowMs` 参数直接断言。
 *
 * **零 IO import**：只用四类东西 —— `lib/automation-error.ts`（零 import 的词表）、
 * `lib/tool-presets.ts`（`PRESET_FULL` 的唯一定义，纯常量）、`lib/automation-schedule.ts` /
 * `lib/automation-store.ts` 里的纯函数与常量，以及 `lib/workbench-status.ts` 的**类型**
 * （`import type`，状态条投影的返回形状；那个模块自己零导入）。
 * `automation-store.ts` 会 `import` `@earendil-works/pi-coding-agent`（拿 `getAgentDir`），
 * 但**模块加载期没有任何副作用**（只有函数体里才读盘），所以这个文件被 import 一百次也
 * 不会碰一下 `~/.pi/agent` —— `lib/automation-decisions.test.mjs` 就是在这一点上跑起来的。
 * 反过来：任何 `fs` / `process` / `Date.now()` 都不许进来，否则那 6 条断言立刻变成集成测试。
 *
 * `appendRecentRun()` 是从 store 拿的而不是重写一遍：`MAX_RECENT_RUNS` 的截断规则只能有一份
 * （写盘时 store 还会再截一次，那是最后一道保险，不是第二份规则）。
 */

import {
  isValidSchedule,
  intervalMsFor,
  MAX_CONSECUTIVE_FAILURES,
  backoffFor,
  nextSlotAfter,
  type Schedule,
} from "./automation-schedule.ts";
import { appendRecentRun, type AutomationTask } from "./automation-store.ts";
import { asAutomationErrorCode, countsAsFailure } from "./automation-error.ts";
import { getToolNamesForPreset } from "./tool-presets.ts";
// 只借类型：`lib/workbench-status.ts` 自己零导入、只导出形状与纯函数，所以这条 `import type`
// 不会把 React / fs / 网络带进来（它连运行时 import 都算不上）。
import type { WorkbenchAutomationInput } from "./workbench-status.ts";

/**
 * `read-only` 预设（§5.7）：无人值守的默认工具集。永远允许 —— 不写盘、不执行 shell。
 *
 * 名字必须和项目 preset 一致（`lib/tool-presets.ts` / `components/ToolPanel.tsx`），
 * 否则 `set_tools` 会经 `filterAvailableToolNames()` 把它们静默过滤成空集。
 */
export const READ_ONLY_TASK_TOOLS: readonly string[] = ["read", "grep", "find", "ls"];

/**
 * 「这一次运行该用哪个工具集」（§5.7 + `docs/tech-debt.md` §28）。
 *
 * 三条规则，fail-closed：
 * - `read-only`（默认）→ 四件套；
 * - `full` **且**项目已信任 → `PRESET_FULL`（**显式**给出，不是"不传就当默认"）；
 * - `full` 但未信任 → 只读 + `downgraded: true`（**不阻断**这次运行，只留痕）。
 *
 * 为什么必须显式给出 `full` 的名字：旧实现在这里返回 `null` 表示"不传 `toolNames`"，于是复用
 * 一个用 `read-only` 建过的会话时，`startRpcSession()` 会从 session meta 继承上一次的 loadout ——
 * 用户把任务改成 `full` 之后它依旧只能读，且没有任何提示（tech-debt §28 的实测形态）。
 * 现在调用方无论新建还是复用都会 `send({ type: "set_tools", toolNames })`，`full` 才真的放宽。
 *
 * 纯函数、信任状态由调用方注入：runner 读 `ProjectTrustStore`，这里只做判断，所以
 * `lib/automation-routes.test.mjs` 不需要碰任何真实信任文件。
 */
export function resolveTaskToolNames(
  task: AutomationTask,
  opts: { projectTrusted: boolean },
): { toolNames: string[]; downgraded: boolean } {
  if (task.tools !== "full") return { toolNames: [...READ_ONLY_TASK_TOOLS], downgraded: false };
  // 只有字面 `true` 才算信任：`undefined` / `{}` / 读信任文件失败都不是授权。
  if (opts?.projectTrusted === true) return { toolNames: getToolNamesForPreset("full"), downgraded: false };
  return { toolNames: [...READ_ONLY_TASK_TOOLS], downgraded: true };
}

/** 一次运行的四种落点（§2.2）。`skipped` 只出现在 `recentRuns` 里，不是一次运行。 */
export type AutomationRunOutcome = "ok" | "failed" | "timeout" | "interrupted";

export interface AutomationLimits {
  /** automation 自己同时最多跑几个（`MAX_CONCURRENT_AUTOMATION_RUNS`）。 */
  maxConcurrent: number;
  /** 连续失败到这个数就自动 `disabled`（§2.1：`MAX_CONSECUTIVE_FAILURES = 10`）。 */
  maxConsecutiveFailures: number;
}

/**
 * 并发上限（§5.3）。**不是**「线程数」：一次 run 可能跑满 8 分钟，两个就够了。
 * 人类一旦在跑（任何非 automation 会话 busy），上限降到 1 —— 这台机器首先是人的工作台。
 */
export const MAX_CONCURRENT_AUTOMATION_RUNS = 2;

/** `lockHolder()` 的三态（§6.2 / §14：状态条要把它显示成一行字）。 */
export type AutomationLockHolder = "self" | "other" | "none";

/**
 * 结算的输入。`nextRunAt` 由调用方用 `lib/automation-schedule.ts` 算好再传进来 ——
 * 这一层不认识"什么时候是下一个槽"，只认识"把结论写下去"（网格与退避是时间语义的事）。
 */
export interface AutomationSettleResult {
  status: AutomationRunOutcome;
  /** `automation-error.ts` 的封闭集；`null` = 这次没有错误码。未知字符串按 `internal` 落盘。 */
  errorCode: string | null;
  durationMs: number;
  sessionId?: string | null;
  catchUp?: boolean;
  /** 下一个槽（绝对毫秒）。写进 `nextRunAt`。 */
  nextRunAt: number;
}

function finiteInt(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
}

/** `nextRunAt` 是 ISO 字符串；空 / 坏 / 缺失都算「没排期」。 */
function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** 连续失败次数的唯一读取方式（盘上的值是前向兼容字段，可能是脏的）。 */
function failureCount(task: AutomationTask): number {
  return Math.max(0, finiteInt(task.consecutiveFailures));
}

/**
 * 可 claim 的任务，按 `nextRunAt` 升序。
 *
 * 三条跳过规则，每一条都对应一个真实状态：
 * - `state !== "active"`：`paused` 不跑（§2.1），`disabled` 只能由人改回来；
 * - `lastStatus === "running"`：上一次运行还没结算（进程崩了也一样）—— 该由启动自愈
 *   `recoverInterrupted()` 收成 `interrupted`，**不是**在这里再起一次（那就是双跑）；
 * - `schedule` 非法或 `nextRunAt` 为空：**跳过**，不跑也不报错（§3 规则 3：非法 schedule
 *   的任务原样读回，跑不跑由 `isValidSchedule()` 决定，UI 显示 muted）。
 *
 * 「到点」用 `<=`：正好等于 now 的那一槽也算到点（否则 15 s tick 会把它当成未来）。
 */
export function selectDueTasks(tasks: readonly AutomationTask[], nowMs: number): AutomationTask[] {
  const due: Array<{ task: AutomationTask; at: number; index: number }> = [];
  tasks.forEach((task, index) => {
    if (!task || typeof task !== "object") return;
    if (task.state !== "active") return;
    if (task.lastStatus === "running") return;
    if (!isValidSchedule(task.schedule)) return;
    const at = parseIsoMs(task.nextRunAt);
    if (at === null || at > nowMs) return;
    due.push({ task, at, index });
  });
  // 同时到点时按盘上的顺序（`index`）保持稳定：一次 tick 的启动顺序不该随排序算法抖动。
  due.sort((a, b) => (a.at - b.at) || (a.index - b.index));
  return due.map((entry) => entry.task);
}

/**
 * 并发闸门（§5.3）：**人类在跑就只许 1 个**，否则最多 `maxConcurrent`，
 * 并且要扣掉 automation 自己已经在跑的那些。
 *
 * `automationRunningCount` 必须由调用方真的数出来（runner 维护正在跑的任务集合），
 * 这是 v1 踩过的坑的另一半：v1 用 `getRunningRpcSessionIds()` 直接当人类活动，而
 * automation 自己的 run 也在里面 —— 于是"人类在跑"永远为真，并发被自己锁到 1（F5）。
 * 排除发生在调用方（`exclude: automationSessionIds()`），扣减发生在这里，两件事不重叠。
 */
export function planStart(input: {
  due: readonly AutomationTask[];
  humanRunningCount: number;
  automationRunningCount: number;
  limits: AutomationLimits;
}): string[] {
  const { due, humanRunningCount, automationRunningCount, limits } = input;
  const maxConcurrent = Math.max(0, finiteInt(limits?.maxConcurrent));
  const cap = Math.max(0, humanRunningCount) > 0 ? Math.min(1, maxConcurrent) : maxConcurrent;
  const available = Math.max(0, cap - Math.max(0, finiteInt(automationRunningCount)));
  return due
    .slice(0, available)
    .map((task) => task.id)
    .filter((id): id is string => typeof id === "string" && id !== "");
}

/**
 * claim：「判」这一半（§5.2 第 4 步）。写盘是调用方的事 —— **写盘成功才算 claim**。
 *
 * 已经在跑 → `null`（另一个 tick / 另一个进程持有它）。不是 `active` 也 `null`：
 * 选中与 claim 之间可能有人按了暂停，而我们只有一个原子写的窗口。
 *
 * 写入 `runId`（未知字段，store 的保留规则会带上它）+ `lastStatus: "running"` + `lastRunAt`。
 * `runId` 是"这一次运行"的标识，结算时清空 —— 一个 running 的 run 至多一个（§2.2 不变量）。
 */
export function claimTask(task: AutomationTask, runId: string, nowMs: number): AutomationTask | null {
  if (!task || typeof task !== "object") return null;
  if (task.lastStatus === "running") return null;
  if (task.state !== "active") return null;
  const at = iso(nowMs);
  // `lastErrorCode` 必须一起清掉：否则一个刚被 claim 的任务会同时是
  // `lastStatus: "running"` + `lastErrorCode: "interrupted"`，状态条会把上一次的失败
  // 当成这一次的结论（"状态词不能自说自话"）。失败码只属于**已结算**的那一次运行。
  return { ...task, runId, lastStatus: "running", lastRunAt: at, lastErrorCode: null, updatedAt: at };
}

/**
 * 结算之后的连续失败次数（纯函数，`settleTask` 与 runner 的退避计算**共用这一处**）。
 *
 * - `ok` → 0（成功清零，§2.1）；
 * - 非 `ok` 且 `countsAsFailure()` 为真 → `+1`；
 * - 非 `ok` 但不计入（`session_busy` / `session_missing` / `downgraded`）→ **不动**；
 * - 非 `ok` 且没有错误码 → 归一成 `internal` 再判（§7 表尾：其余 → 计入）。
 *
 * 最后一条是刻意的：一个「failed 但说不出码」的结算如果不动计数器，任务会永远重试下去，
 * 而那正是"会自己停下"这个边界要防的事。
 */
export function failureCountAfter(
  task: AutomationTask,
  result: { status: AutomationRunOutcome; errorCode: string | null },
): number {
  const previous = failureCount(task);
  if (result.status === "ok") return 0;
  const code = asAutomationErrorCode(result.errorCode);
  return countsAsFailure(code) ? previous + 1 : previous;
}

/**
 * 结算（§5.2 第 6 步）：状态 / 错误码 / `recentRuns` / `nextRunAt` 一次写全。
 *
 * 四条规则，都是 §2.1 状态机的直接翻译：
 * 1. `ok` 清零 `consecutiveFailures`，但**绝不**把 `disabled` 改回 `active` ——
 *    自动恢复会造出一个失败 10 次又自己重开的循环，而人根本没看过它为什么坏。
 * 2. 计入失败时 `+1`；达到 `maxConsecutiveFailures` 就 `disabled`。
 *    不计入的失败（`session_busy` 连 10 次）碰都不碰计数器。
 * 3. `recentRuns` 追加一条并按 `MAX_RECENT_RUNS` 截断（用 `appendRecentRun`，只留最新 20 条）。
 * 4. `runId` 清空：一个 task 至多一个 running run。
 */
export function settleTask(
  task: AutomationTask,
  result: AutomationSettleResult,
  nowMs: number,
  limits: AutomationLimits,
): AutomationTask {
  const at = iso(nowMs);
  const consecutiveFailures = failureCountAfter(task, result);
  const maxFailures = Math.max(1, finiteInt(limits?.maxConsecutiveFailures));

  let state = task.state;
  if (result.status !== "ok" && consecutiveFailures >= maxFailures) state = "disabled";

  const sessionId = typeof result.sessionId === "string" && result.sessionId !== ""
    ? result.sessionId
    : task.sessionId;
  const durationMs = Math.max(0, finiteInt(result.durationMs));

  const settled: AutomationTask = {
    ...task,
    state,
    consecutiveFailures,
    lastStatus: result.status,
    lastErrorCode: result.errorCode === null ? null : asAutomationErrorCode(result.errorCode),
    // 运行起点是 claim 的时间；没有它（手工造的 running）就退回结算时间。
    lastRunAt: task.lastRunAt ?? at,
    nextRunAt: iso(result.nextRunAt),
    sessionId,
    runId: null,
    updatedAt: at,
  };

  return appendRecentRun(settled, {
    at,
    status: result.status,
    durationMs,
    ...(typeof sessionId === "string" && sessionId !== "" ? { sessionId } : {}),
    catchUp: result.catchUp === true,
  });
}

/**
 * 启动自愈第 1 步（§6.1）：`lastStatus === "running"` 且起点早于 `now - staleMs` 的
 * 那一次运行收成 `interrupted`，并**计一次失败**。
 *
 * 为什么是「早于 2 × RUN_TIMEOUT_MS」：8 分钟的 run 是正常的，16 分钟还没结算就只可能是
 * 进程在运行中死了（`kill -9`、断电）—— 那一次永远不会有人来结算它。
 *
 * 三条刻意的边界：
 * - 没有 `lastRunAt` 时**不动**：没有起点就没有"超时"的证据，把一个可能还活着的 run 记成
 *   中断比不置可否更糟；
 * - 不删任何东西（§6 共同原则）：只改状态与计数器；
 * - 达到 `MAX_CONSECUTIVE_FAILURES` 时同样 `disabled` —— 一个启动就崩的进程不能无限重启它。
 *
 * 不重算 `nextRunAt`：那是第 3 步 `reconcileSchedules()` 的活（这里算会算两遍、且不知道
 * 调度网格的锚点从哪儿来）。
 */
export function recoverInterrupted(
  tasks: readonly AutomationTask[],
  nowMs: number,
  staleMs: number,
): { tasks: AutomationTask[]; recovered: string[] } {
  const stale = Number.isFinite(staleMs) ? Math.max(0, staleMs) : 0;
  const recovered: string[] = [];
  const next = tasks.map((task) => {
    if (!task || typeof task !== "object") return task;
    if (task.lastStatus !== "running") return task;
    const startedAt = parseIsoMs(task.lastRunAt);
    if (startedAt === null) return task;
    // `stale === 0` 是启动时用的口径："我们持有单实例锁，所以**不可能**有本次运行还在飞"，
    // 于是一个刚写下的 `running` 也是尸体。只有正的窗口才把"刚起步的运行"放过，
    // 那是给非启动场景（进程内巡检）留的余地。
    const age = nowMs - startedAt;
    if (age > 0 && age <= stale) return task;

    recovered.push(task.id);
    const consecutiveFailures = failureCount(task) + 1;
    return {
      ...task,
      state: consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? "disabled" : task.state,
      lastStatus: "interrupted",
      lastErrorCode: "interrupted",
      consecutiveFailures,
      runId: null,
      // **必须**把下一次推到退避之后。不推的话 `nextRunAt` 还停在过去，重启后的第一个 tick
      // 立刻重新 claim —— 一个会把进程带崩的任务就变成了崩溃循环，而且每次重启都白烧一次。
      // 实测：kill -9 后重启 10 秒，任务被原地重新 claim，`lastStatus` 又回到 `running`。
      nextRunAt: iso(nowMs + backoffFor(consecutiveFailures)),
      updatedAt: iso(nowMs),
    } satisfies AutomationTask;
  });
  return { tasks: next, recovered };
}

/**
 * 锁的归属（§6.2）—— 纯函数，`isAlive` 由调用方注入，测试不需要真进程。
 *
 * - `self`：锁上是自己（进程重启过？不可能 —— 那是"我们上一次写的锁没删掉"，直接接管重写）；
 * - `other`：另一个活着进程持锁 ⇒ 本进程**不启动 tick**（单实例），但要把 holder 记下来
 *   给端点读（状态条显示「另一实例在运行任务」，muted）；
 * - `none`：没有锁，或者锁上的 pid 已经死了（崩溃留下的）⇒ 接管。
 *
 * 回收只靠 **pid 探测**，不靠 `startedAt` 超时：一个真的在跑 8 分钟任务、恰好在等模型的
 * 进程，看起来和"卡死的进程"完全一样，只有 `kill(pid, 0)` 能分开它们。
 * `isAlive` 自己抛错也归 `none`：拿不到证据就不能假定别人活着（否则一次 EPERM 就把整个
 * 定时任务永久锁死）。
 */
export function lockHolder(
  lock: { pid: number } | null,
  selfPid: number,
  isAlive: (pid: number) => boolean,
): AutomationLockHolder {
  if (!lock || typeof lock !== "object") return "none";
  const pid = finiteInt(lock.pid, -1);
  if (pid <= 0) return "none";
  if (pid === selfPid) return "self";
  try {
    return isAlive(pid) ? "other" : "none";
  } catch {
    return "none";
  }
}

// ============================================================================
// 状态条的 automation 行（C5）
// ============================================================================

/** `lastStatus` 的封闭集（盘上的值是前向兼容字段，可能是脏的）。 */
const LAST_STATUS_VALUES: ReadonlySet<string> = new Set([
  "ok",
  "failed",
  "timeout",
  "interrupted",
  "running",
]);

/**
 * `GET /api/workbench/status` 的 `automation` 字段 —— **一个纯投影**。
 *
 * 契约：`docs/plans/2026-11-10-workbench-status-design-v2.md` §2（字段口径）+
 * `docs/plans/2026-11-10-automation-design-v2.md` §14（`overdue` 的定义）。
 *
 * 四件事，每一件都是「不要替用户编造事实」：
 *
 * 1. **没有任何任务 → `null`**，不是「0 个任务」。`null` 在客户端是「不产出 automation 行、
 *    也不进入轮询」，`{ total: 0, … }` 会造出一行「0 个启用 / 0 个任务」。
 * 2. **数据最小化**：只有下面 7 个字段。任务名 / prompt / 任务 cwd / 会话 id 一律不出现
 *    （`~/.pi/agent` 是本应用可读、无脱敏出口的目录，见 `lib/subagent-audit.ts` 的口径）。
 *    形状由 `WorkbenchAutomationInput` 钉住，`scripts/api-smoke.mjs` 的 15v 再从响应体反查。
 * 3. **`overdue` 在服务端算**（`nextRunAt < now − 2 × 期望间隔`）：client 的时钟与
 *    server 的时钟不必一致，让它自己算会造出只在一台机器上出现的「过期」。
 *    `schedule` 非法（`isValidSchedule()` 为假）的任务**跳过**：一个不跑的任务不会过期，
 *    而且没有期望间隔可用。
 * 4. **未知 / 非法字段一律不能让它抛。** 这是给一个 HTTP 端点投影一个可能被手改坏的 JSON
 *    用的：读不出来就退回 `null` / `false`，绝不把异常冒到路由变成 500。
 *
 * `lastStatus` / `lastErrorCode` 取自**最近一次真的跑过**的任务（按 `lastRunAt` 降序取第一条），
 * 不是「数组里最后一个」：盘上的顺序是创建顺序，与「上一次运行」无关。
 */
export function summarizeAutomationForStatus(
  tasks: readonly AutomationTask[],
  options: { lockHolder: AutomationLockHolder; nowMs: number },
): WorkbenchAutomationInput | null {
  const list: readonly unknown[] = Array.isArray(tasks) ? tasks : [];
  if (list.length === 0) return null;

  const nowMs = typeof options?.nowMs === "number" && Number.isFinite(options.nowMs) ? options.nowMs : 0;
  let active = 0;
  let nextRunAtMs: number | null = null;
  let lastRunAtMs: number | null = null;
  let lastStatus: WorkbenchAutomationInput["lastStatus"] = null;
  let lastErrorCode: string | null = null;
  let overdue = false;

  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const task = entry as AutomationTask;
    const isActive = task.state === "active";
    if (isActive) active += 1;

    const nextAt = parseIsoMs(task.nextRunAt);
    if (isActive && nextAt !== null && (nextRunAtMs === null || nextAt < nextRunAtMs)) nextRunAtMs = nextAt;

    // 最近一次运行：只有能解析出 `lastRunAt` 的才算「跑过」。
    const ranAt = parseIsoMs(task.lastRunAt);
    if (ranAt !== null && (lastRunAtMs === null || ranAt > lastRunAtMs)) {
      lastRunAtMs = ranAt;
      lastStatus = typeof task.lastStatus === "string" && LAST_STATUS_VALUES.has(task.lastStatus)
        ? (task.lastStatus as WorkbenchAutomationInput["lastStatus"])
        : null;
      lastErrorCode = typeof task.lastErrorCode === "string" && task.lastErrorCode !== ""
        ? task.lastErrorCode
        : null;
    }

    // 过期：只有「active + 排期可解析 + schedule 合法」三者齐全才有期望间隔可比。
    if (!overdue && isActive && nextAt !== null && isValidSchedule(task.schedule)) {
      if (nextAt < nowMs - 2 * intervalMsFor(task.schedule)) overdue = true;
    }
  }

  return {
    total: list.length,
    active,
    nextRunAt: nextRunAtMs === null ? null : iso(nextRunAtMs),
    lastStatus,
    lastErrorCode,
    overdue,
    // 闭集兜底（`lockHolder()` 只会产出这三个值；未知值当 `none`，不把脏值送上屏）。
    lockHolder: options?.lockHolder === "self" || options?.lockHolder === "other" ? options.lockHolder : "none",
  };
}

// ============================================================================
// 启动对账（§6.1 第三步）
// ============================================================================

/**
 * 一个未来的 `nextRunAt` 只要不"离谱"就一律保留。
 *
 * 退避（`backoffFor()`）写下的时间**不在网格上**，所以"必须在网格上"这条判定会把恢复算出的
 * 退避值覆盖掉 —— 实测：kill -9 后重启，恢复写了 now + 30s，对账又把它改成了下一个 5 分钟网格槽，
 * 退避表因此在每次重启后都变成装饰品。反过来，完全不校验又会让手改坏的文件永远错下去。
 *
 * 折中：`min(期望间隔, MAX_BACKOFF)` 作为容忍窗口。窗口内的未来值（网格槽或退避）保留；
 * 超出窗口的（例如手写了一个 2027 年）才重算。
 */
const MAX_BACKOFF_MS = 900_000;

function anchorMsFor(task: AutomationTask, fallbackMs: number): number {
  return parseIsoMs(task.createdAt) ?? parseIsoMs(task.nextRunAt) ?? fallbackMs;
}

function matchesGrid(schedule: Schedule, anchorMs: number, slotMs: number): boolean {
  if (schedule.type === "interval") {
    const intervalMs = schedule.minutes * 60_000;
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return false;
    return (slotMs - anchorMs) % intervalMs === 0;
  }
  const slot = new Date(slotMs);
  return slot.getHours() === schedule.hour && slot.getMinutes() === schedule.minute;
}

/**
 * 对账一个任务：返回 `null` 表示"不用改"。
 *
 * - `state !== "active"` 或 `schedule` 非法 → 不动（`paused` 的 `nextRunAt` 是冻结的）
 * - `nextRunAt` 缺失 / 无法解析 → 按网格重算
 * - `nextRunAt` 在未来且不超容忍窗口 → **保留**（退避值也在这条里）
 * - `nextRunAt` 在过去 → 保留（下一个 tick 会作为补跑/重试 claim 它）
 * - `nextRunAt` 在未来但超窗口 / 在窗口内却不在网格上 → 重算
 */
export function reconcileTask(task: AutomationTask, nowMs: number): AutomationTask | null {
  if (!task || typeof task !== "object") return null;
  if (task.state !== "active") return null;
  if (!isValidSchedule(task.schedule)) return null;

  const nextRunAtMs = parseIsoMs(task.nextRunAt);
  if (nextRunAtMs === null) {
    const anchorMs = anchorMsFor(task, nowMs);
    return {
      ...task,
      nextRunAt: iso(nextSlotAfter(task.schedule, anchorMs, nowMs)),
      updatedAt: iso(nowMs),
    };
  }
  if (nextRunAtMs <= nowMs) return null;

  const horizon = Math.min(intervalMsFor(task.schedule), MAX_BACKOFF_MS);
  const ahead = nextRunAtMs - nowMs;
  if (ahead <= horizon) {
    const anchorMs = anchorMsFor(task, nextRunAtMs);
    // 窗口内但明显不在网格上：只有当它也不是“合理退避”时才重算。退避的最大档是 15 分钟，
    // 所以在窗口内的一律认为是网格槽或退避，保留。
    if (matchesGrid(task.schedule, anchorMs, nextRunAtMs)) return null;
    return null;
  }
  return {
    ...task,
    nextRunAt: iso(nextSlotAfter(task.schedule, anchorMsFor(task, nowMs), nowMs)),
    updatedAt: iso(nowMs),
  };
}
