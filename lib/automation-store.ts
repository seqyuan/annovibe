/**
 * 定时任务的存储层：`<agentDir>/automations.json`，`0600`，原子写。
 *
 * 契约来源：`docs/plans/2026-11-10-automation-design-v2.md` §3（存储）。
 *
 * **与 `annovibe-settings.json` 无关，故意分开存。** `writeAnnoVibeSettings()` 是全量
 * read-modify-write：任务表要是躲进设置文件，任何一次设置保存（改了个 fork 阈值、切了下
 * subagentCeiling）都会把任务表牵连进去 —— 读到旧副本就整表回滚，读不到就整表消失。
 * 所以这里是独立文件 + 独立读写函数，`next build`、`saveSettings` 都不碰它（实测见 §12.0 #4）。
 *
 * 这一层只做存取（两个例外：空文件读成空表；`state` 的兜底是 **fail-closed** 的 `paused`，
 * 见下面的 `normalizeTask()` 与 `docs/tech-debt.md` §30），**不做判断**：
 * - 非法 `schedule`（未知 type、越界、太快）**原样读回**，跑不跑由 runner 用
 *   `isValidSchedule()` 决定（§3 规则 3：静默失败比不跑更糟）。
 * - 未知字段**原样保留**（前向兼容：一个新版本写的字段不能被旧版本的一次保存抹掉）。
 * - 解析失败**抛错且绝不写回**：半损坏的文件还能手工救，被空表覆盖就没了
 *   （`models-config` 的既有口径）。唯一例外是**空文件**：空字节里没有任何可恢复内容，
 *   而且拒绝写会让面板彻底锁死，所以按空表读。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import type { Schedule } from "./automation-schedule.ts";

export type AutomationTools = "read-only" | "full";
export type AutomationState = "active" | "paused" | "disabled";
export type AutomationLastStatus = "ok" | "failed" | "timeout" | "interrupted" | "running";
/** `recentRuns` 比 `lastStatus` 多一个 `skipped`：停机超过补跑窗口的槽没有跑过。 */
export type AutomationRunStatus = "ok" | "failed" | "timeout" | "interrupted" | "skipped";
/**
 * 任务是谁建的（闭集）：`tool` = 模型通过 `automation_create` 提案，`cli` = 命令行，
 * `hand` = 人手写 JSON。老文件 / 手写 JSON **没有**这个字段，读时兜底成 `hand`。
 *
 * 它只用于两条工具创建上限的计数（每会话 ≤ 3、全局 ≤ 20），不参与调度。
 */
export type AutomationCreatedBy = "tool" | "cli" | "hand";

export interface AutomationRunRecord {
  at: string;
  status: AutomationRunStatus;
  durationMs: number;
  sessionId?: string;
  catchUp?: boolean;
}

export interface AutomationTask {
  id: string;
  name: string;
  cwd: string;
  prompt: string;
  schedule: Schedule;
  tools: AutomationTools;
  state: AutomationState;
  sessionId: string | null;
  /** ISO；`null` = 还没排期（首次创建时由 runner 用 `nextSlotAfter()` 补上）。 */
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: AutomationLastStatus | null;
  lastErrorCode: string | null;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
  recentRuns: AutomationRunRecord[];
  /** 可选：老文件没有这个键（读时兜底成 `"hand"`，见 `normalizeTask()`）。 */
  createdBy?: AutomationCreatedBy;
  /** 只对 `createdBy: "tool"` 有意义：提出创建的那个会话（不是运行占用会话）。 */
  createdBySessionId?: string | null;
  /** 未知字段必须保留：进程滚动升级时，新旧版本会交替读写同一个文件。 */
  [key: string]: unknown;
}

export interface AutomationStore {
  version: 1;
  tasks: AutomationTask[];
  [key: string]: unknown;
}

/** 读盘失败的唯一错误类型：调用方据此区分「文件坏了」和「读的时候出了别的事」。 */
export class AutomationStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AutomationStoreError";
  }
}

export const MAX_TASKS = 100;
export const MAX_RECENT_RUNS = 20;
export const MAX_NAME_LENGTH = 80;
export const MAX_PROMPT_LENGTH = 8000;

const STORE_VERSION = 1;
const STATE_SET: ReadonlySet<string> = new Set<AutomationState>(["active", "paused", "disabled"]);
const CREATED_BY_SET: ReadonlySet<string> = new Set<AutomationCreatedBy>(["tool", "cli", "hand"]);
const LAST_STATUS_SET: ReadonlySet<string> = new Set<AutomationLastStatus>([
  "ok",
  "failed",
  "timeout",
  "interrupted",
  "running",
]);
const RUN_STATUS_SET: ReadonlySet<string> = new Set<AutomationRunStatus>([
  "ok",
  "failed",
  "timeout",
  "interrupted",
  "skipped",
]);

export function automationStorePath(): string {
  return join(getAgentDir(), "automations.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 按码点计数（`"字".length` 与 `[...名].length` 一致，emoji 算 1 个）。 */
function codePointLength(value: string): number {
  return [...value].length;
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function normalizeRun(raw: unknown): AutomationRunRecord {
  const record = isRecord(raw) ? raw : {};
  return {
    ...record,
    at: stringOr(record.at, ""),
    status: typeof record.status === "string" && RUN_STATUS_SET.has(record.status)
      ? (record.status as AutomationRunStatus)
      : "failed",
    durationMs: typeof record.durationMs === "number" && Number.isFinite(record.durationMs)
      ? Math.max(0, Math.round(record.durationMs))
      : 0,
  };
}

/**
 * 只补**缺失**的已知字段，`schedule` 与一切未知字段原样带回。
 *
 * `schedule` 的类型是给调用方的承诺，不是读盘的假设：`isValidSchedule()` 之前它可能是任何
 * 东西（§3 规则 5），写回时按原值写回，绝不「顺手修好」。
 */
/** 每个任务只警告一次：`readAutomationStore()` 每 15 秒跑一次，刷屏等于没警告。 */
const warnedUnknownState = new Set<string>();
const MAX_STATE_WARNINGS = 50;

function warnUnknownStateOnce(id: string, rawState: unknown): void {
  if (warnedUnknownState.has(id) || warnedUnknownState.size >= MAX_STATE_WARNINGS) return;
  warnedUnknownState.add(id);
  const shown = typeof rawState === "string" ? rawState.slice(0, 20) : typeof rawState;
  console.warn(
    `[annovibe] automation task ${id || "(no id)"}: unrecognized state ${JSON.stringify(shown)} → treated as "paused"`,
  );
}

function normalizeTask(raw: unknown, index: number): AutomationTask {
  if (!isRecord(raw)) {
    throw new AutomationStoreError(`automations.json 的第 ${index + 1} 个任务不是对象`);
  }
  return {
    ...raw,
    id: stringOr(raw.id, ""),
    name: stringOr(raw.name, ""),
    cwd: stringOr(raw.cwd, ""),
    prompt: stringOr(raw.prompt, ""),
    schedule: (raw.schedule ?? undefined) as Schedule,
    tools: raw.tools === "full" ? "full" : "read-only",
    // **fail-closed**：认不得的 `state` 一律当 `paused`，不是 `active`。
    // 无人值守的执行是唯一不可逆的面 —— 一个拼错的字段（或将来被改名）不该让任务继续跑，
    // 而应该让它停下来等人看（`paused` 在状态条上显示为"0 个启用"）。
    // 曾经的兜底是 `active`：在临时 agent dir 里种一条漏了 `state` 的任务，`selectDueTasks()`
    // 会立刻把它选中，与显式 `active` 的那条无从区分（实测）。
    state: (() => {
      const fallback = typeof raw.state === "string" && STATE_SET.has(raw.state)
        ? (raw.state as AutomationState)
        : ("paused" as const);
      // 只在**真的改写**时警告：`paused` 是合法值，不该被当成坏数据。
      if (fallback !== raw.state) warnUnknownStateOnce(stringOr(raw.id, ""), raw.state);
      return fallback;
    })(),
    sessionId: stringOrNull(raw.sessionId),
    nextRunAt: stringOrNull(raw.nextRunAt),
    lastRunAt: stringOrNull(raw.lastRunAt),
    lastStatus: typeof raw.lastStatus === "string" && LAST_STATUS_SET.has(raw.lastStatus)
      ? (raw.lastStatus as AutomationLastStatus)
      : null,
    lastErrorCode: stringOrNull(raw.lastErrorCode),
    consecutiveFailures: typeof raw.consecutiveFailures === "number" && Number.isFinite(raw.consecutiveFailures)
      ? Math.max(0, Math.floor(raw.consecutiveFailures))
      : 0,
    createdAt: stringOr(raw.createdAt, ""),
    updatedAt: stringOr(raw.updatedAt, ""),
    recentRuns: Array.isArray(raw.recentRuns) ? raw.recentRuns.map(normalizeRun) : [],
    // 闭集外的值不当它是证据，也不“顺手修好”（同 `schedule` 的口径）：兜底成 `hand` 只影响
    // 计数（它不占“工具创建”的配额），不会把任务变成别的状态。
    createdBy: typeof raw.createdBy === "string" && CREATED_BY_SET.has(raw.createdBy)
      ? (raw.createdBy as AutomationCreatedBy)
      : "hand",
    createdBySessionId: stringOrNull(raw.createdBySessionId),
  };
}

function normalizeStore(raw: unknown): AutomationStore {
  if (!isRecord(raw)) {
    throw new AutomationStoreError("automations.json 顶层必须是对象");
  }
  // 未来格式不认：读进来再按 v1 写回等于把新版本的数据抹成旧形状。
  if (raw.version !== undefined && raw.version !== STORE_VERSION) {
    throw new AutomationStoreError(
      `automations.json 的 version 是 ${JSON.stringify(raw.version)}，本版本只认 ${STORE_VERSION}：拒绝读写`,
    );
  }
  if (!Array.isArray(raw.tasks)) {
    throw new AutomationStoreError("automations.json 缺少 tasks 数组");
  }
  return {
    ...raw,
    version: STORE_VERSION,
    tasks: raw.tasks.map(normalizeTask),
  };
}

export function readAutomationStore(): AutomationStore {
  const path = automationStorePath();
  if (!existsSync(path)) return { version: STORE_VERSION, tasks: [] };

  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new AutomationStoreError(
      `automations.json 读不出来（权限不足或不是普通文件）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  // 空字节里没有可恢复的内容；拒绝写会把整个功能锁死（同 models.json 的口径）。
  if (text.trim() === "") return { version: STORE_VERSION, tasks: [] };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AutomationStoreError("automations.json 解析失败：拒绝写回，请先修复文件语法");
  }
  return normalizeStore(parsed);
}

/** 单任务的写入上限。`recentRuns` 不抛错而是**保留最新的 20 条**（只 append + 截断最旧）。 */
function assertTaskLimits(task: AutomationTask, index: number): AutomationTask {
  const label = typeof task.id === "string" && task.id !== "" ? `任务 ${task.id}` : `第 ${index + 1} 个任务`;
  const nameLength = codePointLength(typeof task.name === "string" ? task.name : "");
  if (nameLength > MAX_NAME_LENGTH) {
    throw new AutomationStoreError(`${label} 的名字 ${nameLength} 字，超过上限 ${MAX_NAME_LENGTH}`);
  }
  const promptLength = codePointLength(typeof task.prompt === "string" ? task.prompt : "");
  if (promptLength > MAX_PROMPT_LENGTH) {
    throw new AutomationStoreError(`${label} 的 prompt ${promptLength} 字，超过上限 ${MAX_PROMPT_LENGTH}`);
  }
  const recentRuns = Array.isArray(task.recentRuns) ? task.recentRuns : [];
  return recentRuns.length > MAX_RECENT_RUNS
    ? { ...task, recentRuns: recentRuns.slice(-MAX_RECENT_RUNS) }
    : { ...task, recentRuns };
}

/**
 * 全量写。`0600` + 原子替换由 `writePrivateFileAtomicSync()` 保证（它先 `chmod` 再
 * `rename`）—— 不要改成 `writeFileSync({ mode })`：那个 `mode` 会被进程 umask 吃掉，
 * `022` 的机器上 `0600` 会变成 `0600 & ~022 = 0600`（偶合）但 `0664` 会变 `0644`
 * （`lib/session-reparent.test.mjs` 有实测记录）。
 *
 * 这里**不校验 `schedule`**：非法 schedule 允许落盘（人能改，runner 不跑）。
 */
export function writeAutomationStore(store: AutomationStore): void {
  const tasks = Array.isArray(store?.tasks) ? store.tasks : [];
  if (tasks.length > MAX_TASKS) {
    throw new AutomationStoreError(`任务数量 ${tasks.length} 超过上限 ${MAX_TASKS}：请先删除旧任务`);
  }
  const normalized = tasks.map(assertTaskLimits);
  const path = automationStorePath();
  mkdirSync(dirname(path), { recursive: true });
  writePrivateFileAtomicSync(
    path,
    `${JSON.stringify({ ...store, version: STORE_VERSION, tasks: normalized }, null, 2)}\n`,
  );
}

/**
 * 追加一条 run（纯函数，不改入参）：顺序是**最旧在前**，超过 `MAX_RECENT_RUNS` 时丢掉最旧的。
 * 时间戳 / `status` / `consecutiveFailures` 由 runner 在结算时一起写，这里只动 `recentRuns`。
 */
export function appendRecentRun(task: AutomationTask, run: AutomationRunRecord): AutomationTask {
  const existing = Array.isArray(task.recentRuns) ? task.recentRuns : [];
  return { ...task, recentRuns: [...existing, run].slice(-MAX_RECENT_RUNS) };
}
