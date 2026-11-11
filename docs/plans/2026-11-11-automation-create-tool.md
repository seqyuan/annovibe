# 定时任务：模型可调用的创建工具（F12 二期）

> 日期：2026-11-11 · 基线：`0.8.214` · 状态：**已实现（0.8.215）**
> 关联：`docs/plans/2026-11-10-automation-design-v2.md`（§8 F12 的"下一期"）、
> `docs/plans/2026-11-10-workbench-automation-plan-v2.md` §1-F12。
>
> 一句话：**模型只能提案，人才能启用。** 工具产出一个 `paused` 任务；启用是人的动作，
> HTTP 里没有、工具里也没有。

---

## 1 三条已拍板的裁决

| # | 问题 | 裁决 | 理由 |
|---|---|---|---|
| A | 工具能设哪些字段 | 只允许 `name` / `prompt` / `schedule` / `cwd`。**`tools` 一律 `read-only`**，`full` 只能由人改 JSON/CLI | 无人值守 + 写盘是唯一不可逆的面；模型不该能自己走到那一步 |
| B | 创建后的默认状态 | **`paused`**，永远 | 一句"每小时跑这个"若立刻生效，就是一个静默的定时执行器。有人确认过才变成 `active` |
| C | 上限与留痕 | 每会话 ≤ **3** 个、全局工具创建 ≤ **20** 个（`MAX_TASKS=100` 留给 CLI）；每次创建写一条审计行 | 挡住"提示注入 → 刷一堆任务"；审计行不含 prompt 正文（任务文件本身就是它的权威副本） |

---

## 2 注册机制（**先说清一个必然踩到的坑**）

工具照仓库既有形态注册：一个内联扩展工厂 + `pi.registerTool(defineTool({...}))`，
挂进 `startRpcSession()` 的 `extensionFactories`（参照 `lib/memory-extension.ts:65` 与
`lib/rpc-manager.ts:2128-2134`）。

### 2.1 **不要**把 `automation_create` 塞进 `PRESET_FULL`

`lib/tool-presets.ts:44-63` 的 `getPresetFromToolEntries()` 用**精确集合**比对：

```ts
if (active === sortedKey(PRESET_FULL)) return "full";
...
return "default";        // ← 兜底
```

把一个新名字加进 `PRESET_FULL`，任何**现有**会话（active 集合里没有这个新名字）就匹配不上 `full`，
直接落到兜底的 `default` —— 用户什么都没做，工具集被静默收窄了。这正是本仓库反复吃过的那类回归。

因此：**`PRESET_*` 四个数组一个都不动。** 新工具走"能力工具"通道：

```ts
// lib/tool-presets.ts
/** 与 memory 工具同类：会话启动时合并进 active 集合，但**不参与 preset 推断**。 */
export const AUTOMATION_TOOL_NAMES = ["automation_create"] as const;
```

- `getPresetFromToolEntries()` 在比对**之前**把 `AUTOMATION_TOOL_NAMES` 从 `activeNames` 里滤掉
  （memory 工具目前只从 `baseNames` 里滤，那是历史写法；新工具两头都滤，等价于"它对推断不可见"）
- `mergePresetAndMemoryTools(preset, memoryTools)` 加**第三个可选参数**：
  `{ automation?: boolean }`，为 `true` 时把 `AUTOMATION_TOOL_NAMES` 并进去。
  调用点在 `hooks/useAgentSession.ts:521 / :1861 / :1873`，传 `automation: automationToolsEnabled()`。

### 2.2 什么时候才装这个工具

`automationToolsEnabled()`（新增，`lib/automation-tool-gate.ts`，零 IO 纯函数）：
`process.env.ANNOVIBE_AUTOMATION_RUNNER !== "0"`。

**为什么连带 runner 开关**：runner 关掉时创建任务等于生产一个永远不会跑的空壳。
`scripts/api-smoke.mjs` 正是用 `ANNOVIBE_AUTOMATION_RUNNER=0` 起服务器的（保证 15z 的 `running` 任务
不被自愈收成 `interrupted`），所以这一条同时让 `test:api` 保持确定性 —— 那边不会意外看到这个工具。

### 2.2b 能力工具的**激活**由客户端合并，与 memory 工具同一口径

实测（0.8.215，克隆里起服务）：`runner` 开着时 `get_tools` 里**有** `automation_create`（16 个工具，
比关掉时多一个，`description` 里带 `PAUSED`），但 `active: false` —— 因为
`POST /api/agent/new` 不带 `toolNames` 时走到 `DEFAULT_ACTIVE_TOOL_NAMES = PRESET_FULL`，
而能力工具的激活是**客户端**在 `mergePresetAndMemoryTools()` 里合并的。`retain`/`recall`/`reflect`
在这次改动之前就是这个待遇（同一台服务器上它们也是 `active: false`），所以这是既有口径，不是本包的偏差。
含义：**UI 会话拿得到，纯 API 会话拿不到**（工具已注册、未激活）。要改这一点得先改 memory 工具的口径。

### 2.3 工具在 prompt 里长什么样

```ts
name: "automation_create",
label: "Create scheduled task",
description: "Propose a recurring task. It is created PAUSED and only runs after a human enables it.",
promptSnippet: "Propose a recurring task (created paused; a human must enable it).",
promptGuidelines: [
  "Use automation_create only when the user explicitly asks for something to run on a schedule.",
  "Tasks are always read-only and always start paused; do not claim the task will start running.",
  "One task per request; the tool refuses more than 3 per session.",
],
```

措辞是契约的一部分：`description` 里必须有 **PAUSED**，`promptGuidelines` 必须禁止"它马上会跑"的说法。
理由与 `lib/subagent-widget.ts` 那条同源 —— 工具结果会直接进模型上下文，一个乐观的措辞会变成一个谎。

---

## 3 工具契约

```ts
parameters: Type.Object({
  name: Type.String({ description: "Short human-readable name." }),
  prompt: Type.String({ description: "What the task should do when it runs." }),
  schedule: Type.Union([
    Type.Object({ type: Type.Literal("interval"), minutes: Type.Number() }),
    Type.Object({ type: Type.Literal("daily"), hour: Type.Number(), minute: Type.Number() }),
  ]),
  cwd: Type.Optional(Type.String({ description: "Absolute project directory; defaults to the session cwd." })),
})
```

`execute()` 的**全部判定**在一处纯函数（见 §4），扩展只做三件 IO：读 store、写 store、写审计。

### 3.1 允许 / 拒绝

| 条件 | 结果 |
|---|---|
| `schedule` 非法（`isValidSchedule` 为假；含 `minutes < 5`） | 拒绝 `INVALID_SCHEDULE` |
| `name` 空 / 去空白后 > 80 码点 | 拒绝 `INVALID_NAME` |
| `prompt` 空 / > 8000 码点 | 拒绝 `INVALID_PROMPT` |
| `cwd` 不是绝对路径 / 不存在 / **不在允许根内**（`isProjectCwdAllowed`） | 拒绝 `INVALID_CWD` |
| 本会话已建 ≥ 3 个 | 拒绝 `SESSION_LIMIT` |
| 工具创建的总数 ≥ 20 | 拒绝 `GLOBAL_LIMIT` |
| store 读失败（损坏） | 拒绝 `STORE_UNREADABLE`（**不覆盖用户文件**，与 store 的既有口径一致） |
| 以上全过 | 创建任务，`state: "paused"`、`tools: "read-only"`、`nextRunAt` 按 `nextSlotAfter()` 算 |

拒绝时返回 `{ content: [{ type: "text", text: "未创建：<原因>" }], isError: true }`，
**不进 details 里塞结构化错误给模型猜**；同时**不写**审计（没发生的事不记）。

`cwd` 缺省 = `ctx.cwd`（session 的 cwd），仍然要过允许根检查。

### 3.2 成功的返回（写给模型看）

```
已创建（**暂停**，需人工启用）：<name>
- 频率：每 60 分钟            ← describeSchedule()，interval 与 daily 两种措辞
- 目录：<cwd>
- 工具：只读（read / grep / find / ls）
- 状态：paused —— 在侧栏状态条或 `GET /api/automations` 里确认后，由人把它改成 `active` 才会运行。
```

拒绝文案的实现比模板多一个闭集码后缀（`未创建：<原因>（CODE）`）—— 它对调试有用，且仍在 `content` 里，
没有塞 `details`。**以实现为准。**

`details` 里给 `{ schema: "annovibe.automation.create.v1", taskId, nextRunAt, state: "paused" }` —— 供
`lib/subagent-widget.ts` 那类分类器与将来的 UI 用；**不含 prompt**。

---

## 4 纯函数（`lib/automation-create.ts`，零 IO import）

```ts
export type CreateTaskRejection =
  | "INVALID_SCHEDULE" | "INVALID_NAME" | "INVALID_PROMPT"
  | "INVALID_CWD" | "SESSION_LIMIT" | "GLOBAL_LIMIT" | "STORE_UNREADABLE";

export interface CreateTaskRequest {
  name: string; prompt: string; schedule: unknown; cwd?: string;
}

/** 全部判定在这里；`deps` 把 IO 结果（是否可信根、是否超限）喂进来，于是它可以单测。 */
export function planCreateTask(
  request: CreateTaskRequest,
  deps: {
    nowMs: number;
    sessionCwd: string;
    isCwdAllowed: (cwd: string) => boolean;
    tasks: readonly AutomationTask[];          // 现有任务（用于上限与 id 去重）
    sessionId: string;
    maxPerSession?: number;                    // 默认 3
    maxToolCreated?: number;                   // 默认 20
    newTaskId: string;                         // 由调用方注入（crypto.randomUUID）
  },
): { ok: true; task: AutomationTask } | { ok: false; code: CreateTaskRejection };

/** 频率的中文短语（返回文案与状态条共用，避免两处各写一套）。 */
export function describeSchedule(schedule: Schedule): string;   // "每 60 分钟" / "每天 09:00"
```

`planCreateTask` 产出的任务**恒定**为：`state: "paused"`、`tools: "read-only"`、
`sessionId: null`、`lastStatus: null`、`consecutiveFailures: 0`、`recentRuns: []`、
`createdBy: "tool"`、`createdBySessionId: <sessionId>`、`nextRunAt = nextSlotAfter(...)`（ISO）。

**`createdBy` / `createdBySessionId` 是新增的存储字段**（`AutomationTask` 加两个可选字段）。
store 的"未知字段保留"规则已经能承载它们；`createdBy` 的闭集是 `"tool" | "cli" | "hand"`，
手写 JSON 的任务没有这个字段（读的时候按 `"hand"` 兜底，**不要**回写）。

---

## 5 审计

`~/.pi/agent/automation-audit.jsonl` 加一种行（与运行结算同一文件、同一个 1 MiB 上限）：

```jsonc
{ "at": "…", "action": "create", "taskId": "0f0a1c2e", "schedule": "interval:60",
  "cwd": "/abs/project", "tools": "read-only", "state": "paused", "source": "tool" }
```

- **不含 prompt**：任务文件（`automations.json`）本身就是 prompt 的权威副本，复制一份只是扩大暴露面
- `taskId` 前 8 位（与运行行同口径）
- 被拒绝的创建**不写**审计（没发生的事不记）

---

## 6 明确不做

| 不做 | 理由 |
|---|---|
| `automation_enable` / `automation_update` 工具 | 那会把"人才能启用"的门禁拆掉。启用只有 PATCH 路由（人 + cookie）与手改文件两条路 |
| 工具里设 `tools: "full"` | 裁决 A |
| 状态条新增"待确认"字段 | `total - active` 已经表达了它（展开行 `0 个启用 / 1 个任务`）。为一个措辞加一个 wire 字段不划算 |
| 直接通知/推送"任务已创建" | 首期不做通知通道（`browser-notifications` 是页面级的） |

---

## 7 测试

**`lib/automation-create.test.mjs`，8 条**：
1. 合法输入 → `state: "paused"`、`tools: "read-only"`、`sessionId: null`、`createdBy: "tool"`
2. `minutes: 1` → `INVALID_SCHEDULE`（`MIN_INTERVAL_MINUTES` 在这一层拦）
3. `name` 81 码点（emoji 算 1）→ `INVALID_NAME`；空串 → 同样
4. `prompt` 空 / 8001 → `INVALID_PROMPT`
5. `cwd` 相对路径 / 不存在 / `isCwdAllowed` 为假 → `INVALID_CWD`；缺省 `cwd` 用 sessionCwd 且要过同一个检查
6. 本会话已有 3 个 `createdBy: "tool"` 的任务 → `SESSION_LIMIT`
7. 全局已有 20 个工具创建任务 → `GLOBAL_LIMIT`
8. `describeSchedule` 两型（`每 60 分钟` / `每天 09:00`），且非法输入不抛

**`lib/tool-presets.test.mjs`（新文件），2 条**：
1. `getPresetFromToolEntries()` **对 `AUTOMATION_TOOL_NAMES` 不可见**：给 FULL + `automation_create`
   的集合推断为 `"full"`；给**旧** FULL（不含它）同样推断为 `"full"` —— 这条就是防 §2.1 那个坑的回归断言
2. `mergePresetAndMemoryTools(preset, memory, { automation: true })` 含 `automation_create`；
   不传第三参 / 传 `false` 时**不含**（向后兼容）

**`scripts/api-smoke.mjs` +1（`15ab`）**：`POST /api/agent/<id> { type: "get_tools" }` 在
`ANNOVIBE_AUTOMATION_RUNNER=0` 的服务器上**不含** `automation_create`（§2.2 的门禁是活的）；
同时在同一个响应里断言 `automation_create` 不出现在 `toolNames` 里 —— 如果哪天有人把门禁拆了，
这条会红。工具**存在**时的正向断言由单测与真实使用覆盖（api-smoke 的服务器故意关着 runner）。

合计 `npm test` **+10**（8 + 2），`test:api` **+1**。

---

## 8 里程碑

| 步 | 内容 | 验收 |
|---|---|---|
| T1 | `lib/automation-create.ts` + 8 条 | `npm test` 绿，零 IO |
| T2 | `lib/tool-presets.ts` 的"能力工具"通道 + 2 条 | 旧会话的 preset 推断不变（回归断言） |
| T3 | `lib/automation-tool-extension.ts` + 挂进 `extensionFactories` | `get_tools` 里有/没有按 §2.2 变化 |
| T4 | 审计行 + `createdBy` 字段 | 创建后 `automation-audit.jsonl` 多一行且不含 prompt |
| T5 | api-smoke `15ab` + 文档门禁数字 | `test:api` 绿 |

## 9 真机验收（写在手动清单里）

1. 让模型"每小时汇总一次失败用例" → 工具创建任务 → `GET /api/automations` 里 `state: "paused"`
2. 侧栏状态条展开行显示「自动化 **0 个启用** / 1 个任务」（没有"待确认"字段，这是刻意的）
3. `PATCH {"state":"active"}` 之后才进入 `active`，下一次 tick 才会 claim
4. 同一个会话里要求建第 4 个 → 被拒 `SESSION_LIMIT`
5. `ANNOVIBE_AUTOMATION_RUNNER=0` 起服务 → `get_tools` 里没有 `automation_create`
