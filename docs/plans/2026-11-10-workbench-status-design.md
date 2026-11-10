# 工作台状态条：设计

> 日期：2026-11-10 · 基线：`0.8.206` · 状态：**设计稿（未开工）** · 关联：`docs/plans/2026-11-10-workbench-automation-plan.md` §4（工作包 B）
>
> 一句话：侧栏里加一条**一个人能一眼看完的当前状态**——不打开任何面板就知道"机器在忙什么、有没有东西坏了、下一步是什么"。它不是仪表盘，也不是任务列表。

---

## 1 为什么是"条"，不是"页"或"面板"

| 形态 | 谁这样做 | 为什么不适合我们（现在） |
|---|---|---|
| 独立页面 / 设置里的状态页 | CodePilot `WorkspaceStatusCards`（`src/components/settings/WorkspaceStatusCards.tsx`） | 要用户主动去看 = 只在已经怀疑出问题时才看得到，失去"提前发现"的作用 |
| 右侧 widget 网格（把聊天消息钉成卡片） | CodePilot `panels/DashboardPanel.tsx` + `src/types/dashboard.ts` | 每个卡片带 `dataSource: file \| mcp_tool \| cli`，等于给 UI 开一条取数通道，需要一整套审核边界；见 §12 |
| 左侧图标栏底部一个状态点 | CodePilot `layout/NavRail.tsx`（skip-permissions 的闪烁点 + tooltip） | 太省：只能表达"有一件事不对"，表达不了"在忙什么 / 下一个什么时候" |
| **侧栏里的一行摘要（可展开三行）** | **本设计** | 位置固定、成本固定、永远在视线里；展开才付请求与注意力 |

参照的"分组"思路来自 hello-halo 的 `renderer/components/team/workbench/TaskSidebar.tsx`：它把任务按**"谁需要动作"**分组（`Needs my decision / Involving me / Started by me / Other`）。我们不搬它的分组（我们的协作单元是子 agent，不是队友），但搬它的**优先级原则**：一条状态条上，**"需要你动手"的永远排在"只是信息"的前面**。

---

## 2 事实基线：我们手上已经有什么

| 数据 | 来源 | 现在的成本 | 新鲜度 |
|---|---|---|---|
| 当前会话是否在跑 / 排队消息数 / 上下文占用 / 子 agent 数量 / 扩展状态 | `get_state`（`lib/rpc-manager.ts:1004-1047`）+ `useAgentSession` 已有快照 | **已有请求**（选中会话时本就发） | 事件驱动 |
| 哪些会话正在跑（busy） | `GET /api/agent/running` → `getRunningRpcSessionIds()`（`lib/rpc-manager.ts:1902`） | 已有（SharedWorker 轮询，`lib/running-session-feed.ts`） | 秒级 |
| 项目信任 | `GET /api/project-trust` | 已有 | 变更时 |
| 可用更新 | `GET /api/version` → `updateStatus`（AppShell 已持有） | 已有 | 启动 + 周期 |
| 模型目录 / 凭据缺失 | `GET /api/models` 的 `modelError`（`code: MODEL_CATALOG_*`） | 已有 | 60s 缓存 |
| IM 网关状态 | `~/.pi/agent/im/gateway.json` + `im/gateway.lock`（`lib/im/paths.ts`、`lib/im/config.ts`） | **无**（今天 UI 不显示） | 需新端点 |
| 定时任务 | 尚不存在（见 `2026-11-10-automation-design.md`） | — | — |

**结论：三行里有两行今天就能填满，且不增加任何轮询。** 这正是本设计的第一个硬约束。

---

## 3 硬约束（每条都对应一次真实事故或一条既有不变量）

1. **不得进入会话轮询链路。** 0.8.141/142：选中会话触发 3600+ `get_tools`/`get_commands`（`AGENTS.md` "Hook callbacks must be identity-stable"）。状态条的数据必须走**自己的**低频通道。
2. **不得订阅 SSE 瞬态事件。** `subagent_activity` / `subagent_child_status` 是 ~1/s 的瞬态通道，故意不进 replay ring、不刷 `lastEventAtMs`（`AGENTS.md` "There is a third channel: transient events"）。把它们接进状态条等于给一条本就"轻"的通道加了一个常驻消费者。
3. **节奏控制器复用既有纪律。** `lib/subagent-status-poll.ts` 的六条（脏标记是发件闸门 / 失败不自动重试 / 有界复活 / 两条在飞不允许 / 代次作废 / 时钟可注入）是这块唯一被验证过的形态。新的 `lib/workbench-poll.ts` 要么复用它的时钟与控制逻辑，要么在文件头逐条说明为什么不复用。
4. **不抢 `New Chat` 的位置。** 标题栏右侧已有 New Chat 与搜索；状态条进标题栏会把两个主操作挤走。
5. **折叠态必须有信息量。** 一条只写"状态正常"的条纹是纯噪音 —— 折叠行只显示**异常**与**下一个事件**，没有异常时显示最有用的一件事实（例如"下一个任务 09:00"或"空闲"）。

---

## 4 词表（封闭集，服务端与客户端共用）

状态条只允许出现这三种色调，避免"每个功能各自发明一种红"：

```ts
export type WorkbenchTone = "ok" | "warn" | "muted";
```

| 行 id | 折叠行是否参与 | 数据为空时 | warn 的条件 | 点击去哪 |
|---|---|---|---|---|
| `automation` | 是（**优先**） | **整行不出现**（不是"0 个任务"） | `lastStatus === "failed"`，或 `nextRunAt` 已过期 > 2×interval | 自动化列表（C 阶段） |
| `runtime` | 是 | 无会话 → "未选择会话" | —（运行中不是警告，是信息） | 无（就地展示） |
| `environment` | 否（只在展开时出现） | 全部正常 → 整行不出现 | 项目未信任 / 缺模型凭据 / 上次运行失败已含在 automation | 对应设置页 |

**tone 的自律**（照 `subagentCeiling` 的"状态词不能自说自话"那条）：`warn` 只表示**需要人动手**。信息为空、未配置、未启用一律 `muted`。0.8.203 的教训是反过来的：`enforce` 但没注册成功曾被写成 `enforced`，等于把"失败"读成"约束生效"。

---

## 5 形态与信息层级

```
┌ 侧栏 ────────────────────────────┐
│  AnnoVibe            [+ New][🔍] │  ← header（不动）
│  ▸ project-switcher              │  ← 不动
├──────────────────────────────────┤
│  ● 下一个 09:00 · 空闲 · 上下文 41% │  ← 折叠行（data-workbench-strip）
├──────────────────────────────────┤
│  PROJECTS                    ⟳ + │
│  ...会话列表...                   │
└──────────────────────────────────┘
```

- **折叠行**：一个状态点 + 最多三个短语，按 `automation → runtime` 的顺序取，超宽截断（`text-overflow: ellipsis`）。
- **展开**（点击整行）：三行明细，每行 `label · value · 可选 detail`，行末可有 `→`（可点时才渲染箭头）。
- **空态**：三行全空时整条不渲染（未配置自动化 + 未选会话 + 环境全绿 → 侧栏干净）。
- **错误态**：数据拿不到时折叠行显示 `状态不可用`（`muted`），并把 `title` 设为上一次失败原因；**绝不**用 `warn` 表达"我拿不到数据"。
- **移动端**：侧栏是抽屉（`.sidebar-overlay-backdrop`）；抽屉里空间够，保持三行展开态，折叠持久化在桌面端才有意义。

无障碍：
- 容器 `role="status"`（**不是** `aria-live="assertive"`），只在 `runtime.agentRunning` 由 false→true 时播报一次。
- 可展开行 `aria-expanded`，展开区 `role="region"` + `aria-label`。
- 状态点补 `aria-hidden="true"`（语义在文本里，不让读屏念颜色）。

---

## 6 数据契约

### 6.1 纯函数（可单测，无 IO）

```ts
// lib/workbench-status.ts
export type WorkbenchTone = "ok" | "warn" | "muted";

export interface WorkbenchInput {
  automation: { total: number; nextRunAt: string | null; lastStatus: "ok" | "failed" | "running" | null; overdue: boolean } | null;
  runtime: { hasSession: boolean; agentRunning: boolean; queued: number; subagents: number; contextPercent: number | null };
  environment: { projectTrusted: boolean | null; modelCredentialMissing: boolean; updateAvailable: boolean; imGateway: "running" | "stopped" | "unknown" };
  now: number;   // 注入时钟：过期判断必须可测
}

export interface WorkbenchLine {
  id: "automation" | "runtime" | "environment";
  label: string;        // 已本地化
  value: string;        // 已格式化，UI 不再拼字符串
  tone: WorkbenchTone;
  detail?: string;
  href?: string;        // 有值才渲染箭头
}

/** 折叠行：按 automation → runtime 取，最多 3 个短语；全空返回 null（整条不渲染）。 */
export function summarizeCollapsed(input: WorkbenchInput): { text: string; tone: WorkbenchTone } | null;
/** 展开行：固定顺序，空数据行不出现。 */
export function summarizeExpanded(input: WorkbenchInput): WorkbenchLine[];
```

规则（每条一个断言）：
1. `automation === null` → 不产出 `automation` 行，折叠行也不含它
2. `lastStatus === "failed"` → `automation.tone = "warn"`，且折叠行**先说**它
3. `overdue === true` → `tone = "warn"`，文案为 `上次 09:00 未触发`
4. `runtime.hasSession === false` → `runtime.value = "未选择会话"`，`tone = "muted"`
5. `contextPercent === null` → 该短语省略（不是 `0%`）
6. `environment` 全绿 → 不产出该行
7. 三行顺序恒为 `automation, runtime, environment`
8. 折叠行全空 → `null`

### 6.2 HTTP

`GET /api/workbench/status`（新增，**`session` 类**，不进 `PUBLIC_PATHS`）

```jsonc
{
  "automation": { "total": 3, "nextRunAt": "2026-11-11T01:00:00.000Z", "lastStatus": "ok", "overdue": false } | null,
  "environment": { "projectTrusted": true, "modelCredentialMissing": false, "imGateway": "running" },
  "generatedAt": "2026-11-10T16:00:00.000Z"
}
```

- **不返回**：任务名、prompt、任务 cwd、会话 id、任何路径（除了环境行需要的布尔量）。状态条不需要它们，而 `~/.pi/agent` 是"这个应用可读但没有脱敏出口"的目录（`lib/subagent-audit.ts` 已把这条写死过一次）。
- `runtime` **不进这个端点**：它已经在客户端内存里（`useAgentSession` 的 `get_state` 快照）。多一次请求只为搬一次已经有的事实，是纯负担。
- 5s 进程内缓存（`lib/models-cache.ts` 的 60s 缓存在同一条思路上的更严格版本），因为同一台机器可能有多个标签页。
- 无 cookie → 401（由 `proxy.ts` + `classifyApiPath` 兜底）；本端点**不做**自己的授权判断（不许在路由里发明第二套边界）。

---

## 7 节奏与预算

| 场景 | 请求 | 说明 |
|---|---|---|
| 折叠 + 无自动化任务 | **0** | `automation === null` 时完全不轮询，状态条纯静态（runtime 来内存） |
| 折叠 + 有自动化任务 | 1 次 / 30s | 只为看"下一个 / 上次" |
| 展开 | 1 次 / 10s | 与 `subagent` 面板同量级 |
| `document.hidden` | 0 | `visibilitychange` 暂停；回到前台先补一次 |
| 连续失败 | **停止**（`suspended`） | 不自动重试；折叠行显示"状态不可用"，`title` 给原因；手动刷新（点击）复活一次 |
| 切换项目 | 立刻一次（代次自增） | 迟到的旧应答必须丢弃（`deactivate()` 语义） |

量的口径：**60 秒内 ≤ 6 个请求**（展开态上限），`smoke:ui` 断言折叠态 30 秒内 **0** 个请求 —— 这条反向断言比正向的更重要。

---

## 8 状态判定：谁是"runtime"的真相

`runtime` 有三个来源，优先级从高到低：

1. **当前选中会话的 `get_state` 快照**（`isStreaming`、`pendingMessageCount`、`queuedMessages`、`contextUsage`、`subagentRuns` 长度）→ 有会话时用它
2. **`/api/agent/running`** 的 `runningSessionIds`（`getRunningRpcSessionIds()` 只收 **busy** 的 wrapper）→ 无选中会话时，用"别的会话在跑"表达为 `2 个会话在运行`
3. 都没有 → `空闲`

注意 `get_state.isStreaming` 在**工具执行期间是 false 而 agent 仍在跑**（`AGENTS.md` "SSE reconnect on page refresh mid-stream"）。所以判断"在跑"必须用 `isStreaming || pendingMessageCount > 0 || isBashRunning || runtimeStatus.phase !== ...`，或者直接用 `/api/agent/running` 的结论，**不要**只看 `isStreaming`。

---

## 9 安全边界

| 面 | 规则 |
|---|---|
| 凭据类 | 新路径落默认 `session` 类；`lib/api-auth.test.mjs` 加一条断言（AGENTS："Adding or reclassifying a path is a security change"） |
| 数据最小化 | 端点不返回任务 prompt / 名字 / 路径；错误只给封闭码（`lib/api-error-message.ts` 的既有口径） |
| 不引入新文件读取面 | 端点只读内存缓存与 `automations.json` 的**投影**；不新增 `file-access` root，不经 `/api/files` |
| 不可信输入 | 端点无查询参数（除可选 `?cwd=`，若加则必须过 `isProjectCwdAllowed()`，见 `lib/file-access.ts:154`） |

---

## 10 UI 规格（实现时照抄，避免"每个功能一套灰"）

| 元素 | 值 |
|---|---|
| 折叠行高度 | 30px；`padding: 0 10px`；上边框 `1px solid var(--border)`（下边框由 `Projects` 段头提供） |
| 字号 | 11px；`label` 用 `var(--text-dim)` 大写 10px 600；`value` 用 `var(--text)` |
| 状态点 | 6px 圆点；`ok` = `var(--accent)`，`warn` = `#f59e0b`，`muted` = `var(--text-dim)` |
| 展开区 | `padding: 6px 10px 10px`；行间 `6px`；`detail` 12px `var(--text-dim)` |
| 悬停 | `background: var(--bg-hover)`；不改变布局（无 `transform`） |
| 选中/聚焦 | `outline: 1px solid var(--accent)` + `outline-offset: -1px` |

数据属性（供 smoke 定位，稳定不改名）：`data-workbench-strip`、`data-workbench-line="automation|runtime|environment"`、`data-tone="ok|warn|muted"`、`data-workbench-collapsed="true|false"`。

---

## 11 测试策略

**`lib/workbench-status.test.mjs`（纯函数，8 条）**：§6.1 的 8 条规则，一条一个用例；时钟注入，测"过期"不需要真等。

**`scripts/ui-smoke.mjs`（+2）**：
1. `workbench strip renders and toggles` —— 存在、默认折叠、点击展开后三行标签可见、`localStorage` 记忆生效（reload 后仍展开）
2. `collapsed strip issues no polling` —— 折叠 + 无自动化任务时，30 秒内对 `/api/workbench` 的请求数为 **0**（用 `page.on("request")` 计数，与"关闭的子 agent 面板零请求"同款反向断言）

**`scripts/api-smoke.mjs`（+2）**：无 cookie 401 / 有 cookie 200 且响应体**不含** `prompt`、`cwd`、`sessionId` 字段（把"数据最小化"变成断言，而不是注释）。

**不做**：为状态条写组件单测（渲染路径由 smoke 覆盖，符合本仓库"浏览器可见的改动只上 smoke"的既有分工）。

---

## 12 明确不做的替代方案

| 方案 | 否决理由 |
|---|---|
| 右侧 widget 网格（CodePilot 的 DashboardPanel） | 卡片自带 `dataSource`（文件 / CLI / MCP），等于给 UI 一条取数通道；我们的 `show-widget` 已经是"对话内的安全渲染"，升级成"持久取数器"是另一个项目 |
| 把状态做成 toast / 通知 | 通知是"打断"，状态是"背景"。`lib/browser-notifications.ts` 只在页面隐藏时通知；把状态也塞进去会训练用户忽略通知 |
| 独立"工作台"页面 | 需要用户主动进入 = 只在怀疑出问题后才看得到；我们缺的正是"不用先去想有没有问题" |
| 在 header 里加状态 | 挤掉 New Chat / 搜索两个主操作，且状态属于"项目"，不属于应用 |

---

## 13 里程碑（细化 plan §4）

| 步 | 内容 | 验收 |
|---|---|---|
| B1 | `lib/workbench-status.ts` + 8 条单测 | `npm test` 绿；纯函数零 IO |
| B2 | `components/WorkbenchStatusStrip.tsx`（纯展示）+ 挂到 `SessionSidebar`（`:1056` 之后、`:1077` 之前） | 视觉：折叠一行 / 展开三行；无新请求 |
| B3 | `AppShell` 传 runtime 与环境 props（已有数据，零新请求） | 折叠行随会话状态变化 |
| B4 | `smoke:ui` 两条（渲染 + 零轮询反向断言） | 80 → 82 |
| B5 | 文档：`AGENTS.md` 一条不变量（"状态条不得进入会话轮询 / 不得订阅瞬态事件"）+ 三处断言数 | 门禁数字一致 |

自动化行（B6）等 `2026-11-10-automation-design.md` 落地后接上，本设计已把端点形状与 tone 规则预留好。
