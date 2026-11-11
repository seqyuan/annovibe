/**
 * 定时任务的执行壳（IO 层）：锁、tick、自愈三步、一次运行的开始与结算。
 *
 * 契约来源：`docs/plans/2026-11-10-automation-design-v2.md` §5（执行）、§6（幂等与自愈）、
 * §9（可观测性）。所有判断都在 `lib/automation-decisions.ts`（纯函数，`npm test` 覆盖）；
 * 这个文件只做四件事：读写盘、开会话、等结算、删锁。
 *
 * ## 六条不许改的性质
 *
 * 1. **单例**：`globalThis.__piAutomationRunner`（与 `__piSessions` 同款）。模块级变量撑不过
 *    Next 的 HMR，而一个进程里跑两份 tick 就是两份 claim 竞态。
 * 2. **单实例**：`~/.pi/agent/automations.lock` + pid 探测（§6.2）。另一个活进程持锁时本进程
 *    **不起 tick**，但把 holder 记在内存里给端点读 —— "另一实例在跑任务"必须能被显示出来。
 * 3. **首次 tick 前先自愈**：`recoverInterrupted()` → `catchUpOnce()` → `reconcileSchedules()`
 *    （§6.1）。顺序固定：先收尸，再补漏，最后重算时间。
 * 4. **tick 里任何错误都不能冒泡**（P0 红线）：`setInterval` 的回调抛错会变成
 *    `uncaughtException`，一个坏任务就能带走整个服务器进程。
 * 5. **结算后不 `destroy()`**（§5.6）：`destroy()` 会向 SSE 监听者直发 `session_detached`，
 *    把正在看这个会话的标签页踢掉；idle timer 在 busy 期间自我重排，10 分钟自然收尾。
 * 6. **顶层零副作用**：定时器与写盘只出现在被 `startAutomationRunner()` 触发之后调用的函数里
 *    （`lib/automation-boot.test.mjs` 静态断言这一条）。这个模块会被 `instrumentation.ts`
 *    在 build / edge 期"求值路径"上 import 到，一被 import 就起定时器的写法等于白测。
 *
 * ## 关于 store 的读缓存
 *
 * §5.2 第 1 步提到「读 store（1s 内缓存）」，这里**故意没做**：一次 tick 只有 15 s 一轮，
 * 一个任务的 claim / 写回 sessionId / 结算共 3 次读，都是几百 KB 以内的 JSON；而缓存会让
 * `claimTask()` 读到过期的 `lastStatus` —— 那一刻的代价是**双跑**，比几次 `readFileSync` 贵得多。
 * 该省的地方是"每 15 s 扫一遍所有会话文件"那种量级，不是这个文件。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import {
  backoffFor,
  isValidSchedule,
  nextSlotAfter,
  planCatchUp,
  MAX_CONSECUTIVE_FAILURES,
} from "./automation-schedule.ts";
import {
  appendRecentRun,
  readAutomationStore,
  writeAutomationStore,
  type AutomationTask,
  type AutomationStore,
} from "./automation-store.ts";
import {
  MAX_CONCURRENT_AUTOMATION_RUNS,
  claimTask,
  failureCountAfter,
  lockHolder,
  planStart,
  reconcileTask,
  recoverInterrupted,
  resolveTaskToolNames,
  selectDueTasks,
  settleTask,
  type AutomationLimits,
  type AutomationLockHolder,
  type AutomationRunOutcome,
} from "./automation-decisions.ts";
import type { AutomationErrorCode } from "./automation-error.ts";
// 只借类型：`requestAutomationRun()` 的返回值就是路由层的那个封闭集。
import type { AutomationRequestErrorCode } from "./automation-routes.ts";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import { createSession } from "./session-create.ts";
import { getProjectTrustStatus } from "./project-trust.ts";
import { isProjectCwdAllowed } from "./file-access.ts";
import { resolveSessionPath } from "./session-reader.ts";
import {
  getRunningRpcSessionIds,
  isSessionBusyError,
  startRpcSession,
  type AgentSessionWrapper,
} from "./rpc-manager.ts";

/** 巡检节奏：15 s（§5.2）。`unref()` 过，所以它不会一个人吊住进程。 */
const TICK_INTERVAL_MS = 15_000;

/**
 * 一次运行的超时：**8 分钟**。理由不是"比 idle timer 略小"（idle timer 在 busy 期间自我
 * 重排，`:559-568`，不会与 runner 争），而是"人愿意为一次无人值守的活等多久"（E4）。
 */
const RUN_TIMEOUT_MS = 8 * 60 * 1000;

/**
 * 启动自愈的判定线：**0** —— 任何 `running` 都是尸体。
 *
 * 为什么不是 "2 × 超时"（v2 §6.1 原来的写法，实测踩到）：`recoverInterrupted()` **只在
 * 进程启动时**跑一次。用 16 分钟的窗口意味着「崩溃 → 16 分钟内重启」的任务永远不会被收尸：
 * 启动那次看到它才跑了几十秒、判定"还没过期"，之后再没有任何一轮会再看它 —— 任务永久卡在
 * `running`、`selectDueTasks` 永远跳过它，而且没有任何错误码。实测：kill -9 后重启 40 秒，
 * 任务仍是 `running`、`consecutiveFailures` 还是 0。
 *
 * 0 是安全的，因为启动时我们**刚拿到单实例锁**（`automations.lock` 的 pid 探测）：另一个活
 * 进程持锁时本进程根本不起 tick，所以此刻不可能有本应用发起的运行还在飞。
 * 年龄窗口只对"进程内巡检"有意义（见 `recoverInterrupted()` 的参数语义）。
 */
const STARTUP_STALE_RUN_MS = 0;

/** 审计文件的硬上限（§9）。超了写一条 `audit_disabled` 标记后本进程不再写。 */
const AUDIT_MAX_BYTES = 1024 * 1024;

const LOCK_VERSION = 1;
const STORE_VERSION = 1;

/** 会话名前缀（DECIDE-1：任务会话进侧栏，靠这个 emoji 一眼认出来）。 */
const SESSION_NAME_PREFIX = "⏱ ";

interface AutomationLockFile {
  pid: number;
  startedAt: string;
  version: number;
}

interface AutomationRunnerState {
  /** 本进程已经做过启动决策（不管结论是"起"还是"不起"）。 */
  started: boolean;
  lockHolder: AutomationLockHolder;
  /** 锁上记的 pid（`other` 时是别人的，供端点显示）。 */
  holderPid: number | null;
  timer: ReturnType<typeof setInterval> | null;
  /** 一轮 tick 还在跑：`tick` 直接返回，绝不叠轮。 */
  ticking: boolean;
  /** 正在跑的任务 id 与它们占用的会话 id（后者就是 `automationSessionIds()`）。 */
  runningTaskIds: Set<string>;
  runningSessionIds: Set<string>;
  hooksInstalled: boolean;
  auditDisabled: boolean;
  auditWarned: boolean;
  startedAt: number | null;
  lastTickAt: number | null;
  /** 最近一次 tick 的错误（同一个消息不重复打日志，避免 15 s 一条刷屏）。 */
  lastError: string | null;
}

declare global {
  var __piAutomationRunner: AutomationRunnerState | undefined;
}

function createState(): AutomationRunnerState {
  return {
    started: false,
    lockHolder: "none",
    holderPid: null,
    timer: null,
    ticking: false,
    runningTaskIds: new Set<string>(),
    runningSessionIds: new Set<string>(),
    hooksInstalled: false,
    auditDisabled: false,
    auditWarned: false,
    startedAt: null,
    lastTickAt: null,
    lastError: null,
  };
}

function getState(): AutomationRunnerState {
  if (!globalThis.__piAutomationRunner) globalThis.__piAutomationRunner = createState();
  return globalThis.__piAutomationRunner;
}

/** `<agentDir>/automations.lock`（§6.2）。不加进 `file-access` roots，也不经 `/api/files`。 */
export function automationLockPath(): string {
  return join(getAgentDir(), "automations.lock");
}

/** `<agentDir>/automation-audit.jsonl`（§9）：一次运行一行，从不写 prompt。 */
export function automationAuditPath(): string {
  return join(getAgentDir(), "automation-audit.jsonl");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function warnOnceForSameMessage(message: string): void {
  const state = getState();
  if (state.lastError !== message) console.warn(`[annovibe] automation: ${message}`);
  state.lastError = message;
}

// ============================================================================
// 锁（§6.2）
// ============================================================================

/**
 * 读锁。缺失 / 半截 / 形状不对一律 `null`。
 *
 * 「坏锁 = 没有锁」是刻意的：原子写只保证 rename 那一刻完整，`kill -9` 落在写之前的
 * 极端情况会留下空文件；把坏锁当成"别人在跑"会让定时任务**永久**停摆，而一个读不出来的
 * 锁本来就不携带任何"谁在跑"的证据。
 */
function readAutomationLock(): AutomationLockFile | null {
  const path = automationLockPath();
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> | null;
    const raw = parsed && typeof parsed === "object" ? parsed.pid : undefined;
    const pid = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : NaN;
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return {
      pid,
      startedAt: typeof parsed?.startedAt === "string" ? parsed.startedAt : "",
      version: typeof parsed?.version === "number" ? Math.floor(parsed.version) : 0,
    };
  } catch {
    return null;
  }
}

/**
 * `process.kill(pid, 0)`：只探测，不打扰。
 *
 * `EPERM` 也算活着 —— 那是"进程在，但不是我的"，正是绝对不能接管的情况。
 * 任何别的错误（`ESRCH`）都是"没有这个进程"。
 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function writeAutomationLock(): void {
  const path = automationLockPath();
  mkdirSync(dirname(path), { recursive: true });
  const lock: AutomationLockFile = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    version: LOCK_VERSION,
  };
  // `0600`：锁里没有秘密，但 agent dir 里不留可写的默认权限文件是这里的既有纪律。
  writePrivateFileAtomicSync(path, `${JSON.stringify(lock, null, 2)}\n`);
}

/**
 * 删锁。两条边界：
 * - **只删自己的**：另一端接管过（我们被 `kill -9`、锁已被回收）之后，删掉别人的锁会让
 *   两个 runner 同时跑 —— 这正是锁要防的事；
 * - 任何失败都吞掉（`SIGINT` 处理器里抛错会变成一次难看的进程退出），最多一行 warn。
 */
function releaseAutomationLock(): void {
  const current = readAutomationLock();
  if (current && current.pid !== process.pid) return;
  try {
    unlinkSync(automationLockPath());
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    console.warn("[annovibe] automation lock not removed:", errorText(error));
  }
}

// ============================================================================
// 审计（§9）
// ============================================================================

interface AutomationAuditEntry {
  at: string;
  taskId: string;
  status: AutomationRunOutcome | "skipped";
  errorCode: string | null;
  durationMs: number;
  sessionId: string | null;
  catchUp: boolean;
  tools: string;
}

/**
 * 一次运行一行。**绝不写 prompt**（§9）：`~/.pi/agent` 可被本应用读取且没有脱敏出口，
 * 权威副本在任务文件与会话 JSONL 里；这里只记"某任务在某时刻以什么结论结束"。
 *
 * best-effort：只读家目录 / 满了的磁盘只花一行 warn，绝不影响运行本身。
 */
function appendAutomationAudit(entry: AutomationAuditEntry): void {
  const state = getState();
  if (state.auditDisabled) return;
  const path = automationAuditPath();
  try {
    const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
    if (size > AUDIT_MAX_BYTES) {
      state.auditDisabled = true;
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify({ audit_disabled: true, at: new Date().toISOString() })}\n`);
      return;
    }
    // 字段顺序固定：`taskId` / `sessionId` 只留前 8 位（§9 的示例就是这么写的）。
    const line = JSON.stringify({
      at: entry.at,
      taskId: entry.taskId.slice(0, 8),
      status: entry.status,
      errorCode: entry.errorCode,
      durationMs: entry.durationMs,
      sessionId: entry.sessionId ? entry.sessionId.slice(0, 8) : null,
      catchUp: entry.catchUp,
      tools: entry.tools,
    });
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${line}\n`);
  } catch (error) {
    if (state.auditWarned) return;
    state.auditWarned = true;
    console.warn(
      "[annovibe] automation audit line not written (audit only — the run is unaffected):",
      error instanceof Error ? error.name : typeof error,
    );
  }
}

// ============================================================================
// store 的单任务读改写
// ============================================================================

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** 网格锚点：`createdAt`（§4）。`updatedAt` **不能**当锚点 —— 每次结算都会动它。 */
function anchorMsFor(task: AutomationTask, fallbackMs: number): number {
  return parseIsoMs(task.createdAt) ?? parseIsoMs(task.nextRunAt) ?? fallbackMs;
}

/**
 * 单任务的同步 read-modify-write。`project` 返回 `null` 表示"什么都不写"。
 *
 * 同步是刻意的（同 `lib/models-config-write.ts`）：`claimTask()` 的正确性来自
 * "读 → 判 → 写"之间没有 `await`，否则两个 tick（或路由的一次 run 请求）可以交错。
 * **写盘失败 = 操作没发生**：claim 抛错就不启动、结算抛错就交给启动自愈收成 `interrupted`。
 */
function updateStoreTask(
  taskId: string,
  project: (task: AutomationTask) => AutomationTask | null,
): AutomationTask | null {
  const store: AutomationStore = readAutomationStore();
  const index = store.tasks.findIndex((task) => task.id === taskId);
  if (index < 0) return null;
  const next = project(store.tasks[index]);
  if (!next) return null;
  const tasks = store.tasks.slice();
  tasks[index] = next;
  writeAutomationStore({ ...store, version: STORE_VERSION, tasks });
  return next;
}

// ============================================================================
// 启动自愈三步（§6.1）
// ============================================================================

async function recoverInterruptedOnDisk(): Promise<void> {
  const store = readAutomationStore();
  const now = Date.now();
  const { tasks, recovered } = recoverInterrupted(store.tasks, now, STARTUP_STALE_RUN_MS);
  if (recovered.length === 0) return;
  // 一次写全（纯函数已经算完）：不做逐任务 read-modify-write，避免半途失败留下半套状态。
  writeAutomationStore({ ...store, version: STORE_VERSION, tasks });
  console.warn(`[annovibe] automation recovered ${recovered.length} interrupted run(s): ${recovered.join(", ")}`);
  for (const id of recovered) {
    const task = tasks.find((candidate) => candidate.id === id);
    appendAutomationAudit({
      at: new Date(now).toISOString(),
      taskId: id,
      status: "interrupted",
      errorCode: "interrupted",
      durationMs: 0,
      sessionId: typeof task?.sessionId === "string" ? task.sessionId : null,
      catchUp: false,
      tools: typeof task?.tools === "string" ? task.tools : "read-only",
    });
  }
}

/**
 * 第 2 步：补跑（§4 / §6.1）。每个任务最多一次。
 *
 * 两种落点：
 * - **本槽还在补跑窗口内**（`planCatchUp().due`）：什么都不改 `nextRunAt`，只打上
 *   `catchUpPending`。因为 `nextRunAt` 已经 <= now，下一个 tick 的 `selectDueTasks()`
 *   自然会选中它 —— 漏掉的 N 个槽就这样折叠成一次，而不是补 N 次。
 * - **停机超过 24h**（`skipped`）：不补，写一条 `recentRuns: skipped` 并回到正常网格。
 *   补一次一天前的活比不补更危险。
 */
async function catchUpOnce(): Promise<void> {
  const store = readAutomationStore();
  const now = Date.now();
  let changed = false;
  const tasks = store.tasks.map((task) => {
    if (task.state !== "active") return task;
    if (!isValidSchedule(task.schedule)) return task;
    const nextRunAtMs = parseIsoMs(task.nextRunAt);
    if (nextRunAtMs === null) return task; // 还没排期 → 交给 reconcileSchedules

    const plan = planCatchUp(
      task.schedule,
      { anchorMs: anchorMsFor(task, nextRunAtMs), nextRunAtMs },
      now,
    );
    if (plan.skipped) {
      changed = true;
      return appendRecentRun(
        {
          ...task,
          nextRunAt: new Date(plan.nextRunAt).toISOString(),
          catchUpPending: false,
          updatedAt: new Date(now).toISOString(),
        },
        { at: new Date(now).toISOString(), status: "skipped", durationMs: 0 },
      );
    }
    if (plan.due && task.catchUpPending !== true) {
      changed = true;
      // 槽保持原值（它已经到点），只标"这一次是补跑"，让 recentRuns 上能看出来。
      return { ...task, catchUpPending: true };
    }
    return task;
  });
  if (changed) writeAutomationStore({ ...store, version: STORE_VERSION, tasks });
}

/**
 * `nextRunAt` 是不是落在 `schedule` 的网格上（interval 按 `anchor + k × interval`，
 * daily 按本地墙钟的 hour:minute）。
 */

/**
 * 第 3 步：把 `nextRunAt` 与 `schedule` 重算一遍（时区变了、手改过 JSON 都能自愈，§6.1）。
 *
 * 三条边界：
 * - 只动 `active`：`paused` 的 `nextRunAt` 是**冻结**的（§2.1），"恢复时重算"是 PATCH 的事；
 * - 已经到点的槽**不动**：它要么是补跑、要么是正常到点，推走就等于跳过一轮；
 * - 非法 `schedule` 不动也不报错（§3 规则 3：跑不跑由 `isValidSchedule` 决定）。
 *
 * 一个已知且接受的后果：失败退避是「网格槽 + backoff」，落在网格**之外**，所以每次进程重启
 * 都会把下一次尝试拉回网格槽（退避被抹掉一次）。这正是"自愈"的另一面 —— 重启意味着环境变了 ——
 * 而 `consecutiveFailures` 不会因为重启清零，连续失败 10 次的自动禁用照旧生效。
 */
async function reconcileSchedules(): Promise<void> {
  const store = readAutomationStore();
  const now = Date.now();
  let changed = false;
  // 判定在纯模块里（可单测）：任何"窗口内的未来值"都保留 —— 退避写下的时间不在网格上，
  // 用"必须在网格上"去校验会把恢复刚算出的退避覆盖掉（实测过一次）。
  const tasks = store.tasks.map((task) => {
    const repaired = reconcileTask(task, now);
    if (repaired) changed = true;
    return repaired ?? task;
  });
  if (changed) writeAutomationStore({ ...store, version: STORE_VERSION, tasks });
}

// ============================================================================
// 一次运行（§5.2 / §5.4 / §5.7 / §5.8）
// ============================================================================

interface RunOutcome {
  status: AutomationRunOutcome;
  errorCode: AutomationErrorCode | null;
  sessionId: string | null;
}

interface ToolPlan {
  /** 本轮**显式**设下去的工具集（`full` 也显式给出，不再用"不传"表达，§28）。 */
  toolNames: string[];
  downgraded: boolean;
}

/**
 * 工具集（§5.7，fail-closed）：判断在 `resolveTaskToolNames()`（纯函数，`npm test` 覆盖），
 * 这里只做两件 IO 事：读一次项目信任、把结果原样往回交。
 *
 * 信任读取失败按"未信任"处理：无人值守会执行模型给的任何工具调用，写盘是唯一不可逆的风险面，
 * 而"读不出信任状态"不是授权（同 `lib/subagent-ceiling-model.ts` 的口径）。
 */
function resolveToolPlan(task: AutomationTask): ToolPlan {
  let projectTrusted = false;
  try {
    projectTrusted = getProjectTrustStatus(task.cwd).trusted;
  } catch {
    projectTrusted = false;
  }
  return resolveTaskToolNames(task, { projectTrusted });
}

/**
 * prompt 的一层包装（§5.8）：`<automation task="名字">` 只为在会话里能一眼认出这一段
 * 是定时任务写的。**不注入人设**、不加"你是一个定时任务"之类的提示词 —— 任务正文就是全部指令。
 */
function buildAutomationPrompt(task: AutomationTask): string {
  const name = String(task.name ?? "").replace(/[\r\n"]+/g, " ").trim() || String(task.id ?? "").trim() || "task";
  return `<automation task="${name}">\n${String(task.prompt ?? "")}\n</automation>`;
}

async function executeRun(
  task: AutomationTask,
  onSession: (sessionId: string) => void,
): Promise<RunOutcome> {
  const fail = (errorCode: AutomationErrorCode, sessionId: string | null): RunOutcome => ({
    status: "failed",
    errorCode,
    sessionId,
  });

  // ── 1. cwd（§10）：目录不存在，或者不在允许根内，都不该被无人值守地读。
  if (!task.cwd || !existsSync(task.cwd)) return fail("cwd_missing", task.sessionId);
  let cwdAllowed = false;
  try {
    cwdAllowed = await isProjectCwdAllowed(task.cwd);
  } catch {
    cwdAllowed = false;
  }
  if (!cwdAllowed) return fail("cwd_missing", task.sessionId);

  // ── 2. 工具集
  const toolPlan = resolveToolPlan(task);
  const downgraded = toolPlan.downgraded;
  const toolNames = [...toolPlan.toolNames];

  // ── 3. 会话（§5.4）：没有就建，有就复用；文件没了绝不重建（会静默丢历史）。
  let session: AgentSessionWrapper;
  let sessionId: string | null = task.sessionId;
  if (!sessionId) {
    const created = await createSession({
      cwd: task.cwd,
      sessionName: `${SESSION_NAME_PREFIX}${String(task.name ?? "").trim() || task.id}`,
      toolNames: [...toolNames],
      // The durable marker: `⏱` lives in the name (renameable, and the only cue the
      // CLI's `pi --resume` list has), this lives in the session meta.
      createdBy: "automation",
    });
    session = created.session;
    sessionId = created.sessionId;
  } else {
    const sessionFile = await resolveSessionPath(sessionId);
    if (!sessionFile) return fail("session_missing", sessionId);
    const started = await startRpcSession(sessionId, sessionFile, task.cwd, [...toolNames]);
    session = started.session;
    sessionId = started.realSessionId || sessionId;
  }
  // 让 `automationSessionIds()` 立刻包含它：并发闸门必须把这一轮算成 automation 自己的。
  onSession(sessionId);

  // 新会话的 id 立刻落盘：本轮要是被 kill -9，下一次至少还能接着用同一个会话
  // （不写的话每崩一次就多一个孤儿会话）。
  if (sessionId !== task.sessionId) {
    try {
      updateStoreTask(task.id, (current) => (
        current.sessionId === sessionId ? null : { ...current, sessionId }
      ));
    } catch (error) {
      warnOnceForSameMessage(`session id not persisted for task ${task.id.slice(0, 8)}: ${errorText(error)}`);
    }
  }

  // ── 4. 把工具集**显式**设下去（§5.7 + `docs/tech-debt.md` §28）。
  //      无论新建还是复用都设一次：复用的旧会话会带着它上一次的 loadout（用 `read-only`
  //      建过、之后把任务改成 `full`，不设就仍然是只读 —— fail-closed 但反直觉且无提示）。
  //      `set_tools` 是 idle-gated 的，而这一轮由 runner 独占（prompt 还没发），所以安全。
  //      设不下去就不许发 prompt：那会把"以为只读"变成"其实能写"。
  try {
    await session.send({ type: "set_tools", toolNames: [...toolNames] });
  } catch (error) {
    return isSessionBusyError(error) ? fail("session_busy", sessionId) : fail("internal", sessionId);
  }

  // ── 5. prompt
  let promptRunId: number;
  try {
    const accepted = await session.send({ type: "prompt", message: buildAutomationPrompt(task) }) as
      | { runId?: unknown }
      | null;
    const candidate = accepted?.runId;
    if (!Number.isSafeInteger(candidate)) return fail("internal", sessionId);
    promptRunId = candidate as number;
  } catch (error) {
    // 浏览器正开着这个会话（`prompt` 的准入边界在 `activePromptRunId` / `isBusy()`）：
    // 本轮跳过，不影响下一槽，也不计入失败。
    if (isSessionBusyError(error)) return fail("session_busy", sessionId);
    // pi 的同步校验 / 扩展 preflight 拒绝：prompt 根本没被接受，值得再试一次。
    return fail("prompt_rejected", sessionId);
  }

  // ── 6. 等结算。超时由 `waitForRunSettled()` 自己结算并 abort 一次（abort 之后不发任何事件）。
  const outcome = await session.waitForRunSettled(promptRunId, RUN_TIMEOUT_MS);
  if (outcome === "timeout") return { status: "timeout", errorCode: "timeout", sessionId };
  if (outcome === "error") return { status: "failed", errorCode: "provider_error", sessionId };
  // 成功但被降级过 → 留痕（§5.7）。反过来，一次失败的运行只报它自己的失败原因：
  // `lastErrorCode` 只有一个槽，而"为什么这次没跑成"比"工具被降级了"更要紧。
  return { status: "ok", errorCode: downgraded ? "downgraded" : null, sessionId };
}

/** 下一个槽 = `nextSlotAfter()` + 退避（§4：退避不移动网格，只把下一次尝试往后推）。 */
function nextRunAtAfter(
  task: AutomationTask,
  outcome: RunOutcome,
  nowMs: number,
): number {
  if (!isValidSchedule(task.schedule)) {
    // 非法 schedule：任务本来就不会被选中（selectDueTasks 跳过），保留原来的槽更诚实。
    return parseIsoMs(task.nextRunAt) ?? nowMs;
  }
  const slot = nextSlotAfter(task.schedule, anchorMsFor(task, nowMs), nowMs);
  const failures = failureCountAfter(task, outcome);
  return slot + backoffFor(failures);
}

async function settleRun(
  task: AutomationTask,
  outcome: RunOutcome,
  startedAtMs: number,
  catchUp: boolean,
): Promise<void> {
  const now = Date.now();
  const durationMs = Math.max(0, now - startedAtMs);
  const nextRunAt = nextRunAtAfter(task, outcome, now);

  try {
    updateStoreTask(task.id, (current) => ({
      ...settleTask(
        current,
        {
          status: outcome.status,
          errorCode: outcome.errorCode,
          durationMs,
          sessionId: outcome.sessionId,
          catchUp,
          nextRunAt,
        },
        now,
        automationLimits(),
      ),
      catchUpPending: false,
    }));
  } catch (error) {
    // 结算没落盘：盘上还留着 `lastStatus: "running"`，下一次启动会被
    // `recoverInterrupted()` 收成 `interrupted` —— 这正是自愈存在的理由。
    warnOnceForSameMessage(`settle not written for task ${task.id.slice(0, 8)}: ${errorText(error)}`);
  }

  appendAutomationAudit({
    at: new Date(now).toISOString(),
    taskId: task.id,
    status: outcome.status,
    errorCode: outcome.errorCode,
    durationMs,
    sessionId: outcome.sessionId,
    catchUp,
    tools: typeof task.tools === "string" ? task.tools : "read-only",
  });
}

function automationLimits(): AutomationLimits {
  return {
    maxConcurrent: MAX_CONCURRENT_AUTOMATION_RUNS,
    maxConsecutiveFailures: MAX_CONSECUTIVE_FAILURES,
  };
}

/**
 * 执行一个已经 claim 过的任务。
 *
 * 这里的 try/catch 是**第二道**：`executeRun()` 已经把认识的失败分好类了，能冒到这里的是
 * 没料到的（写盘、SDK 断言、`getProjectTrustStatus` 之类）；无论是什么，都必须变成一个
 * 结算结论，而不是一个未处理的 rejection（Node ≥ 15 是 `uncaughtException`）。
 */
async function runTask(claimed: AutomationTask): Promise<void> {
  const state = getState();
  const startedAtMs = Date.now();
  const catchUp = claimed.catchUpPending === true;
  state.runningTaskIds.add(claimed.id);
  // 这一轮占住的会话 id（可能是刚刚新建的）：只摘自己加进去的那些 —— 按"哪些不在
  // 集合里"来清会把同一 tick 里另一个任务的会话一起摘掉。
  const ownSessions = new Set<string>();
  const onSession = (sessionId: string): void => {
    state.runningSessionIds.add(sessionId);
    ownSessions.add(sessionId);
  };
  let outcome: RunOutcome = { status: "failed", errorCode: "internal", sessionId: claimed.sessionId };
  try {
    outcome = await executeRun(claimed, onSession);
  } catch (error) {
    outcome = {
      status: "failed",
      errorCode: isSessionBusyError(error) ? "session_busy" : "internal",
      sessionId: claimed.sessionId,
    };
    warnOnceForSameMessage(`task ${claimed.id.slice(0, 8)} failed: ${errorText(error)}`);
  } finally {
    state.runningTaskIds.delete(claimed.id);
    for (const sessionId of ownSessions) state.runningSessionIds.delete(sessionId);
  }
  // 不 destroy wrapper（§5.6）。
  await settleRun(claimed, outcome, startedAtMs, catchUp);
}

// ============================================================================
// tick
// ============================================================================

async function tickOnce(): Promise<void> {
  const state = getState();
  const store = readAutomationStore();
  const now = Date.now();
  const due = selectDueTasks(store.tasks, now);
  if (due.length === 0) return;

  // 「人类在跑」= 所有 busy wrapper 减去 automation 自己的会话（E5 / §5.3）。
  // 不排除自己会让人类判定永远为真，并发被自己锁到 1。
  const humanRunningCount = getRunningRpcSessionIds({ exclude: automationSessionIds() }).length;
  const planned = planStart({
    due,
    humanRunningCount,
    automationRunningCount: state.runningTaskIds.size,
    limits: automationLimits(),
  });
  if (planned.length === 0) return;

  const byId = new Map(due.map((task) => [task.id, task]));
  for (const taskId of planned) {
    const task = byId.get(taskId);
    if (!task) continue;
    const runId = randomUUID();
    let claimed: AutomationTask | null = null;
    try {
      // 写盘成功才算 claim（§5.2 第 4 步）：写不进去就当没 claim，下一轮再说。
      claimed = updateStoreTask(taskId, (current) => claimTask(current, runId, Date.now()));
    } catch (error) {
      warnOnceForSameMessage(`claim not written for task ${taskId.slice(0, 8)}: ${errorText(error)}`);
      continue;
    }
    if (!claimed) continue;
    // 不 await：一个任务可能跑满 8 分钟，而 tick 每 15 s 就要看别的任务。
    // `.catch()` 不是装饰 —— 浮动的 rejection 在 Node ≥ 15 是 uncaughtException。
    void runTask(claimed).catch((error: unknown) => {
      warnOnceForSameMessage(`task ${taskId.slice(0, 8)} crashed: ${errorText(error)}`);
    });
  }
}

/**
 * 一轮 tick。**P0 红线**：这里吞掉一切异常。
 *
 * `setInterval` 的回调抛错会成为 `uncaughtException`：一个坏任务（写盘失败、会话文件
 * 权限问题、SDK 断言）就能带走整个服务器进程，而定时任务的最坏结果应当是"这一轮没跑"。
 * 同一个错误消息只打一次日志（15 s 一条会刷屏）。
 */
async function tick(): Promise<void> {
  const state = getState();
  // 上一轮还在跑（`tick` 里的任务都是 fire-and-forget，但读盘 / 选任务这一段是 async 的）。
  if (state.ticking) return;
  if (state.lockHolder !== "self") return;
  state.ticking = true;
  try {
    await tickOnce();
    state.lastTickAt = Date.now();
    state.lastError = null;
  } catch (error) {
    warnOnceForSameMessage(`tick failed: ${errorText(error)}`);
  } finally {
    state.ticking = false;
  }
}

/**
 * 首次 tick 前的三步自愈（§6.1），然后跑一轮。
 *
 * 三步各自 try/catch：`automations.json` 坏掉时三步都会失败，但不该因此连 tick 都不跑
 * （`tick` 里同样是读盘失败，只是日志同一条会被节流掉）。
 */
async function bootstrap(): Promise<void> {
  try {
    await recoverInterruptedOnDisk();
  } catch (error) {
    warnOnceForSameMessage(`recoverInterrupted failed: ${errorText(error)}`);
  }
  try {
    await catchUpOnce();
  } catch (error) {
    warnOnceForSameMessage(`catchUpOnce failed: ${errorText(error)}`);
  }
  try {
    await reconcileSchedules();
  } catch (error) {
    warnOnceForSameMessage(`reconcileSchedules failed: ${errorText(error)}`);
  }
  await tick();
}

// ============================================================================
// 启动 / 停机
// ============================================================================

/**
 * 装停机钩子：删锁（§6.2）。
 *
 * 信号处理有个必须写对的细节：`process.on("SIGINT")` **会覆盖默认行为**，只清理不退出
 * 就把 Ctrl-C 变成了"按了没用"。所以这里是"清理之后，若没有别的监听者（Next 自己的服务器
 * 通常也会装一个），摘掉自己再按默认动作重发一次信号"。
 */
function installProcessHooks(): void {
  const state = getState();
  if (state.hooksInstalled) return;
  state.hooksInstalled = true;

  const cleanup = (): void => {
    try {
      if (state.timer) {
        clearInterval(state.timer);
        state.timer = null;
      }
    } catch {
      // clearInterval 不会抛；留着是为了让这段永远不成为退出路径上的异常源。
    }
    try {
      releaseAutomationLock();
    } catch (error) {
      console.warn("[annovibe] automation lock cleanup failed:", errorText(error));
    }
  };

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const onSignal = (): void => {
      cleanup();
      if (process.listenerCount(signal) === 1) {
        process.removeListener(signal, onSignal);
        try {
          process.kill(process.pid, signal);
        } catch {
          // 重发失败也不能抛：退出路径上只允许尽力而为。
        }
      }
    };
    try {
      process.on(signal, onSignal);
    } catch {
      // 装不上钩子只意味着锁要靠 pid 探测回收，不影响本轮运行。
    }
  }

  try {
    process.on("beforeExit", cleanup);
  } catch {
    // 同上。
  }
}

/**
 * 启动 runner。**幂等**：第二次调用什么都不做。
 *
 * 三个提前返回，顺序有意义：
 * 1. `state.started` —— 已经做过决策了（包括"另一实例持锁，本进程不起"这个决策）；
 * 2. `NEXT_PHASE === "phase-production-build"` —— build 期不许跑（§5.1；C0 实测 `next build`
 *    不会调 `register()`，这里是双保险，因为路由模块在 build 也会被求值）。
 * 3. `ANNOVIBE_AUTOMATION_RUNNER === "0"` —— 总开关（测试与误部署）。它**连锁都不碰**：
 *    一个不想跑定时任务的宿主如果占了锁，真正该跑的那个实例会以为"另一实例在跑"。
 */
export function startAutomationRunner(): void {
  const state = getState();
  if (state.started) return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.ANNOVIBE_AUTOMATION_RUNNER === "0") return;

  const lock = readAutomationLock();
  const holder = lockHolder(lock, process.pid, isProcessAlive);

  if (holder === "other") {
    // 单实例（§6.2）：另一个活进程在跑任务。本进程不建定时器，但把 holder 记在内存里
    // 给端点读（状态条显示「另一实例在运行任务」，muted）。
    state.started = true;
    state.lockHolder = "other";
    state.holderPid = lock?.pid ?? null;
    console.warn(
      `[annovibe] automation runner not started: another instance holds ${automationLockPath()} (pid ${lock?.pid})`,
    );
    return;
  }

  try {
    writeAutomationLock();
  } catch (error) {
    // 写不进锁就不启动：没有锁就没有单实例保证，双跑比不跑更糟。也**不置 started**，
    // 下一次调用（下一次请求）可以重试 —— 磁盘只读可能只是暂时的。
    state.lockHolder = "none";
    state.holderPid = lock?.pid ?? null;
    warnOnceForSameMessage(`lock not written, runner not started: ${errorText(error)}`);
    return;
  }

  state.started = true;
  state.lockHolder = "self";
  state.holderPid = process.pid;
  state.startedAt = Date.now();
  installProcessHooks();

  state.timer = setInterval(() => {
    void tick();
  }, TICK_INTERVAL_MS);
  // `unref()`：定时器不许一个人吊住事件循环（这也是 `npm test` / 脚本里 import 本模块
  // 不会挂住进程的原因）。
  (state.timer as unknown as { unref?: () => void }).unref?.();

  // 首次 tick 不 await：`instrumentation.ts` 的 `register()` 完成前服务器不接请求（§5.1），
  // 在这里等一轮读盘 + 建会话会把启动拖慢。`.catch()` 不是装饰：`bootstrap` 里每一步都
  // 自己 try/catch 了，但浮动的 rejection 在 Node ≥ 15 就是 `uncaughtException`。
  void bootstrap().catch((error: unknown) => {
    warnOnceForSameMessage(`bootstrap crashed: ${errorText(error)}`);
  });
}

/** C4 的端点 / 状态条要读的运行态（不含任何任务内容，§14）。 */
export interface AutomationRunnerSnapshot {
  started: boolean;
  lockHolder: AutomationLockHolder;
  holderPid: number | null;
  runningTaskIds: string[];
  startedAt: string | null;
  lastTickAt: string | null;
  lastError: string | null;
}

export function getAutomationRunnerSnapshot(): AutomationRunnerSnapshot {
  const state = getState();
  return {
    started: state.started,
    lockHolder: state.lockHolder,
    holderPid: state.holderPid,
    runningTaskIds: [...state.runningTaskIds],
    startedAt: state.startedAt === null ? null : new Date(state.startedAt).toISOString(),
    lastTickAt: state.lastTickAt === null ? null : new Date(state.lastTickAt).toISOString(),
    lastError: state.lastError,
  };
}

/** 正在被 automation 占用的会话 id（并发闸门的排除集，E5 / §5.3）。 */
export function automationSessionIds(): string[] {
  return [...getState().runningSessionIds];
}

// ============================================================================
// C4：人工触发一次运行 + 锁状态（端点用）
// ============================================================================

export interface AutomationRunRequestResult {
  ok: boolean;
  code?: AutomationRequestErrorCode;
}

/** cwd 现在还能不能跑：同步的存在性 + 目录判定（真正的允许根检查仍在 `executeRun()` 里）。 */
function isUsableDirectory(cwd: unknown): boolean {
  if (typeof cwd !== "string" || cwd.trim() === "") return false;
  try {
    return statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 当前进程是否持锁（`"other"` 时是另一个活进程持锁）。**每次现读盘**。
 *
 * 不返回 `getState().lockHolder`：那份快照只在 `startAutomationRunner()` 里算一次，
 * 而状态条问的是"此时此刻"——一个从未启动过 runner 的进程（`ANNOVIBE_AUTOMATION_RUNNER=0`、
 * 写锁失败、或 C5 在另一个入口上）用 "none" 回答才是实话。
 */
export function getAutomationLockHolder(): AutomationLockHolder {
  return lockHolder(readAutomationLock(), process.pid, isProcessAlive);
}

/**
 * 「立即运行」：**同步** claim，然后把执行丢到后台（不 `await`，§8）。
 *
 * 五条检查都在 claim 之前，每条对应一个真实状态：
 * 1. 任务不存在 → `TASK_NOT_FOUND`；
 * 2. `lastStatus === "running"` → `ALREADY_RUNNING`（“一个 task 至多一个 running run”，§2.2）；
 * 3. `state !== "active"` → `TASK_NOT_ACTIVE`（§2.1：`paused` 永不 claim，`disabled` 只能由人
 *    改回 `active` 再跑；人工触发不绕过状态机）；
 * 4. 另一个活进程持锁 → `AUTOMATION_LOCKED`（锁的持有者才有资格启动运行，否则两边各跑一次）；
 * 5. cwd 不可用 → `CWD_MISSING`（执行层还会再查一次允许根）。
 *
 * 然后 claim：**写盘成功才算 claim**（`updateStoreTask()` 是同步 read-modify-write，所以这里
 * 天然不会与 tick 交错）。写盘抛错就让它冒到路由变成 500 —— 写不进去就是没发生，不是业务错误。
 * claim 返回 `null` 只剩下一个原因：这一瞬间 tick 抢先 claim 了（状态上面已经校验过），
 * 所以照旧回 `ALREADY_RUNNING`。
 *
 * 启动之后**绝不 await**：一次运行可能跑满 8 分钟，等它会把 HTTP 连接挂住（§8
 * “run 是‘启动’不是‘等待’”）。`runTask()` 内部自己 try/catch，`.catch()` 是第二道 ——
 * 浮动的 rejection 在 Node ≥ 15 是 `uncaughtException`。
 */
export function requestAutomationRun(taskId: string): AutomationRunRequestResult {
  const store = readAutomationStore();
  const task = store.tasks.find((candidate) => candidate && candidate.id === taskId);
  if (!task) return { ok: false, code: "TASK_NOT_FOUND" };
  if (task.lastStatus === "running") return { ok: false, code: "ALREADY_RUNNING" };
  if (task.state !== "active") return { ok: false, code: "TASK_NOT_ACTIVE" };
  if (getAutomationLockHolder() === "other") return { ok: false, code: "AUTOMATION_LOCKED" };
  if (!isUsableDirectory(task.cwd)) return { ok: false, code: "CWD_MISSING" };

  const claimed = updateStoreTask(taskId, (current) => claimTask(current, randomUUID(), Date.now()));
  if (!claimed) return { ok: false, code: "ALREADY_RUNNING" };

  const claimedTask = claimed;
  void runTask(claimedTask).catch((error: unknown) => {
    warnOnceForSameMessage(`manual run ${claimedTask.id.slice(0, 8)} crashed: ${errorText(error)}`);
  });
  return { ok: true };
}
