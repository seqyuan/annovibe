/**
 * 定时任务的**路由层纯逻辑** —— 入参校验、patch 落地、响应投影、错误码 → HTTP 状态。
 *
 * 契约来源：`docs/plans/2026-11-10-automation-design-v2.md` §8（路由契约）、§10（安全），
 * 以及 `docs/plans/2026-11-10-workbench-automation-plan-v2.md` §1-F12（首期**没有**创建路由）
 * 与 §1-F17（`/api/automations` **要**回 prompt，`/api/workbench/status` 不回 —— 两个端点口径不同）。
 *
 * 为什么单独一层：三个路由（GET 列表 / PATCH+DELETE 单个 / POST run）要做的事加起来只有
 * "校验一个 body / 改一条任务 / 投影一份摘要"，而这三件事全都可以用纯函数表达。放进路由文件
 * 里就只能靠起一个服务器来断言，而它们恰恰是最容易写错的部分（`minutes: 1` 该不该拦、
 * `active` 该不该清零连续失败、`recentRuns` 截断在哪一层）。所以这里是零 IO、零 `Date.now()`
 * （时间由调用方注入），`lib/automation-routes.test.mjs` 直接断言。
 *
 * 两条不许破的边界：
 *
 * 1. **错误码是封闭集**（`AutomationRequestErrorCode`），且**文案固定**——同
 *    `lib/model-selection-error.ts` 的口径：只回封闭码 + 固定文案，`String(error)` 永远不出门
 *    （它会带绝对路径与 fs 错误码）。`TASK_NOT_ACTIVE` 比 §8 的四个码多一个：`paused` /
 *    `disabled` 的任务确实存在，而 §2.1 说"`paused` 永不 claim"，所以人工"立即运行"必须
 *    拒绝它；用 `ALREADY_RUNNING` 描述一个**没有在跑**的任务是让状态词自说自话。
 * 2. **投影是白名单**。`AutomationTask` 允许未知字段（store 的保留规则，前向兼容必须如此），
 *    所以 GET/PATCH 的响应逐字段投影，绝不 `{ ...task }` —— 否则手写进 `automations.json`
 *    的任何字段都会原样上屏（`recentRuns` 的每条记录也一样）。`prompt` 与 `cwd` **在**白名单里
 *    （F17：`/api/automations` 就是它的编辑器），会话文件路径**不在**（store 里根本没有这个字段，
 *    而且 `scripts/api-smoke.mjs` 的 15x 断言响应体不含 `sessions/`）。
 */

import { isValidSchedule, nextSlotAfter, type Schedule } from "./automation-schedule.ts";
import {
  MAX_NAME_LENGTH,
  MAX_RECENT_RUNS,
  type AutomationRunRecord,
  type AutomationTask,
  type AutomationTools,
} from "./automation-store.ts";

// ============================================================================
// 错误码 → HTTP 状态 / 固定文案
// ============================================================================

/**
 * 路由层可能回的**全部**错误码。
 *
 * `INVALID_*` 是 400（`parsePatchBody()` 的四个），`TASK_NOT_FOUND` 是 404，
 * `ALREADY_RUNNING` / `AUTOMATION_LOCKED` / `TASK_NOT_ACTIVE` 是 409（"当前状态下不能启动"），
 * `CWD_MISSING` 是 400（任务的 cwd 已经不在了 —— 请求本身没问题，是它指向的环境没了；
 * 与 runner 的 `cwd_missing` 失败码同名同义，那条走的是 run 结算，这条走的是准入）。
 */
export type AutomationRequestErrorCode =
  | "INVALID_SCHEDULE"
  | "INVALID_STATE"
  | "INVALID_NAME"
  | "INVALID_TOOLS"
  | "TASK_NOT_FOUND"
  | "ALREADY_RUNNING"
  | "AUTOMATION_LOCKED"
  | "TASK_NOT_ACTIVE"
  | "CWD_MISSING";

const ERROR_STATUS: Readonly<Record<AutomationRequestErrorCode, number>> = {
  INVALID_SCHEDULE: 400,
  INVALID_STATE: 400,
  INVALID_NAME: 400,
  INVALID_TOOLS: 400,
  CWD_MISSING: 400,
  TASK_NOT_FOUND: 404,
  ALREADY_RUNNING: 409,
  AUTOMATION_LOCKED: 409,
  TASK_NOT_ACTIVE: 409,
};

/**
 * 固定文案（不拼任何来自请求或磁盘的值：任务名、cwd、会话 id 都不许出现在这里）。
 * 中文是给人看的，`code` 是给 C5 的 UI 分支的，两者各归各位。
 */
const ERROR_TEXT: Readonly<Record<AutomationRequestErrorCode, string>> = {
  INVALID_SCHEDULE: "定时规则不合法（interval 最快 5 分钟，daily 需要合法的小时与分钟）",
  INVALID_STATE: "任务状态只能是 active 或 paused",
  INVALID_NAME: `任务名必须是 1 到 ${MAX_NAME_LENGTH} 个字`,
  INVALID_TOOLS: "工具集只能是 read-only 或 full",
  TASK_NOT_FOUND: "任务不存在",
  ALREADY_RUNNING: "任务正在运行",
  AUTOMATION_LOCKED: "另一个实例正在运行定时任务",
  TASK_NOT_ACTIVE: "任务已暂停或已禁用：先恢复为 active 再运行",
  CWD_MISSING: "任务的项目目录不可用",
};

/** 路由拿到它就能构造 `apiErrorResponse(new Error(error), { status, code, expose: true })`。 */
export function automationRouteErrorDescriptor(
  code: AutomationRequestErrorCode,
): { status: number; code: AutomationRequestErrorCode; error: string } {
  return { status: ERROR_STATUS[code], code, error: ERROR_TEXT[code] };
}

// ============================================================================
// PATCH body → patch（封闭校验，未知字段忽略）
// ============================================================================

export interface AutomationPatch {
  /** 只有两个值：`disabled` 是**自动**进入的，人只能恢复成 `active`（§2.1）。 */
  state?: "active" | "paused";
  name?: string;
  schedule?: Schedule;
  tools?: AutomationTools;
}

export type AutomationPatchErrorCode = "INVALID_SCHEDULE" | "INVALID_STATE" | "INVALID_NAME" | "INVALID_TOOLS";

export type ParsePatchBodyResult =
  | { ok: true; patch: AutomationPatch }
  | { ok: false; code: AutomationPatchErrorCode };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return [...value].length;
}

/**
 * 校验 PATCH 的 body。
 *
 * 三条刻意的选择：
 * - **未知字段一律忽略，绝不 400**（§8）。PATCH 的 body 可能来自滚动升级中的旧客户端，
 *   一个多出来的字段不该让整次编辑失败。非对象 body 同理：它不携带任何已知字段。
 * - **不归一化**：`minutes: 1` 是 `INVALID_SCHEDULE`，不是"顺手改成 5"。同
 *   `isValidSchedule()` 的口径 —— 一个写错的节奏要显示成"不跑"并让人看见。
 * - `name` 先 trim 再判长度：全空白等于没名字（store 只校验长度，空白名会静默通过）。
 */
export function parsePatchBody(body: unknown): ParsePatchBodyResult {
  const record: Record<string, unknown> = isRecord(body) ? body : {};
  const patch: AutomationPatch = {};

  if ("state" in record) {
    if (record.state !== "active" && record.state !== "paused") {
      return { ok: false, code: "INVALID_STATE" };
    }
    patch.state = record.state;
  }

  if ("name" in record) {
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (name === "" || codePointLength(name) > MAX_NAME_LENGTH) {
      return { ok: false, code: "INVALID_NAME" };
    }
    patch.name = name;
  }

  if ("schedule" in record) {
    if (!isValidSchedule(record.schedule)) return { ok: false, code: "INVALID_SCHEDULE" };
    patch.schedule = record.schedule;
  }

  if ("tools" in record) {
    if (record.tools !== "read-only" && record.tools !== "full") {
      return { ok: false, code: "INVALID_TOOLS" };
    }
    patch.tools = record.tools;
  }

  return { ok: true, patch };
}

// ============================================================================
// patch 落地（纯函数）
// ============================================================================

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function sameSchedule(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!isValidSchedule(left) || !isValidSchedule(right)) return false;
  // 逐字段比，不用 JSON.stringify：PATCH 的 body 是客户端写的，键序不可控，
  // 一次“没改”的 schedule 不该因此被当成改了而重算 `nextRunAt`。
  if (left.type === "interval" && right.type === "interval") return left.minutes === right.minutes;
  if (left.type === "daily" && right.type === "daily") {
    return left.hour === right.hour && left.minute === right.minute;
  }
  return false;
}

/**
 * 网格锚点：`createdAt`（§4）。**必须和 `reconcileTask()` 的 `anchorMsFor()` 同一个口径** ——
 * 用"改 schedule 的那一刻"当锚点算出的槽不在 `createdAt` 网格上，而进程重启时
 * `reconcileSchedules()` 会按 `createdAt` 重算（窗口外的未来值一律重排），于是同一个任务
 * 在重启前后会跑在不同的相位上。`updatedAt` 更不能当锚点：每次结算都会动它。
 */
function anchorMsFor(task: AutomationTask, nowMs: number): number {
  return parseIsoMs(task.createdAt) ?? parseIsoMs(task.nextRunAt) ?? nowMs;
}

/**
 * 把 patch 应用到一条任务上。返回 `null` 表示**没有任何变化**（调用方因此不写盘 ——
 * 一次空 PATCH 不该刷新 `updatedAt`，否则状态条会把"人按了保存"和"任务真的变了"混在一起）。
 *
 * 三条语义：
 * - **改 `schedule` ⇒ 用 `nextSlotAfter()` 重算 `nextRunAt`**（§8）。不重算的话，一个从
 *   "每 60 分钟"改成"每 5 分钟"的任务会继续等旧的 60 分钟槽。
 * - **`state: "active"` ⇒ 清零 `consecutiveFailures`**（§2.1：只有人能把 `disabled` 改回来）。
 * - **恢复不补跑**：`nextRunAt` 已经过去（或没有）时重排到下一个**未来**槽，而不是让它
 *   立刻被 tick 当成"漏槽"补一次 —— §2.1 的"恢复时重算，不补跑"。
 */
export function applyTaskPatch(
  task: AutomationTask,
  patch: AutomationPatch,
  nowMs: number,
): AutomationTask | null {
  const now = new Date(nowMs).toISOString();
  const next: AutomationTask = { ...task };
  let changed = false;

  if (patch.name !== undefined && patch.name !== next.name) {
    next.name = patch.name;
    changed = true;
  }

  if (patch.tools !== undefined && patch.tools !== next.tools) {
    next.tools = patch.tools;
    changed = true;
  }

  const scheduleChanged = patch.schedule !== undefined && !sameSchedule(patch.schedule, next.schedule);
  if (scheduleChanged && patch.schedule !== undefined) {
    next.schedule = patch.schedule;
    if (isValidSchedule(patch.schedule)) {
      next.nextRunAt = new Date(nextSlotAfter(patch.schedule, anchorMsFor(task, nowMs), nowMs)).toISOString();
    }
    changed = true;
  }

  if (patch.state !== undefined && patch.state !== next.state) {
    next.state = patch.state;
    changed = true;
  }

  if (patch.state === "active") {
    const previous = typeof next.consecutiveFailures === "number" && Number.isFinite(next.consecutiveFailures)
      ? Math.max(0, Math.floor(next.consecutiveFailures))
      : 0;
    if (previous !== 0) {
      next.consecutiveFailures = 0;
      changed = true;
    }
    if (!scheduleChanged && isValidSchedule(next.schedule)) {
      const due = parseIsoMs(next.nextRunAt);
      if (due === null || due <= nowMs) {
        next.nextRunAt = new Date(nextSlotAfter(next.schedule, anchorMsFor(task, nowMs), nowMs)).toISOString();
        changed = true;
      }
    }
  }

  if (!changed) return null;
  next.updatedAt = now;
  return next;
}

// ============================================================================
// 响应投影（白名单）
// ============================================================================

export interface AutomationTaskSummary {
  id: string;
  name: string;
  /** 任务的 cwd：**在**白名单里（UI 要显示它属于哪个项目），会话文件路径不在。 */
  cwd: string;
  prompt: string;
  schedule: Schedule | null;
  tools: AutomationTools;
  state: AutomationTask["state"];
  sessionId: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: AutomationTask["lastStatus"];
  lastErrorCode: string | null;
  consecutiveFailures: number;
  recentRuns: AutomationRunRecord[];
}

const RUN_STATUS_SET: ReadonlySet<string> = new Set([
  "ok",
  "failed",
  "timeout",
  "interrupted",
  "skipped",
]);

/** `recentRuns` 的每条记录也逐字段投影：store 的 `normalizeRun()` 会保留未知字段。 */
function projectRunRecord(raw: unknown): AutomationRunRecord {
  const record = isRecord(raw) ? raw : {};
  const sessionId = typeof record.sessionId === "string" && record.sessionId !== "" ? record.sessionId : null;
  return {
    at: typeof record.at === "string" ? record.at : "",
    status: typeof record.status === "string" && RUN_STATUS_SET.has(record.status)
      ? (record.status as AutomationRunRecord["status"])
      : "failed",
    durationMs: typeof record.durationMs === "number" && Number.isFinite(record.durationMs)
      ? Math.max(0, Math.round(record.durationMs))
      : 0,
    ...(sessionId ? { sessionId } : {}),
    catchUp: record.catchUp === true,
  };
}

/** 一条任务的对外形状。`runId` / 未知字段一律不带出去（只留 §8 列的字段）。 */
export function projectTaskSummary(task: AutomationTask): AutomationTaskSummary {
  const recentRuns = Array.isArray(task.recentRuns) ? task.recentRuns : [];
  return {
    id: typeof task.id === "string" ? task.id : "",
    name: typeof task.name === "string" ? task.name : "",
    cwd: typeof task.cwd === "string" ? task.cwd : "",
    prompt: typeof task.prompt === "string" ? task.prompt : "",
    schedule: (task.schedule ?? null) as Schedule | null,
    tools: task.tools === "full" ? "full" : "read-only",
    state: task.state,
    sessionId: typeof task.sessionId === "string" ? task.sessionId : null,
    nextRunAt: typeof task.nextRunAt === "string" ? task.nextRunAt : null,
    lastRunAt: typeof task.lastRunAt === "string" ? task.lastRunAt : null,
    lastStatus: task.lastStatus ?? null,
    lastErrorCode: typeof task.lastErrorCode === "string" ? task.lastErrorCode : null,
    consecutiveFailures: typeof task.consecutiveFailures === "number" && Number.isFinite(task.consecutiveFailures)
      ? Math.max(0, Math.floor(task.consecutiveFailures))
      : 0,
    recentRuns: recentRuns.slice(-MAX_RECENT_RUNS).map(projectRunRecord),
  };
}

export function projectTaskSummaries(tasks: readonly AutomationTask[]): AutomationTaskSummary[] {
  return tasks.filter((task) => task && typeof task === "object").map(projectTaskSummary);
}
