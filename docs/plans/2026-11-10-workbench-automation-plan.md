# 工作台与自动化：斜杠过滤 → 状态条 → 定时任务 → 技能徽章

> 日期：2026-11-10 · 基线：`0.8.206`（`main == origin/main`，`npm test` 1264 / `test:api` 106 / `smoke:ui` 80，`--many` 83）
> 状态：**计划，未开工**。四个工作包按 A → B → C → D 顺序，各自可独立发版。
>
> 两份深入设计稿（本文件 §4 / §5 的展开，契约、状态机、失败分类、待决策都在那边）：
> - `docs/plans/2026-11-10-workbench-status-design.md`（工作台状态条）
> - `docs/plans/2026-11-10-automation-design.md`（定时任务）
>
> 对照对象（本机快照，均在 `/Volumes/process/tmp/agents/`）：
> `CodePilot`（`1ae6d76d`）· `deepseek-harness`（`ce7073d512`）· `hello-halo`（`476291ca`）· `wisp-science`（`ce24643a`）。
> 文中每条外部事实都带 `文件:行号`，供复核；**凡是四家里读到的、我们没实测过的，一律当参考实现，不当结论**。

---

## 0 一句话

三件事各有各的"最小正确形态"：斜杠菜单缺的是**过滤**（不是更多分组），定时任务缺的是**一行状态机 + 幂等/自愈**（不是更花的时间语法），工作台缺的是**一个不参与会话轮询的低频状态源**（不是一个新页面）。

---

## 1 事实基线

### 1.1 我们的斜杠链路（现状）

| 环节 | 位置 | 事实 |
|---|---|---|
| 入口 | `components/ChatInput.tsx:1695` | 只有 `/` 按钮能打开（在输入框打 `/` **不会**打开），`onKeyDown` 挂在 wrapper 上 |
| 列表内容 | `components/ChatInput.tsx:669-696` | `SLASH_MENU_ITEMS`（native/shortcut）+ `slashCommands`（来自 `get_commands`），拍平成 `slashEntries` 供键盘走位 |
| 服务端来源 | `lib/rpc-manager.ts:1207-1237` | 扩展命令 `source:"extension"`、提示模板 `source:"prompt"`、技能 `name:"skill:<x>" source:"skill"` + `disableModelInvocation`（UI 显示为 `dormant`） |
| 选中结果 | `components/ChatInput.tsx:880-892` | `runSlashEntry()` → **往输入框插入文本** `/skill:x` |
| 滚动 | `components/ChatInput.tsx:1777+` | `.slash-dropdown-scroll`（0.8.205） |
| 键盘 | `components/ChatInput.tsx:896-920` | `↓/↑/Home/End/Enter/Escape`（0.8.206），**没有过滤** |

**缺口就一条：列表不可缩小。** 装了 40 个技能时，用户在一个 44 行的静态列表里滚动 —— 0.8.205/0.8.206 只是让"滚得到、走得动"成立。

### 1.2 四家的斜杠 / 技能模型

| | 触发 | 选中后 | 过滤 | 来源可见 | 键盘归属 |
|---|---|---|---|---|---|
| **CodePilot** | 在输入框打 `/`，`handleInputChange` 驱动 | 非 immediate 命令变**徽章芯片**（`set_badge`），触发词从文本里摘走 | **有**（边打边过滤） | `Personal` / `Agents` | textarea 的 `handleKeyDown`，popover 纯展示 |
| **deepseek-harness** | 插件注册的命令 | 调 **handler**，写 `command/run` 会话事件 | 有 | 插件身份 | 客户端 |
| **hello-halo** | 运行时 `dispatch-inbound` | 每轮按 `capability-policy` 给可见技能 | — | 能力集 | — |
| **wisp-science** | 原生 UI | 技能包按项目分发 | — | 项目 | — |

证据：

- `CodePilot/src/components/chat/SlashCommandPopover.tsx`（147 行，纯展示；`agent_skill` / `slash_command` / `builtIn` 三组；活动行 `itemRef` 上挂 `scrollIntoView({block:'nearest'})`）
- `CodePilot/src/lib/message-input-logic.ts:125` `resolveItemSelection()` —— `builtIn && immediate` → 立即执行；`popoverMode === 'skill'` → `{ action:'set_badge', badge:{...} }` 且 `newInputValue = before + after`（把触发词摘掉）
- `CodePilot/src/components/chat/MessageInput.tsx:415` `useCommandBadge()`（徽章增删/顺序）
- `CodePilot/src/types/index.ts:170` `type SkillKind = 'agent_skill' | 'slash_command' | 'sdk_command' | 'codepilot_command'`
- `deepseek-harness/packages/interaction/commands/src/index.ts:41-100` `CommandInvocation{ commandId, agent, rawInput, attachments, signal }`（:41）、`CommandDefinition{ name, description, input, handler, recordInput }`（:61）

**结论：最接近我们的是 CodePilot**（同一个 Next + 同一个"命令与 skill 混排"的菜单）；**最值得学的是它的两条 UX（过滤 + 徽章）**，架构上最值得记的是 deepseek 的 handler registry。

### 1.3 我们没有任何调度基础设施

```
grep -rliE "\bcron\b|scheduled.?task|定时任务" app/ lib/ components/   # 0 命中
```

`bin/pi-web.js` 只有进程看护（`AUTO_RESTART_*`），`lib/running-session-feed.ts` / `session-index-watch.ts` 是**文件监听**，不是排期。

### 1.4 四家的调度设计

| | 语法 | 结果落在哪 | 可靠性 | 创建入口 |
|---|---|---|---|---|
| **CodePilot** | `cron` / `interval` / `once`；`kind: reminder \| ai_task` | 首次运行即绑 `session_id` | 10s 轮询 + 行锁 + 启动补跑 + `running` 僵尸回收 + 退避 30s/1m/5m/15m + 10 次自动禁用 + 周期任务 7 天过期 | **list-only**，创建走 `codepilot_schedule_task` 工具 |
| **hello-halo** | `{afterMinutes, at, every, cron}` 四选一 | **回到原会话**成为新一轮 | "作业本身即提醒，无第二份存储"，重启靠调度器自愈；20/会话、100/app、最小 5 分钟、最长 366 天、消息 ≤2000 字 | 会话内让数字人自己设 |
| **wisp-science** | **只有 interval** | 会话内，可 `replace_previous_turn` | `next_slot_after(anchor, interval, now)` 锚点算槽（不随轮询漂移）；漏槽**折叠成一次**；进程内、无守护；最小 5 分钟 | `/timer 1h prompt` |
| **deepseek-harness** | 严格 5 字段 **cron + RRULE**（400 年搜索域、Temporal、时区） | 每任务一个右侧 tab（`scheduleTask`，按 `Session+ScheduleId` 寻址） | `DeliveryHistory`、`NewSessionLimit`、`editor-timing` | 独立「自动化任务」页 + 会话内创建卡 |

证据：`CodePilot/src/lib/task-scheduler.ts:1-30`（轮询/退避/自动禁用常量）、`CodePilot/src/components/settings/TasksSection.tsx:1-40`（list-only 的由来与 `schedule_task` 工具）、`hello-halo/src/main/apps/runtime/reminders/index.ts:1-70`（上限与"作业即提醒"）、`wisp-science/crates/wisp-store/src/schedules.rs:1-30`（`next_slot_after` 与 catch-up 注释）、`wisp-science/crates/wisp-dto/src/automation.rs:10-40`（`/timer` 语法）、`deepseek-harness/packages/util/time/src/cron.ts:1-10`、`packages/client/ui-schedule/src/client/definition.ts:1-40`。

### 1.5 工作台状态的两种形态

- **CodePilot**：`panels/DashboardPanel.tsx` = 固定 tab 里的 widget 网格（每格有 `dataSource: file|mcp_tool|cli`、`dataContract`、`pinnedFrom{sessionId,messageId}`，见 `src/types/dashboard.ts`）；`/api/workspace/summary` 一次给齐 `{configured,name,heartbeatEnabled,lastHeartbeatDate,memoryCount,taskCount,fileHealth}`；`WorkspaceStatusCards.tsx` 的 `CheckInCard` 提供**心跳状态词表**（`running / skipped_empty / succeeded / blocked` + `nextRun` + `durationMs` + 投递状态与次数 + **Run now**）；`NavRail.tsx` 底部是**一个状态点** + tooltip。
- **hello-halo**：`renderer/components/team/workbench/TaskSidebar.tsx` —— 任务按**"谁需要动作"分组**：`Needs my decision / Involving me / Started by me / Other tasks / IM conversations / Automated tasks`，带计数、搜索、`All / In progress / Completed`，以及 "Waiting for <owner>'s decision"。

我们侧栏的真实顺序：`header（AnnoVibe + New Chat + 搜索，SessionSidebar.tsx:962-1046）` → `SidebarProjectSwitcher`（`:1056`）→ `Projects` 段头（`:1077`）→ 会话列表。**状态条的位置只能在 switcher 之后、`Projects` 段头之前**（状态要属于当前项目）。

---

## 2 裁决表

| # | 事项 | 裁决 | 理由 |
|---|---|---|---|
| D1 | 斜杠过滤放在**菜单内的输入框**，而不是"在 textarea 打 `/` 就弹菜单" | **采纳** | textarea 侧的 `/` 触发要与 shell 模式 `!`、`@` 菜单、prompt-history 上下键三方划边界（`atQueryKeyRefRef` 那条坑就是这类边界）；菜单内输入框把风险关在一个组件里，体验等价 |
| D2 | 过滤逻辑放纯模块 `lib/slash-menu-filter.ts` | **采纳** | `npm test` 能覆盖；ChatInput 只剩渲染 |
| D3 | 定时任务的循环**进程内** `setInterval`，不引系统守护 | **采纳**（wisp / CodePilot 同款） | 我们是 `next start` 的单进程 + `bin/pi-web.js` 看护；系统 cron 会绕开 auth 与配置 |
| D4 | 存储用**独立文件** `~/.pi/agent/automations.json`，不进 `annovibe-settings.json` | **采纳** | `writeAnnoVibeSettings()` 是 read-modify-write 全量写；任务表进来会被任何一次设置保存牵连。且任务表需要 `0600` + 原子写 |
| D5 | 任务结果落在**专属会话**，默认 `replace_previous_turn`（覆盖上一轮，不堆积） | **采纳**（待 B 阶段确认 UI 说法） | 24 次/天的任务否则会把侧栏塞满；与我们的 fork/branch 语义不冲突（任务会话是独立文件） |
| D6 | 创建入口只放**工具**（模型调用），UI 只读 + 运行/暂停/删除 | **采纳** | 与 IM/extension 的"协议不是展示文本"同源；也避免两套创建逻辑漂移 |
| D7 | 时间语法先做 `interval` + `daily(HH:MM)`，**不做 cron/RRULE** | **采纳** | 我们还没有第一个定时任务；RRULE 的复杂度（时区、DST、400 年搜索域）与收益不成比例 |
| D8 | 命令注册表（handler + `command/run` 事件） | **延后**，只写进 §7 | 需要动 SDK 调用语义；当前收益最低 |
| D9 | 生成式 widget 工作台（CodePilot 的 DashboardPanel 那种"把消息钉成卡片"） | **延后** | 依赖 D 阶段之外的一整套数据契约与安全边界（widget 会拿 `dataSource` 去读文件/跑 CLI） |
| D10 | 状态条**不得**接入现有会话轮询 / SSE 瞬态事件 | **采纳（硬约束）** | 0.8.142 的请求风暴（3600+ 请求/秒级）与 `subagent_activity` ~1/s 的瞬态通道是两处现成的反面教材 |

---

## 3 工作包 A：斜杠菜单打字过滤（0.1 级，先做）

**目标**：在菜单里打几个字就能把 44 行缩到 3 行；`↑↓` 仍走过滤后的列表；`Enter` 仍插入。

### A1 纯函数 + 测试

**文件**
- 新建 `lib/slash-menu-filter.ts`
- 新建 `lib/slash-menu-filter.test.mjs`

**契约**

```ts
export interface SlashFilterable {
  command: string;      // "/skill:gzh-design"
  label: string;        // "/skill:gzh-design"
  description?: string;
  source?: "skill" | "prompt" | "extension" | string;
  dormant?: boolean;
}

/** 空查询返回原数组（保持分节顺序）。排序：名字前缀 > 名字子串 > 描述子串；同分保持原序。 */
export function filterSlashEntries<T extends SlashFilterable>(items: readonly T[], query: string): T[];
/** 供 UI 显示空态：查询非空但结果为 0。 */
export function isSlashQueryEmpty(query: string): boolean;
```

规则（写进测试名）：
1. 空/空白 query → 原样返回（同一引用或等长，二选一，测里钉住等长）
2. `gzh` → 命中 `/skill:gzh-design`（名字子串）
3. `skill:` 前缀 → 名字前缀优先于只在描述里命中的项
4. 大小写不敏感；`/` 开头的查询去掉前导 `/` 再匹配（用户会照抄命令）
5. 中文描述命中（`排版` → gzh-design），因为技能描述大多是中文
6. 无命中 → `[]`，`isSlashQueryEmpty(query) === true`
7. 不改变输入数组（不得 `sort` 原地）

**步骤**
1. 写 `lib/slash-menu-filter.test.mjs`（7 条，`import { filterSlashEntries } from "./slash-menu-filter.ts"` —— 本仓库 `.mjs` 测试必须带 `.ts` 扩展名，见 `lib/api-auth.test.mjs` 顶部的说明）
2. `node --test lib/slash-menu-filter.test.mjs` → **红**（模块不存在）
3. 实现 `lib/slash-menu-filter.ts`
4. 同上命令 → **绿**
5. `node_modules/.bin/tsc --noEmit && npm run lint`
6. 提交：`feat(slash): 纯函数过滤 + 7 条断言`

### A2 菜单内输入框

**文件**：`components/ChatInput.tsx`（`:1695-1790` 区域）

- 新增 `slashQuery` state；打开菜单时清空（与 `setSlashActiveIndex(-1)` 同处，`:1702`）
- 输入框放在 `Commands` 标题之上，`autoFocus`，`role="searchbox"`，`aria-label="过滤命令"`
- `.slash-dropdown-scroll` 内渲染 `filterSlashEntries(slashEntries, slashQuery)`；**三处分节的映射也要按过滤结果切分**（`nativeSlashItems` 等三组都过滤后，`data-slash-index` 必须重排为 0..n-1）
- 空态：`<div className="slash-empty">无匹配命令</div>`

**陷阱**（写进注释）：`slashEntries` 与三处分节的 offset（`slashOffsetShortcut` / `slashOffsetDynamic`）目前在 `:697-698` 用长度算；过滤后必须改成"按过滤后的数组重算"，否则 `data-slash-index` 与 `slashEntries[slashActiveIndex]` 会错位 —— 这正是 Fork/Continue 那类"entryIds 对齐"错误的手前端版本。

### A3 键盘与过滤输入框协同

- 输入框的 `onKeyDown` 复用 `handleSlashKeyDown`（`:896`），额外：`Escape` 有 query 时先清 query（第二次才关菜单），`Backspace` 到空时把焦点还给触发按钮
- `Enter` 命中当前高亮项；无高亮时 `Enter` 关闭（保持 0.8.206 的语义）

### A4 文档与门禁

- `scripts/ui-smoke.mjs` 新增 1 条：`slash filter narrows the list and Enter inserts the filtered row`
  - 打开菜单 → 在过滤框打 `gzh` → 断言 `[data-slash-index]` 行数 < 原来的行数、且每行文本包含 `gzh` → `Enter` → 输入框值以 `/skill:gzh-design` 开头 → `fill("")` 复原
  - `expectedChecks` 80 → 81，`--many` 83 → 84
- `docs/prompts/00-context-primer.md`、`docs/NEXT-SESSION-HANDOFF.md`、`AGENTS.md` 的门禁数字同一 commit 更新
- `AGENTS.md` 的 `Event reducer` 段附近补一句不变量：**"斜杠菜单的行索引必须由过滤后的数组重算；`data-slash-index` 与 `slashEntries` 任何时候同序"**

### A5 验收

- 44 行 → 打 `gzh` 剩 1 行；打 `skill` 剩 40 行；打 `zzz` 显示空态
- `↑↓` 在过滤后的 3 行里循环，`Enter` 插入正确的那一条
- `Escape`：先清查询、再关菜单、焦点回触发按钮
- 键盘走位（0.8.206 的两条 smoke 断言）仍绿

---

## 4 工作包 B：工作台状态条（只读，0.1 级）

**目标**：在 project switcher 与 `Projects` 段头之间放一条可折叠状态，**先只用我们已有的数据**，自动化的部分在 C 落地后自然点亮。

### B1 契约（纯模块）

**文件**：新建 `lib/workbench-status.ts` + `lib/workbench-status.test.mjs`

```ts
export type WorkbenchTone = "ok" | "warn" | "muted";
export interface WorkbenchLine {
  id: "automation" | "runtime" | "environment";
  label: string;
  value: string;          // 已格式化，UI 不再拼字符串
  tone: WorkbenchTone;
  detail?: string;        // 悬停/展开时的单行补充
}
/** 输入全部来自调用方（不读盘、不碰网络），便于单测。 */
export function summarizeWorkbenchStatus(input: {
  automation: { total: number; nextRunAt: string | null; lastStatus: "ok" | "failed" | "running" | null } | null;
  runtime: { agentRunning: boolean; queued: number; subagents: number; contextPercent: number | null };
  environment: { projectTrusted: boolean | null; modelCredentialMissing: boolean; updateAvailable: boolean };
}): WorkbenchLine[];
```

规则：`automation === null` → 不产出该行（而不是产出"0 个任务"）；`tone` 只在真异常时 `warn`（未信任项目 / 缺凭据 / 上次失败），**不要用 warn 表示"信息为空"**（`describeCeilingHint()` 的教训：状态词表不能自说自话）。

### B2 UI

**文件**
- 新建 `components/WorkbenchStatusStrip.tsx`（纯展示，props 进、回调出）
- 改 `components/SessionSidebar.tsx`：插在 `:1056` 的 `SidebarProjectSwitcher` 之后、`:1075` 的 `Projects` 段头之前
- 改 `components/AppShell.tsx`：把已有的 `contextUsage` / `sessionStats` / 项目信任 / `versionStatus` 传下来

形态：
- 折叠态 = 一行：`● 空闲 · 2 个后台任务 · 上下文 42%`（`data-workbench-strip` 供 smoke 定位）
- 展开态 = 三行（automation / runtime / environment），每行可点 → 跳到对应设置页
- 折叠状态存 localStorage（键 `annovibe:workbench-strip-collapsed`），与 `workspace-memory.ts` 同风格

### B3 数据来源（本阶段零新轮询）

| 行 | 来源 | 请求 |
|---|---|---|
| runtime | AppShell 已有：`contextUsage`、`pendingMessageCount`（`get_state`）、`activeSubagentCount` | **0 次新请求** |
| environment | 已有：`/api/project-trust`、`/api/version`（`updateStatus`）、`/api/models` 的 `modelError` | 复用现有，不新增 |
| automation | C 阶段前恒为 `null` | 0 次 |

**硬约束（D10）**：状态条**不得**出现在会话列表的刷新链路里。C 阶段引入自动化数据时，轮询必须满足：单飞（in-flight 只有一份）、失败即停、只在侧栏可见时跑 —— 直接照 `lib/subagent-status-poll.ts` 的语义抄，并在文件头注释指向它。

### B4 门禁

- `lib/workbench-status.test.mjs`：6 条（空自动化不产行 / 上次失败→warn / 未信任→warn / 缺凭据→warn / 上下文百分比格式化 / 三条顺序固定）
- `scripts/ui-smoke.mjs` 新增 1 条：`workbench strip renders and is collapsed by default`（存在 + `data-workbench-strip` 文本含"空闲"或当前状态 + 展开后出现三行）。`expectedChecks` 81 → 82（若 A 已合入）
- 反向断言（重要）：**折叠态下 30 秒内不得有新的 `/api/workbench` 请求**（用 `page.on("request")` 计数，参照 subagent 抽屉那条"关闭时零请求"）

### B5 验收

- 侧栏出现一行状态；展开/折叠有持久化
- 切换项目时状态跟着变（因为数据随选中会话/项目走）
- `smoke:ui` 全绿；无新请求泄漏

---

## 5 工作包 C：定时任务内核（1–2 级，本计划的重点）

**目标**：能创建（先用手改 JSON）、按时触发、幂等、失败可见、不烧额度。

### C1 数据模型

**文件**：新建 `lib/automation-store.ts`、`lib/automation-store.test.mjs`

```jsonc
// ~/.pi/agent/automations.json  (0600，writeFileAtomicSync 写)
{
  "version": 1,
  "tasks": [{
    "id": "01a1…",                       // crypto.randomUUID()
    "name": "每日进展汇总",
    "cwd": "/abs/project",
    "prompt": "把昨天的提交与失败用例汇总成三段",
    "schedule": { "type": "daily", "hour": 9, "minute": 0 },   // 或 { "type": "interval", "minutes": 60 }
    "enabled": true,
    "sessionId": null,                    // 首次运行后写入，此后固定
    "nextRunAt": "2026-11-11T01:00:00.000Z",
    "lastRunAt": null,
    "lastStatus": null,                   // ok | failed | running | skipped
    "lastError": null,
    "consecutiveFailures": 0,
    "createdAt": "…", "updatedAt": "…",
    "recentRuns": []                      // 上限 20 条 { at, status, durationMs, error?, sessionId }
  }]
}
```

**硬规则**（每条一个断言）：
1. 文件不存在 → `{version:1, tasks:[]}`；**损坏 → 抛错并拒绝写回**（`models-config` 的教训：解析失败时不覆盖用户文件）
2. 写盘走 `writeFileAtomicSync(path, json, 0o600)`（`lib/atomic-file.ts:13`；`writeFileSync({mode})` 会被 umask 吃掉的坑见 AGENTS）
3. `recentRuns` 超 20 条截断最旧
4. `nextRunAt` 由 `nextSlotAfter(anchor, schedule, now)` 算：**daily 按锚点的小时:分钟**，不是"now + 24h"（否则每次轮询都漂移 —— wisp 的 `next_slot_after` 正是这个理由）
5. 时间计算全部在 `lib/automation-schedule.ts`（纯函数），store 只做存取

### C2 排期纯函数

**文件**：新建 `lib/automation-schedule.ts` + `lib/automation-schedule.test.mjs`

```ts
export type Schedule = { type: "interval"; minutes: number } | { type: "daily"; hour: number; minute: number };
export function nextSlotAfter(schedule: Schedule, anchorMs: number, nowMs: number): number;
/** 漏了 N 个槽只补一次：返回“应当立刻跑吗”+“跑完后的 nextRunAt”。 */
export function planCatchUp(schedule: Schedule, anchorMs: number, nowMs: number): { due: boolean; nextRunAt: number };
export const BACKOFF_MS = [30_000, 60_000, 300_000, 900_000];
export function backoffFor(consecutiveFailures: number): number;
export const MAX_CONSECUTIVE_FAILURES = 10;
export const MIN_INTERVAL_MINUTES = 5;      // “比这更密就是监控”
export const MAX_RECENT_RUNS = 20;
```

测试（8 条）：interval 不漂移（锚点 + k×interval，跳过 now 之前的所有槽）/ daily 跨夏令时用本地时区 / 漏 5 个槽只 `due:true` 一次且 `nextRunAt` 指向下一个未来槽 / `MIN_INTERVAL_MINUTES` 拒绝 1 分钟 / backoff 表 / 连续失败 10 次后 `backoffFor` 保持最大值 / 非法 hour/minute 拒绝 / 时间戳全部 ISO-8601 UTC。

### C3 runner

**文件**：新建 `lib/automation-runner.ts` + `lib/automation-runner.test.mjs`（只测可测的部分：claim 决策、恢复决策）

```
ensureAutomationRunner()
  ├─ 跳过：process.env.NEXT_PHASE === "phase-production-build"   // route 模块在 build 期会被求值
  ├─ globalThis.__piAutomationRunner 单例（与 __piSessions 同款；模块级 Map 撑不过 HMR）
  ├─ setInterval(tick, 15_000).unref()
  └─ 首次 tick 前先跑 recoverInterrupted() 与 catchUpOnce()
```

每个 tick：
1. 读 store（带 1s 内缓存，避免每 15s 解析 JSON 一次）
2. `claimDueTask(task)`：**同步** read-modify-write —— 把 `lastStatus` 置 `running` 并写 `runId`，写盘成功才返回 true（Node 单线程 ⇒ 同进程内 poll 与"立即运行"不会双发；跨进程无互斥，记为债 §C9）
3. 执行：`startRpcSession({ cwd, sessionId: task.sessionId ?? undefined })` → 若无会话用 `POST /api/agent/new` 的**同样内进程路径**创建（`deferPrompt: true`），把新 id 写回 `task.sessionId`
4. 发 prompt，**等待 settle**：优先 `agent_settled` 事件；退路 `agent.waitForIdle?.()`；总预算 10 分钟
5. 结束：写 `lastStatus/lastError/durationMs/recentRuns`，`nextRunAt = nextSlotAfter(...)`，失败则 `backoffFor()`
6. **销毁 wrapper**：`destroy()`（既省内存，也避免 idle timer 与 runner 抢一个会话）

**幂等/自愈**（每条一个断言）：
- `recoverInterrupted()`：启动时把 `lastStatus === "running"` 且 `lastRunAt` 早于 30 分钟前的任务标 `failed` + `lastError: "interrupted"`（CodePilot 的 stale-running 回收）
- `catchUpOnce()`：启动时每个任务最多补跑一次（`planCatchUp`），并在 `recentRuns` 里标 `catchUp: true`
- 未 `enabled` 的任务永不 claim
- `cwd` 不存在的任务 → `failed` + 不重试直到被编辑（避免 10 次退避后自动禁用却不知道为什么）

### C4 路由（全部 `session` 类，不动 `api-auth`）

| 路由 | 方法 | 语义 |
|---|---|---|
| `app/api/automations/route.ts` | GET | 列表（**不含** prompt 正文外的敏感字段；prompt 原样返回，它是用户自己写的） |
| `app/api/automations/[id]/route.ts` | PATCH | `{enabled}` / `{name}`；改 `schedule` 时重算 `nextRunAt` |
| 同上 | DELETE | 删除；**不删**它绑定的会话文件（会话是用户的） |
| `app/api/automations/[id]/run/route.ts` | POST | 立即运行；已在跑 → `409 ALREADY_RUNNING` |
| `app/api/workbench/status/route.ts` | GET | 状态条聚合（5s 内存缓存；不含 prompt 正文） |

**安全义务**（AGENTS「Adding or reclassifying a path is a security change」）：
- 这四个路径都落在默认的 `session` 类（`lib/api-auth.ts:72-79` 的兜底），**不得**加进 `PUBLIC_PATHS`
- 同一 commit 补 `lib/api-auth.test.mjs` 断言：四个路径 `classifyApiPath === "session"`（防止日后被顺手放宽）
- `scripts/api-smoke.mjs` 补：无 cookie 401、有 cookie 200、`run` 在运行中返回 409
- 错误一律 `apiErrorResponse(error, { context })`（`lib/api-error.ts`），不 `String(error)`

### C5 状态条点亮（B 的自动化行）

- `/api/workbench/status` 返回 `automation: { total, nextRunAt, lastStatus } | null`
- UI 轮询：侧栏可见 + 折叠/展开任一状态都允许，但**必须**：单飞、失败即停、`document.hidden` 时暂停（照 `lib/subagent-status-poll.ts`）
- tone 规则：`lastStatus === "failed"` → warn；否则 muted/ok

### C6 门禁汇总

| 门 | 新增 |
|---|---|
| `npm test` | `automation-schedule`（8）+ `automation-store`（5）+ `automation-runner`（4）+ `workbench-status`（6）+ `api-auth`（4 条分类断言）= **+27** |
| `npm run test:api` | +4（401 / 200 / 409 / 分类） |
| `npm run smoke:ui` | +2（状态条、自动化行展开） |

数字变更要同步 `AGENTS.md`、`docs/prompts/00-context-primer.md`、`docs/NEXT-SESSION-HANDOFF.md`（AGENTS 的硬规矩）。

### C7 验收

- 手写一个 `interval: 5` 的任务 → 15s 内首次 claim、5 分钟内第二次触发、`recentRuns` 两条
- 把 `prompt` 改成必失败的内容 → 连跑 10 次后 `enabled` 自动变 false 且 `lastError` 可读
- `kill -9` 服务器在 `running` 中途 → 重启后该行变 `failed: interrupted`，且不会双跑
- 关掉服务器 3 小时再开 → 每个任务**只补跑一次**（`catchUp: true`），`nextRunAt` 指向下一个未来槽
- 状态条显示 `下一个 09:00 · 上次 ✅`

### C8 明确的"不做"（本阶段）

- 不做 cron/RRULE（D7）
- 不做"任务链/依赖"、不做重试策略编排
- 不做跨进程互斥（单进程假设；写进 `docs/tech-debt.md`）
- 不做 UI 创建向导（D6：创建交给工具）

### C9 新债（写完同日加进 `docs/tech-debt.md`）

**`automations.json` 的跨进程写者**（现状 / 触发条件 / 验收 / 出处）：两个 `annovibe` 实例共用同一个 `PI_CODING_AGENT_DIR` 时，双方 runner 都会 claim 同一个任务。触发条件：有人真的并行跑两个实例。验收：文件锁或 `pid` 归属。出处：本节。

---

## 6 工作包 D：技能徽章（1 级）

**目标**：从菜单选中的技能变成 composer 上方的**芯片**，发送时展开为 `/skill:x` 文本 —— 用户不必手打、也不会误删半截。

**为什么这样切**：pi 的会话协议只吃文本。徽章是**客户端表示**，`onSend` 时展开，服务端零改动。结构化技能调用要等 SDK 支持（D8/§7）。

### D1 纯函数

**文件**：新建 `lib/composer-skills.ts` + `lib/composer-skills.test.mjs`

```ts
export interface ComposerSkill { command: string; label: string; source?: string }
/** 去重（同 command 只留一条，保持插入顺序）。 */
export function addComposerSkill(list: readonly ComposerSkill[], skill: ComposerSkill): ComposerSkill[];
export function removeComposerSkill(list: readonly ComposerSkill[], command: string): ComposerSkill[];
/** 发送时合成：技能按插入顺序前置，原文另起一段。空文本时只输出技能。 */
export function buildPromptWithSkills(text: string, skills: readonly ComposerSkill[]): string;
```

测试 6 条（去重 / 保持顺序 / 前缀与空文本 / 首尾空白 / 不做二次转义 / 无技能时原样返回）。

### D2 ChatInput

- 新增 `attachedSkills` state（与 `attachedImages` / `attachedDocs` 同层）
- `runSlashEntry(command)`：当命令是 `skill:` 前缀时**加芯片**而不是插入文本；其余命令维持插入文本（这样 `/compact` 这类仍然直白可见）
- 芯片行渲染在 textarea 上方，每枚带 `×`
- `onSend(message, images, documents, skills?)` —— 扩展签名（第 4 个参数可选，向后兼容 `ChatWindow` 的所有现有调用）

### D3 发送链路

- `components/ChatWindow.tsx:529 handleSendWithFileContext` → `sendOriginal(finalMessage, images, documents, skills)`（把 `buildPromptWithSkills` 的结果作为 message 传下去更简单：**在 ChatInput 内合成**，`onSend` 只多传一个 `skills` 数组给分析/恢复用）
- 失败恢复：`useAgentSession` 的 prompt 恢复分支要把 `attachedSkills` 一起还给 composer（与图片同一处，AGENTS「Prompt recovery」那条）
- 草稿：**不持久化**技能（与附件一致），`lib/draft-store.ts` 不动

### D4 门禁

- `lib/composer-skills.test.mjs` 6 条
- `scripts/ui-smoke.mjs` +1：`skill picked from the slash menu becomes a chip, not text`
  - 打开菜单 → 过滤 `gzh` → Enter → 断言 `[data-composer-skill]` 存在、textarea 值为空（或只有原有文本）→ 发送 → 抓 `POST /api/agent/<id>` 的 body，断言 `message` 里含 `/skill:gzh-design`

### D5 验收

- 选两个技能 → 两枚芯片；重复选同一个 → 仍一枚
- 发送后消息正文含两个技能标记，聊天记录可读
- 发送失败 → 文本与芯片都回到 composer

---

## 7 不做清单（YAGNI，含理由）

| 想做的 | 为什么现在不做 |
|---|---|
| cron / RRULE 时间语法 | 还没有第一个定时任务；时区 + DST + 搜索域的复杂度不属于第一阶段（deepseek 那套是给"每月第二个周一"准备的） |
| 命令注册表（`CommandDefinition{handler}` + `command/run` 事件） | 要动 SDK 的调用与事件语义；当前收益低于 A/B/C |
| 生成式 widget 工作台（把聊天消息钉成卡片，卡片自己带 `dataSource`） | 卡片会去读文件 / 跑 CLI / 调 MCP，等于给 UI 开了一条数据通道，需要一整套边界（谁能钉、钉下来的代码归谁审核）；我们的 `show-widget` 已经是"对话内的安全渲染"，把它升级成"持久的取数器"是另一个项目 |
| 多 agent 团队工作台（hello-halo 的 `workbench` + `TaskSidebar` 分组） | 我们的协作单元是子 agent，已有面板；"谁需要我决策"这套分组要等任务表存在之后才有意义 |
| 在输入框打 `/` 自动弹菜单 | D1：与 `!`、`@`、prompt-history 三方边界纠缠，收益与菜单内过滤重合 |

---

## 8 开工前必须先实测的 5 件事

1. **runner 里的会话创建**：`startRpcSession()` 在 route 之外的调用是否安全（锁 `__piStartLocks`、idle 10min 是否会与我们 `destroy()` 抢）。
2. **等 settle 的正确姿势**：`agent_settled` 事件 vs `agent.waitForIdle()`，在 runner 里哪个真的会 resolve；`prompt_done` 是不是更可靠。用临时脚本在 `/tmp` 的 agent dir 上实测一次。
3. **build 期求值**：`next build` 会不会执行到 runner 模块。加一行 `process.env.NEXT_PHASE` 断言，用 `npm run build` 在**克隆**里验证（AGENTS：不要在开发树里 build）。
4. **两份文件的写盘互不干扰**：`writeAnnoVibeSettings()` 是 read-modify-write；实测一次"保存设置"之后 `automations.json` 的字节不变。
5. **状态条的请求节奏**：在本机那个长命实例（30141）上量一次开/关侧栏 60 秒内的请求数，确认没有回归到 0.8.142 那种风暴。

> 这 5 条没实测之前，C 阶段不要动 `lib/rpc-manager.ts`。

---

## 9 门禁与文档义务（每个工作包都适用）

1. 每次提交前：`node_modules/.bin/tsc --noEmit`、`npm run lint`、`npm test`
2. 新增/变更 API 路径：同一 commit 补 `lib/api-auth.test.mjs` + `scripts/api-smoke.mjs`
3. 断言数变化：同一 commit 改 `AGENTS.md`、`docs/prompts/00-context-primer.md`、`docs/NEXT-SESSION-HANDOFF.md`
4. 浏览器可见的改动：`npm run smoke:ui`（**在克隆里 build**，本机有在服务的实例）
5. 每个工作包单独一个 patch 版本 + `CHANGELOG` 条目 + annotated tag（`annovibe-release` skill）
6. 新债写进 `docs/tech-debt.md`（`现状 / 触发条件 / 验收 / 出处` 四段式）

---

## 10 风险与陷阱（每条都对应本仓库发生过的事）

| 风险 | 对应历史 | 处置 |
|---|---|---|
| 状态条把请求打成风暴 | 0.8.141/142：选中会话触发 3600+ `get_tools`/`get_commands` | 单飞 + 失败即停 + `document.hidden` 暂停；回调 identity 稳定（`hooks/useBashLive.ts` 的 ref 范式） |
| 瞬态事件喂状态 | `subagent_activity` ~1/s 不进 replay ring；`subagent-streaming-guards.test.mjs` | 状态条只走自己的低频轮询，不订阅 SSE |
| runner 与浏览器抢一个会话 | `session_detached` / wrapper 生命周期 | 任务会话专用；跑完 `destroy()`；不与浏览器共用会话 id |
| 写盘把用户文件吃掉 | `models.json` 损坏保护、`writeFileSync({mode})` 被 umask 吃掉 | 原子写 + 0600 + 解析失败拒绝写回 |
| 会话文件被全量重写 | `session-reparent.ts` 的教训 | runner 只 `startRpcSession` + `send`，**不碰** `.jsonl` |
| 时间漂移 | wisp 的 `next_slot_after` | 槽位从锚点算，不从 `now` 算 |
| 一个坏任务烧掉一天的额度 | CodePilot 的 10 次自动禁用 | 退避表 + 自动禁用 + `lastError` 可读 |
| 在 build 期起定时器 | CodePilot 的 `NEXT_PHASE` 判断 | 同款判断 + 克隆里实测 |
| 改了 API 的凭据类 | ADR-0004 / ADR-0005 | 新路径一律落 `session` 类，配断言 |

---

## 11 排期

| 包 | 内容 | 量级 | 依赖 | 可独立发版 |
|---|---|---|---|---|
| A | 斜杠过滤（纯函数 + 菜单内输入框 + 1 条 smoke） | 0.5 天 | — | ✅ |
| B | 状态条（壳 + 纯函数 + 现有数据三行） | 0.5 天 | — | ✅ |
| C | 调度器（store / schedule / runner / 4 路由 / 状态条点亮） | 1.5–2 天 | §8 的 5 项实测；B 的组件 | ✅ |
| D | 技能徽章（纯函数 + composer + 发送链） | 1 天 | A（从菜单选技能更顺）、C 不依赖 | ✅ |

顺序建议：**A → B → C → D**。A 独立且立刻见效；B 给出"状态"的位置之后，C 才有落点；D 放最后因为它动发送链路，风险最高、收益最持久。

---

## 12 附：四个对照实现的"读哪里"

| 主题 | 文件 |
|---|---|
| CodePilot 斜杠菜单（纯展示 + 分组 + 滚动） | `CodePilot/src/components/chat/SlashCommandPopover.tsx` |
| CodePilot 过滤与插入决策 | `CodePilot/src/hooks/useSlashCommands.ts`、`CodePilot/src/lib/message-input-logic.ts:125` |
| CodePilot 徽章 | `CodePilot/src/components/chat/MessageInput.tsx:415`、`SkillKind` 见 `src/types/index.ts:170` |
| CodePilot 调度器 | `CodePilot/src/lib/task-scheduler.ts`、`src/components/settings/TasksSection.tsx` |
| CodePilot 工作台 | `src/components/layout/panels/DashboardPanel.tsx`、`src/types/dashboard.ts`、`src/components/settings/WorkspaceStatusCards.tsx`、`src/components/layout/NavRail.tsx` |
| hello-halo 提醒 | `src/main/apps/runtime/reminders/{index,tool,delivery,view}.ts`、`sources/schedule-bridge.source.ts` |
| hello-halo 工作台侧栏 | `src/renderer/components/team/workbench/TaskSidebar.tsx` |
| wisp 调度 | `crates/wisp-store/src/schedules.rs`、`crates/wisp-dto/src/automation.rs`、`crates/wisp-app/src/mandates.rs` |
| deepseek 命令注册表 | `packages/interaction/commands/src/index.ts` |
| deepseek 时间引擎 | `packages/util/time/src/{cron,rrule,recurrence}.ts` |
| deepseek 调度 UI | `packages/client/ui-schedule/src/client/{definition,ScheduleTaskTab,DeliveryHistory}.tsx` |
