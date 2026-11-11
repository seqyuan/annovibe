/**
 * 模型可调用的创建工具 —— **全部判定**都在这里。
 *
 * 契约来源：`docs/plans/2026-11-11-automation-create-tool.md` §3 / §4。
 *
 * 三条不许改的性质：
 *
 * 1. **纯函数、零 IO**：不读盘、不读 `process.env`、不碰 `Date.now()`。所有时间与"外部世界
 *    的答案"（这个 cwd 在不在允许根里、现在有几个任务、新 id 是什么）都由 `deps` 注入 ——
 *    于是 §7 的 8 条断言不需要临时目录，也不需要假时钟。
 * 2. **模型只能提案，人才能启用**：产出的任务**恒为** `state: "paused"` + `tools: "read-only"`。
 *    这里没有 `state` / `tools` 入参，所以"让模型自己启用"不是被校验挡住，而是压根不存在。
 * 3. **拒绝是一个闭集**：`CreateTaskRejection` 只有七个成员，每个都由一个具体条件触发
 *    （见 `PLAN_REJECTION_CONDITIONS`）。不接受"顺手归一化"（1 分钟「修正」成 5 分钟）——
 *    一个写错的任务应当被拒绝并说清原因，而不是被悄悄改成另一个东西。
 */

import { isAbsolute } from "node:path";
import { isValidSchedule, nextSlotAfter, type Schedule } from "./automation-schedule.ts";
import type { AutomationTask } from "./automation-store.ts";

/** 单个会话最多能创建几个（裁决 C）。 */
export const MAX_TOOL_TASKS_PER_SESSION = 3;
/** 工具创建的任务总数上限（裁决 C）。`MAX_TASKS = 100` 留给 CLI / 手写 JSON。 */
export const MAX_TOOL_TASKS_GLOBAL = 20;

/**
 * 与 `lib/automation-store.ts` 的 `MAX_NAME_LENGTH` / `MAX_PROMPT_LENGTH` **同值**。
 *
 * 为什么这里再写一遍而不是 import 那个常量：那两个常量住在 store 里，而 store 一被 import
 * 就会带上 `node:fs`（本模块的红线是零 IO）。`npm test` 的 3 / 4 条把 80 / 8000 这两个边界
 * 逐字钉住了，所以两边一旦漂移会先红在测试上，而不是等到写盘时抛 `AutomationStoreError`。
 */
export const MAX_CREATE_NAME_LENGTH = 80;
export const MAX_CREATE_PROMPT_LENGTH = 8000;

export type CreateTaskRejection =
  | "INVALID_SCHEDULE"
  | "INVALID_NAME"
  | "INVALID_PROMPT"
  | "INVALID_CWD"
  | "SESSION_LIMIT"
  | "GLOBAL_LIMIT"
  | "STORE_UNREADABLE";

/** 每个拒绝码的触发条件，一处写清（报告与文档都从这里抄，避免两套说法）。 */
export const PLAN_REJECTION_CONDITIONS: Readonly<Record<CreateTaskRejection, string>> = {
  INVALID_SCHEDULE: "`isValidSchedule(schedule)` 为假：未知 type、越界、非整数、`interval.minutes < 5`",
  INVALID_NAME: "`name` 去空白后为空，或超过 80 码点（emoji 算 1 个）",
  INVALID_PROMPT: "`prompt` 去空白后为空，或超过 8000 码点",
  INVALID_CWD: "`cwd` 不是绝对路径，或 `deps.isCwdAllowed(cwd)` 说它不存在 / 不在允许根内",
  SESSION_LIMIT: "本会话已创建 ≥ 3 个 `createdBy: \"tool\"` 的任务",
  GLOBAL_LIMIT: "`createdBy: \"tool\"` 的任务总数 ≥ 20",
  STORE_UNREADABLE: "`automations.json` 读失败（损坏 / 权限）：拒绝创建且**不覆盖**用户文件",
};

export interface CreateTaskRequest {
  name: string;
  prompt: string;
  schedule: unknown;
  cwd?: string;
}

export interface CreateTaskDeps {
  /** 调用时刻（ms）。同时是 interval 任务的网格锚点 = 任务的 `createdAt`。 */
  nowMs: number;
  /** 会话的 cwd：`cwd` 缺省时用它，并且**同样**要过 `isCwdAllowed`。 */
  sessionCwd: string;
  /** 允许根判定（`isProjectCwdAllowed` 的同步投影；不存在 / 不可解析一律 `false`）。 */
  isCwdAllowed: (cwd: string) => boolean;
  /** 现有任务：用于两条上限与 id 去重。 */
  tasks: readonly AutomationTask[];
  sessionId: string;
  maxPerSession?: number;
  maxToolCreated?: number;
  /** 由调用方注入（`crypto.randomUUID`）—— 纯函数自己生不出随机数。 */
  newTaskId: string;
}

function codePointLength(value: string): number {
  return [...value].length;
}

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function countToolCreated(tasks: readonly AutomationTask[], predicate?: (task: AutomationTask) => boolean): number {
  return tasks.filter((task) => task?.createdBy === "tool" && (!predicate || predicate(task))).length;
}

/**
 * id 去重：注入的 id 撞上现有任务时补一个 `-2` / `-3` 后缀。
 *
 * 纯函数没有随机源，所以"再摇一个 uuid"做不到；而静默覆盖同 id 的任务是最坏的一种失败
 * （两个会话的任务互相顶掉，界面上只剩一个）。后缀是确定性的，测试也能复现。
 */
function uniqueTaskId(candidate: string, tasks: readonly AutomationTask[]): string {
  const taken = new Set(tasks.map((task) => task?.id));
  const base = candidate.trim() === "" ? "task" : candidate;
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * 全部判定在这里；`deps` 把 IO 结果（是否可信根、现有任务、新 id）喂进来。
 *
 * 判定顺序与 §3.1 的表格一致：schedule → name → prompt → cwd → 本会话上限 → 全局上限。
 * `STORE_UNREADABLE` 不在这里产生（读盘失败时调用方根本拿不到 `tasks`），但它在同一个闭集里，
 * 由扩展在调用本函数**之前**返回 —— 拒绝码只有一处定义。
 */
export function planCreateTask(
  request: CreateTaskRequest,
  deps: CreateTaskDeps,
): { ok: true; task: AutomationTask } | { ok: false; code: CreateTaskRejection } {
  const maxPerSession = deps.maxPerSession ?? MAX_TOOL_TASKS_PER_SESSION;
  const maxToolCreated = deps.maxToolCreated ?? MAX_TOOL_TASKS_GLOBAL;

  const schedule = request?.schedule;
  if (!isValidSchedule(schedule)) return { ok: false, code: "INVALID_SCHEDULE" };

  const name = trimmed(request?.name);
  if (name === "" || codePointLength(name) > MAX_CREATE_NAME_LENGTH) {
    return { ok: false, code: "INVALID_NAME" };
  }

  const prompt = trimmed(request?.prompt);
  if (prompt === "" || codePointLength(prompt) > MAX_CREATE_PROMPT_LENGTH) {
    return { ok: false, code: "INVALID_PROMPT" };
  }

  // `cwd` 缺省 = 会话 cwd，但**不是**免检：允许根判定对两者一视同仁。
  const cwd = trimmed(request?.cwd) === "" ? trimmed(deps.sessionCwd) : trimmed(request?.cwd);
  if (cwd === "" || !isAbsolute(cwd)) return { ok: false, code: "INVALID_CWD" };
  let cwdAllowed = false;
  try {
    cwdAllowed = deps.isCwdAllowed(cwd) === true;
  } catch {
    // 判定器自己炸了等于"我不确定"，而"不确定"在这里只能是拒绝（同 subagent 能力上限的口径）。
    cwdAllowed = false;
  }
  if (!cwdAllowed) return { ok: false, code: "INVALID_CWD" };

  const tasks = Array.isArray(deps.tasks) ? deps.tasks : [];
  if (countToolCreated(tasks, (task) => task.createdBySessionId === deps.sessionId) >= maxPerSession) {
    return { ok: false, code: "SESSION_LIMIT" };
  }
  if (countToolCreated(tasks) >= maxToolCreated) return { ok: false, code: "GLOBAL_LIMIT" };

  const nowIso = new Date(deps.nowMs).toISOString();
  const task: AutomationTask = {
    id: uniqueTaskId(deps.newTaskId, tasks),
    name,
    cwd,
    prompt,
    schedule,
    // 裁决 A / B：这两行就是"模型只能提案，人才能启用"的全部实现。
    tools: "read-only",
    state: "paused",
    // `sessionId` 是**运行**占用的会话，创建时必然没有；创建者记在 `createdBySessionId`。
    sessionId: null,
    nextRunAt: new Date(nextSlotAfter(schedule, deps.nowMs, deps.nowMs)).toISOString(),
    lastRunAt: null,
    lastStatus: null,
    lastErrorCode: null,
    consecutiveFailures: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    recentRuns: [],
    createdBy: "tool",
    createdBySessionId: deps.sessionId,
  };
  return { ok: true, task };
}

const UNKNOWN_SCHEDULE = "未知频率";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * 频率的中文短语：返回文案与（将来的）状态条共用，避免两处各写一套。
 *
 * 非法输入**不抛**：调用方可能是渲染一个从 JSON 里读回来的坏任务，那里不能因为一个
 * 数字缺失就把整行 UI 炸掉（`describeSchedule` 不是校验器，校验是 `isValidSchedule`）。
 */
export function describeSchedule(schedule: Schedule): string {
  const candidate = schedule as unknown as
    | { type?: unknown; minutes?: unknown; hour?: unknown; minute?: unknown }
    | null
    | undefined;
  if (!candidate || typeof candidate !== "object") return UNKNOWN_SCHEDULE;
  if (candidate.type === "interval") {
    const minutes = candidate.minutes;
    if (typeof minutes !== "number" || !Number.isFinite(minutes)) return UNKNOWN_SCHEDULE;
    return `每 ${minutes} 分钟`;
  }
  if (candidate.type === "daily") {
    const { hour, minute } = candidate;
    if (typeof hour !== "number" || typeof minute !== "number") return UNKNOWN_SCHEDULE;
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return UNKNOWN_SCHEDULE;
    return `每天 ${pad2(hour)}:${pad2(minute)}`;
  }
  return UNKNOWN_SCHEDULE;
}
