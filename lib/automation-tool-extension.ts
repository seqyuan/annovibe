/**
 * `automation_create` 工具（§8-F12 二期）：模型只能**提案**，人才能启用。
 *
 * 契约来源：`docs/plans/2026-11-11-automation-create-tool.md`。
 *
 * 这个模块只做三件 IO（§3 的"全部判定在纯函数里"）：
 *
 * 1. 读 store（`readAutomationStore()`）—— 读失败 ⇒ `STORE_UNREADABLE`，**不覆盖**用户文件；
 * 2. 写 store（`writeAutomationStore()`）—— 只追加一个 `paused` + `read-only` 的任务；
 * 3. 写一条审计行（`automation-audit.jsonl`，与运行结算同一文件、同一个 1 MiB 上限）。
 *
 * 判定、文案里的频率短语、任务形状全部来自 `lib/automation-create.ts`（纯函数，`npm test`
 * 覆盖）。这里**不许**再出现一个"顺手判断"：一处判、一处测，才不会有第二个真值。
 *
 * ## 为什么工具是"注册即不装"而不是"注册了但默认不激活"
 *
 * `get_tools` 返回的是**注册表**（`getAllTools()`），不是 active 集合。所以"注册了但没激活"
 * 也会让 `automation_create` 出现在响应里，而 runner 关掉时它连一次都跑不了 —— 那是把一个
 * 不存在的能力写在脸上。门禁因此在**注册**这一层：`automationToolsEnabled()` 为假时本扩展
 * 直接 return，一个工具都不注册（`scripts/api-smoke.mjs` 的 15ab 钉这一条）。
 *
 * ## 审计为什么在这里另写一行而不是 import 运行器的 `appendAutomationAudit`
 *
 * 那个函数没有导出，而 `lib/automation-runner.ts` 会 import `startRpcSession`
 * （`lib/rpc-manager.ts`），本模块又由 `rpc-manager.ts` 的 `extensionFactories` 引用 ——
 * 互相 import 会把 rpc-manager 拉进一个环。所以这里按同一口径写第二份**写盘**代码：
 * 同一个路径、同一个 1 MiB 上限、同一个 `audit_disabled` 标记、同样**绝不写 prompt**。
 * 两处都必须满足的性质只有这几条，形状不同的地方是行本身（见 `AUDIT_ACTION_CREATE`）。
 */

import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import {
  defineTool,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import {
  describeSchedule,
  planCreateTask,
  MAX_CREATE_NAME_LENGTH,
  MAX_CREATE_PROMPT_LENGTH,
  MAX_TOOL_TASKS_GLOBAL,
  MAX_TOOL_TASKS_PER_SESSION,
  type CreateTaskRejection,
} from "./automation-create.ts";
import { MIN_INTERVAL_MINUTES, type Schedule } from "./automation-schedule.ts";
import { readAutomationStore, writeAutomationStore } from "./automation-store.ts";
import { automationToolsEnabled } from "./automation-tool-gate.ts";
import { isProjectCwdAllowed } from "./file-access.ts";

/** 审计文件的硬上限（§9，与 `lib/automation-runner.ts` 的 `AUDIT_MAX_BYTES` 同值）。 */
const AUDIT_MAX_BYTES = 1024 * 1024;
/** 创建行的 `action`；运行结算那行没有这个字段（闭集由 `docs/plans/…create-tool.md` §5 定义）。 */
const AUDIT_ACTION_CREATE = "create";

/** 与 `lib/automation-runner.ts` 的 `automationAuditPath()` 同值（见文件头的 import 说明）。 */
function automationAuditPath(): string {
  return join(getAgentDir(), "automation-audit.jsonl");
}

let auditDisabled = false;
let auditWarned = false;

interface AutomationCreateAuditEntry {
  at: string;
  taskId: string;
  /** `interval:60` / `daily:09:00` —— 人能一眼看懂的闭集标签，不是 JSON。 */
  scheduleLabel: string;
  cwd: string;
  tools: string;
  state: string;
}

/**
 * 一次创建一行。**不含 prompt**（§5）：任务文件本身就是 prompt 的权威副本，复制一份只是
 * 扩大暴露面。best-effort：只读家目录 / 满盘只花一行 warn，绝不影响创建本身。
 */
function appendCreateAudit(entry: AutomationCreateAuditEntry): void {
  if (auditDisabled) return;
  try {
    // `getAgentDir()` 也放进 try：它在没有 `HOME` 的环境里会抛，而那时任务**已经写盘**了 ——
    // 让一次审计路径解析把"已创建"变成 `isError`，模型会以为没建成。
    const path = automationAuditPath();
    const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
    if (size > AUDIT_MAX_BYTES) {
      auditDisabled = true;
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify({ audit_disabled: true, at: new Date().toISOString() })}\n`);
      return;
    }
    const line = JSON.stringify({
      at: entry.at,
      action: AUDIT_ACTION_CREATE,
      // 前 8 位：与运行行同口径。
      taskId: entry.taskId.slice(0, 8),
      schedule: entry.scheduleLabel,
      cwd: entry.cwd,
      tools: entry.tools,
      state: entry.state,
      source: "tool",
    });
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${line}\n`);
  } catch (error) {
    if (auditWarned) return;
    auditWarned = true;
    console.warn(
      "[annovibe] automation create audit line not written (audit only — the task itself is unaffected):",
      error instanceof Error ? error.name : typeof error,
    );
  }
}

function scheduleAuditLabel(schedule: Schedule): string {
  return schedule.type === "interval"
    ? `interval:${schedule.minutes}`
    : `daily:${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`;
}

/**
 * 拒绝原因（写给模型看的一句话）。闭集与 `CreateTaskRejection` 一一对应，数字取自
 * `lib/automation-create.ts` / `automation-schedule.ts`，这里只负责措辞。
 */
const REJECTION_REASONS: Readonly<Record<CreateTaskRejection, string>> = {
  INVALID_SCHEDULE:
    `频率不合法（interval 至少 ${MIN_INTERVAL_MINUTES} 分钟；daily 需 hour 0-23、minute 0-59）`,
  INVALID_NAME: `名字为空或超过 ${MAX_CREATE_NAME_LENGTH} 字`,
  INVALID_PROMPT: `prompt 为空或超过 ${MAX_CREATE_PROMPT_LENGTH} 字`,
  INVALID_CWD: "工作目录不是绝对路径、不存在，或不在允许的项目根内",
  SESSION_LIMIT:
    `本会话已创建 ${MAX_TOOL_TASKS_PER_SESSION} 个定时任务（上限 ${MAX_TOOL_TASKS_PER_SESSION}）`,
  GLOBAL_LIMIT: `由工具创建的任务已达上限 ${MAX_TOOL_TASKS_GLOBAL} 个`,
  STORE_UNREADABLE: "任务文件读不出来，本次未做任何修改",
};

interface AutomationCreateToolParams {
  name: string;
  prompt: string;
  schedule: Schedule;
  cwd?: string;
}

/** 成功时的 `details`：给分类器 / 将来的 UI 用，**不含 prompt**（§3.2）。 */
interface AutomationCreateDetails {
  schema: "annovibe.automation.create.v1";
  taskId: string;
  nextRunAt: string;
  state: "paused";
}

/** 拒绝时 `details` 为 `undefined`：不给模型一个结构化错误去猜（§3.1）。 */
type AutomationCreateToolDetails = AutomationCreateDetails | undefined;

function rejected(code: CreateTaskRejection) {
  return {
    content: [{ type: "text" as const, text: `未创建：${REJECTION_REASONS[code]}（${code}）` }],
    details: undefined as AutomationCreateToolDetails,
    isError: true,
  };
}

export function registerAnnoVibeAutomationToolExtension(pi: ExtensionAPI): void {
  // 门禁在**注册**这一层（见文件头）：runner 关掉时这个工具不存在，`get_tools` 里也没有它。
  if (!automationToolsEnabled()) return;

  pi.registerTool(defineTool({
    name: "automation_create",
    label: "Create scheduled task",
    description: "Propose a recurring task. It is created PAUSED and only runs after a human enables it.",
    promptSnippet: "Propose a recurring task (created paused; a human must enable it).",
    promptGuidelines: [
      "Use automation_create only when the user explicitly asks for something to run on a schedule.",
      "Tasks are always read-only and always start paused; do not claim the task will start running.",
      "One task per request; the tool refuses more than 3 per session.",
    ],
    // store 是 read-modify-write：并发创建会互相覆盖（后写的赢），所以串行执行。
    executionMode: "sequential",
    parameters: Type.Object({
      name: Type.String({ description: "Short human-readable name." }),
      prompt: Type.String({ description: "What the task should do when it runs." }),
      schedule: Type.Union([
        Type.Object({ type: Type.Literal("interval"), minutes: Type.Number() }),
        Type.Object({ type: Type.Literal("daily"), hour: Type.Number(), minute: Type.Number() }),
      ]),
      cwd: Type.Optional(Type.String({ description: "Absolute project directory; defaults to the session cwd." })),
    }),
    async execute(
      _toolCallId: string,
      params: AutomationCreateToolParams,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ) {
      const sessionId = ctx.sessionManager.getSessionId();
      const requestedCwd = typeof params.cwd === "string" ? params.cwd : "";
      // 缺省 = 会话 cwd，但**照样**要过允许根（§3.1）：会话 cwd 也可能已经不在根里了。
      const cwd = requestedCwd.trim() === "" ? ctx.cwd : requestedCwd.trim();

      // ① 允许根判定**先做完**再读 store。顺序是有代价的，别调换：
      //    这条链路是「读 → 判 → 写」，中间**不许有 `await`** —— 与 `lib/automation-runner.ts`
      //    和 `lib/models-config-write.ts` 同一条纪律。曾把 `await isProjectCwdAllowed()` 放在
      //    read 与 write 之间，窗口里可能发生三件事，且都是静默的：
      //      · 吞掉 runner 的 `claimTask()`（`running`/`runId` 被覆盖）→ 下一个 tick 起**第二次**运行；
      //      · 吞掉人手的 `PATCH {"state":"active"}` → 用户点了启用，任务仍是 paused，没有任何提示；
      //      · 复活一个刚被 `DELETE` 掉的任务。
      //    窗口不长，但 `getAllowedFileRoots()` 的 5 秒缓存未命中时会扫整个 sessions 目录。
      let cwdAllowed = false;
      try {
        cwdAllowed = await isProjectCwdAllowed(cwd);
      } catch {
        cwdAllowed = false;
      }

      // ② 读 store。读失败 ⇒ STORE_UNREADABLE，且**一个字都不写**（任务文件还能手工救）。
      let store;
      try {
        store = readAutomationStore();
      } catch (error) {
        console.warn(
          "[annovibe] automation_create: store unreadable, nothing written:",
          error instanceof Error ? error.name : typeof error,
        );
        return rejected("STORE_UNREADABLE");
      }

      const plan = planCreateTask(
        { name: params.name, prompt: params.prompt, schedule: params.schedule, cwd },
        {
          nowMs: Date.now(),
          sessionCwd: ctx.cwd,
          isCwdAllowed: () => cwdAllowed,
          tasks: store.tasks,
          sessionId,
          newTaskId: randomUUID(),
        },
      );
      // 拒绝：**不写审计**（没发生的事不记，§3.1）。
      if (!plan.ok) return rejected(plan.code);

      // ③ 写 store。写失败不在 §3.1 的闭集里（那是磁盘问题，不是请求问题）：说清"没建成"，
      //    审计同样不写 —— 磁盘上并没有那条任务。
      try {
        writeAutomationStore({ ...store, tasks: [...store.tasks, plan.task] });
      } catch (error) {
        console.warn(
          "[annovibe] automation_create: task not written:",
          error instanceof Error ? error.name : typeof error,
        );
        return {
          content: [{ type: "text" as const, text: "未创建：任务文件写不进去，本次未做任何修改" }],
          details: undefined as AutomationCreateToolDetails,
          isError: true,
        };
      }

      // ④ 写审计（best-effort，不含 prompt）。
      appendCreateAudit({
        at: new Date().toISOString(),
        taskId: plan.task.id,
        scheduleLabel: scheduleAuditLabel(plan.task.schedule),
        cwd: plan.task.cwd,
        tools: plan.task.tools,
        state: plan.task.state,
      });

      const text = [
        `已创建（**暂停**，需人工启用）：${plan.task.name}`,
        `- 频率：${describeSchedule(plan.task.schedule)}`,
        `- 目录：${plan.task.cwd}`,
        "- 工具：只读（read / grep / find / ls）",
        "- 状态：paused —— 在侧栏状态条或 `GET /api/automations` 里确认后，由人把它改成 `active` 才会运行。",
      ].join("\n");
      return {
        content: [{ type: "text" as const, text }],
        details: {
          schema: "annovibe.automation.create.v1",
          taskId: plan.task.id,
          nextRunAt: plan.task.nextRunAt ?? "",
          state: "paused",
        } satisfies AutomationCreateDetails,
      };
    },
  }));
}
