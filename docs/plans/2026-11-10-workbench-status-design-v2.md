# 工作台状态条：设计 v2

> 日期：2026-11-10 · 基线：`0.8.206` · 状态：**v2，取代 `2026-11-10-workbench-status-design.md`（v1 不再作为实现依据）**
> 关联：`docs/plans/2026-11-10-workbench-automation-plan-v2.md` §4-B（执行卡）、`docs/plans/2026-11-10-automation-design-v2.md`（自动化数据来源）
>
> v1 保留，v2 改了五处，都是实测出来的硬伤：
>
> | v1 | v2 为什么改 |
> |---|---|
> | 纯函数 `summarizeCollapsed` / `summarizeExpanded` 的输入含 `hasSession` / `contextPercent` / `imGateway: "unknown"` | 前两个数据**侧栏拿不到**（在 `ChatWindow` 里）；`unknown` 不是既有词表（`lib/im/gateway-status.ts:3` 是 `running\|stopped\|stale`） |
> | `environment` 不进端点、复用客户端"已有"数据 | 客户端没有：`AppShell` 只有 `versionStatus`（`:265`），项目信任在 `ProjectTrustBanner` 内部自取（`:34`） |
> | 折叠 + 无自动化任务 = **0** 请求 | 不可达：不知道有没有任务就必须先问一次。改为"1 次探针，之后 0 轮询" |
> | "失败即挂起"没有复活入口 | 一次网络抖动会让状态条永久哑掉。补两个**有界**入口（点击 / cwd 变化） |
> | 未写清 `modelCredentialMissing` 从哪来 | 要读模型目录 + 凭据库。删掉：composer 已有 `modelError` 横幅（`components/ChatInput.tsx:1263`），那是用户可以动手的地方 |

---

## 1 为什么是"条"，不是"页"或"面板"

（v1 §1 的结论保留：位置固定、成本固定、永远在视线里；"需要你动手"的排在"只是信息"的前面。）

**新增一条否决理由**：v2 明确**不做**"跨组件状态提升"。状态条要显示的每一项，都必须是**侧栏自己已经拥有的数据**，或者**一个新端点的投影**。凡是要把 `ChatWindow` 的 `useAgentSession` 快照提到 `AppShell` 才能显示的字段，一律不进状态条。

这条纪律的直接结果：`contextPercent` 被删掉（它是唯一需要提权的字段），`runtime` 行改用侧栏已有的 `runningSessionIds`。

---

## 2 契约（纯函数，无 IO）

```ts
// lib/workbench-status.ts
export type WorkbenchTone = "ok" | "warn" | "muted";

/** 任务侧：来自 GET /api/workbench/status。`null` = 没有任何任务（不是"0 个任务"）。 */
export interface WorkbenchAutomationInput {
  total: number;
  active: number;
  nextRunAt: string | null;
  lastStatus: "ok" | "failed" | "timeout" | "interrupted" | "running" | null;
  lastErrorCode: string | null;
  /** nextRunAt < now − 2 × 期望间隔（服务端算，客户端不重算） */
  overdue: boolean;
  lockHolder: "self" | "other" | "none";
}

/** 环境侧：来自同一个端点。 */
export interface WorkbenchEnvironmentInput {
  /**
   * `not-required` = 项目没有任何需要信任的资源（`getProjectTrustStatus().requiresTrust === false`）；
   * `unknown` = 没给 cwd 或读信任文件抛错 → muted，**不是** warn。
   * 只有 `untrusted` 需要人动手。
   */
  projectTrust: "trusted" | "untrusted" | "not-required" | "unknown";
  imGateway: "running" | "stopped" | "stale";
}

/** 运行侧：全部来自侧栏已有数据（零新请求）。 */
export interface WorkbenchRuntimeInput {
  selectedSessionId: string | null;
  runningSessionCount: number;   // runningSessionIds.size
}

export interface WorkbenchInput {
  automation: WorkbenchAutomationInput | null;
  runtime: WorkbenchRuntimeInput;
  environment: WorkbenchEnvironmentInput;
  updateAvailable: boolean;      // AppShell 的 versionStatus 已持有
  now: number;                   // 注入时钟，服务端算 overdue 用它，行文案用它
}

export interface WorkbenchLine {
  id: "automation" | "runtime" | "environment";
  label: string;
  value: string;      // 已格式化，UI 不再拼字符串
  tone: WorkbenchTone;
  detail?: string;
  href?: string;      // 有值才渲染 →
}

export function summarizeCollapsed(input: WorkbenchInput): { text: string; tone: WorkbenchTone } | null;
export function summarizeExpanded(input: WorkbenchInput): WorkbenchLine[];
```

### 2.1 折叠行规则（每条一个断言）

1. `automation === null` 且 `runningSessionCount === 0` 且 `selectedSessionId === null` 且环境全绿 → `null`（整条不渲染）。
2. `automation.lastStatus ∈ {failed, timeout, interrupted}` → `tone = "warn"`，**第一个短语**是"上次运行失败"。
3. `automation.overdue === true` → `tone = "warn"`，短语"上次 09:00 未触发"（时间按 `nextRunAt` 的本地 `HH:MM` 格式化，不是写死 09:00）。
4. `automation.lockHolder === "other"` → `muted`（不是 warn：用户无事可做），短语"另一实例在运行任务"。
5. 无异常时，`automation.nextRunAt !== null` → "下一个 09:00"。
6. `runningSessionCount > 0` → "N 个会话在运行"，`tone = "ok"`；`=== 0` 且 `selectedSessionId !== null` → "空闲"（`muted`）。
   两者都没有 → 不产出 runtime 短语。
   注："空闲" 不是废话——它是折叠行的**展开入口**；没有它，一个干净的侧栏就无法点开看环境行。
   `selectedSessionRunning` 不进契约：每个会话行自己的运行标示已经在侧栏树里了（`SessionTreeItem` 的 `isRunning`）。
7. `projectTrust === "untrusted"` → `warn` + "项目未信任"；`=== "unknown"` → `muted` + "信任状态未知"。
   `trusted` / `not-required` 不产出任何短语（“项目没有需要信任的资源”不值得占一行）。
8. 短语最多 3 个，按 `automation → runtime → environment` 取；超出截断（DOM 侧 `text-overflow` 兜底）。

### 2.2 展开行规则（每条一个断言）

9. 顺序恒为 `automation, runtime, environment`；空数据行不出现。
10. `runtime.selectedSessionId === null` → `runtime.value = "未选择会话"`，`muted`。
11. `environment` 全绿（`projectTrust ∈ {trusted, not-required}`、`imGateway !== "stale"`、`!updateAvailable`）→ **不产出** environment 行。
    反向同理：没用过 IM 网关的人（`stopped`）也不应该看到一行。
12. `imGateway === "stale"` → `warn` + "IM 网关异常"（状态文件说在跑，进程已死）；
    `"stopped"` 与 `"running"` **都不产出短语/行**（`stopped` = 从未启用或主动停止，不是故障）。
13. `updateAvailable === true` → `muted` + "有可用更新"（不是故障，不占 warn）。
14. `automation.total > 0` → `value = "<active> 个启用 / <total> 个任务"`，`href = "/automations"`（D 阶段前 `href` 缺省，不渲染箭头）。

### 2.3 tone 的自律

`warn` 只表示**需要人动手**。信息为空、未配置、未启用、未知一律 `muted`。

反例来自 0.8.203：`enforce` 但没注册成功曾被写成 `enforced`，等于把"失败"读成"约束生效"。同理："我拿不到数据"永远是 `muted`（配 `title` 说明原因），绝不是 `warn`。

---

## 3 数据流（v2 重写，这是 v1 最站不住的一段）

```
SessionSidebar（已有）                     新端点
  runningSessionIds  :207  ┐
  selectedSessionId  :204  ├──▶ WorkbenchStatusStrip ──▶ lib/workbench-status.ts（纯）
  effectiveCwd             ┘            ▲
AppShell                                   │ useWorkbenchStatus({cwd, visible})
  versionStatus.updateAvailable :265 ──────┘   （探针 + 有界轮询 + 挂起）
```

- **`runtime` 不经过网络**：`runningSessionIds` 已经是侧栏的 state（`components/SessionSidebar.tsx:207`），由 `lib/running-session-feed.ts` 的既有通道喂。
- **`automation` + `environment`** 来自新端点，一次探针拿齐。
- **`updateAvailable`** 由 `AppShell` 多传一个 boolean prop（`properties` 只加一项，不重构）。
- 状态条组件本身**不持有**任何 fetch 逻辑（`hooks/useWorkbenchStatus.ts` 负责节奏）。

---

## 4 HTTP

`GET /api/workbench/status?cwd=<abs path>`（新增，`session` 类，**不进** `PUBLIC_PATHS`）

```jsonc
{
  "automation": { "total": 3, "active": 2, "nextRunAt": "2026-11-11T01:00:00.000Z",
                  "lastStatus": "ok", "lastErrorCode": null, "overdue": false,
                  "lockHolder": "self" } | null,
  "environment": { "projectTrust": "trusted", "imGateway": "running" },
  "generatedAt": "2026-11-10T16:00:00.000Z"
}
```

规则：

- **不返回**：任务名、prompt、任务 cwd、会话 id、任何路径。`~/.pi/agent` 是"本应用可读、无脱敏出口"的目录（`lib/subagent-audit.ts` 的既有口径）。
- `?cwd=` 可选；给了就必须过 `isProjectCwdAllowed()`（`lib/file-access.ts:154`，async），否则 `projectTrusted: null`。**不给任何错误细节**（400 也用 `apiErrorResponse`）。
- `projectTrust` 读 `getProjectTrustStatus(cwd).trusted` + `.requiresTrust`（`lib/project-trust.ts:25`，与项目信任横幅同一个源）：
  `requiresTrust === false` → `"not-required"`；`requiresTrust && trusted` → `"trusted"`；`requiresTrust && !trusted` → `"untrusted"`。
  没给 cwd 或读抛错 → `"unknown"`，**不** 500。
- `imGateway` 用 `evaluateImGatewayStatus(readGatewayState()).tone`（`lib/im/gateway-status.ts:22`；参考 `app/api/im/gateway-status/route.ts` 的现成写法），**不要**自己发明 `"unknown"`。
- 5s 进程内缓存，key = `cwd`（同 `lib/models-cache.ts` 的思路；一台机器可能开多个标签页）。
- 授权**只**靠 `proxy.ts` + `classifyApiPath()` 兜底，路由里不许发明第二套边界。
- 端点里**不**做任何模型目录/凭据读取（v1 的 `modelCredentialMissing` 已删除，理由见文件头表格第 5 条）。

---

## 5 节奏（v2 唯一口径）

| 场景 | 挂载探针 | 轮询 |
|---|---|---|
| 折叠 + `automation === null` | 1 次 | **0** |
| 折叠 + 有任务 | 1 次 | 30s |
| 展开（任一任务状态） | 1 次 | 10s |
| `document.hidden` | — | 0（`visibilitychange` 暂停；回前台先补 1 次） |
| 连续失败 | — | 挂起，**不自动重试** |
| 挂起后复活 | 用户点击 / `cwd` 变化 → 各发 **1** 次；再失败继续挂起 | |
| 切换项目 | 立即 1 次（代次自增，迟到的旧应答丢弃） | |

量的口径：**60 秒内 ≤ 6 个请求**（展开态上限）；**折叠 + 无任务：30 秒内 ≤ 1 个**（那条 1 是探针）。

纪律照 `lib/subagent-status-poll.ts` 的六条（脏标记是发件闸门 / 失败不自动重试 / 有界复活 / 同时只有一条在飞 / 代次作废 / 时钟可注入）。`hooks/useWorkbenchStatus.ts` 的文件头必须逐条指向它，并说明哪一条**没有**照抄（本题没有"事件驱动的脏标记"，只有可见性驱动的定时器）。

**明确不做的两件事**（v1 的口子在这里，v2 关掉）：

- 不订阅任何 SSE（`subagent_activity` / `subagent_child_status` 是 ~1/s 的瞬态通道，`lib/subagent-streaming-guards.test.mjs` 就是为这条纪律存在的）。
- 不在 `agent_settled` 上自动重试（那会变成"每次回复都探一次"）。

---

## 6 形态与信息层级

```
┌ 侧栏 ────────────────────────────┐
│  AnnoVibe            [+ New][🔍] │  ← header（不动）
│  ▸ project-switcher              │  ← 不动（SessionSidebar.tsx:1056）
├──────────────────────────────────┤
│  ● 下一个 09:00 · 空闲            │  ← 折叠行 data-workbench-strip
├──────────────────────────────────┤
│  PROJECTS                    ⟳ + │  ← :1076 段头（不动）
│  ...会话列表...                   │
└──────────────────────────────────┘
```

- 折叠行：一个状态点 + 最多三个短语，`text-overflow: ellipsis`。
- 展开：三行明细，`label · value`，行末 `→`（仅 `href` 存在时）。
- 空态：三行全空 → 整条不渲染（侧栏干净）。
- 错误态：折叠行 `状态不可用`（`muted`），`title` = 上次失败原因；**绝不**用 `warn`。
- 移动端：抽屉里空间够，保持展开态；折叠持久化只对桌面有意义。

无障碍：

- 容器 `role="status"`，`aria-live="polite"`（**不是** `assertive`）；只在 `runningSessionCount` 由 0 → >0 时播报一次。
- 可展开行 `aria-expanded`；展开区 `role="region"` + `aria-label="工作台状态"`。
- 状态点 `aria-hidden="true"`（语义在文本里）。

---

## 7 UI 规格（照抄，避免"每个功能一套灰"）

| 元素 | 值 |
|---|---|
| 折叠行 | 高 30px；`padding: 0 10px`；`border-top: 1px solid var(--border)` |
| 字号 | 11px；短语分隔 ` · `（`var(--text-dim)`） |
| 状态点 | 6px 圆点；`ok` = `var(--accent)`，`warn` = `#f59e0b`，`muted` = `var(--text-dim)` |
| 展开区 | `padding: 6px 10px 10px`；行间 6px；`detail` 12px `var(--text-dim)` |
| 悬停 | `background: var(--bg-hover)`；不改变布局（无 `transform`） |
| 聚焦 | `outline: 1px solid var(--accent)` + `outline-offset: -1px` |

数据属性（smoke 定位，不改名）：`data-workbench-strip`、`data-workbench-line="automation|runtime|environment"`、`data-tone="ok|warn|muted"`、`data-workbench-collapsed="true|false"`、`data-workbench-error="true"`。

折叠状态：`localStorage["annovibe:workbench-strip-collapsed"]`（与 `lib/workspace-memory.ts` 同风格，读写都 try/catch）。

---

## 8 测试策略

**`lib/workbench-status.test.mjs`（10 条，纯函数）**：§2.1 的 8 条 + §2.2 的 12/13 两条（`stale` → warn、全绿不产出 environment 行）。时钟注入，过期判断不需要真等。

**`scripts/ui-smoke.mjs`（+2）**

1. `workbench strip renders, expands and remembers` —— 存在、默认折叠、点击展开后可见 `data-workbench-line`、reload 后仍展开。
2. `collapsed strip issues no polling` —— 折叠 + 无任务时，30 秒内对 `/api/workbench/status` 的请求数 **== 1**（第一条是探针）。用 `page.on("request")` 计数。**断言的是"没有第 2 次"**，比断言 0 更真实、更可修。

**`scripts/api-smoke.mjs`（+2）**

1. 无 cookie → 401。
2. 有 cookie → 200，且响应体**不含** `prompt` / `cwd` / `sessionId` 字符串（把"数据最小化"变成断言）。注意这条**只**适用于本端点 —— `/api/automations` GET 是**要**返回 prompt 的，两个端点各写各的（`plan-v2` F17）。

**不做**：状态条组件单测（渲染路径由 smoke 覆盖，符合本仓库"浏览器可见的改动只上 smoke"的分工）。

---

## 9 明确不做（v1 §12 保留，补两条）

| 方案 | 否决理由 |
|---|---|
| 右侧 widget 网格 / 把消息钉成卡片 | 卡片自带 `dataSource`，等于给 UI 一条取数通道 |
| 状态做成 toast / 通知 | 通知是打断，状态是背景 |
| 独立"工作台"页面 | 需要主动进入 = 只在怀疑出问题后才看得到 |
| 在 header 里加状态 | 挤掉 New Chat / 搜索；状态属于项目，不属于应用 |
| **（v2 新增）跨组件提升 `useAgentSession` 快照** | 为一行"上下文 42%"重构 `AppShell` ↔ `ChatWindow` 的状态归属，风险和收益不成比例 |
| **（v2 新增）在状态条里显示模型凭据缺失** | composer 已有 `modelError` 横幅（`components/ChatInput.tsx:1263`），那才是能动手的地方；端点为此要读模型目录 + 凭据库 |

---

## 10 里程碑

| 步 | 内容 | 验收 |
|---|---|---|
| B1 | `lib/workbench-status.ts` + 10 条单测 | `npm test` 绿；纯函数零 IO |
| B2 | `app/api/workbench/status/route.ts` + `lib/api-auth.test.mjs` 1 条分类断言 | `test:api` 401/200 两条绿 |
| B3 | `hooks/useWorkbenchStatus.ts`（探针 / 轮询 / 挂起 / 代次） | 单测或 smoke 能证明"折叠无任务时只有 1 次" |
| B4 | `components/WorkbenchStatusStrip.tsx` + 挂进 `SessionSidebar`（`:1056` 之后、`:1076` 之前） | 折叠一行 / 展开三行；`AppShell` 只多传 `updateAvailable` |
| B5 | `smoke:ui` 两条 | 81 → 83（`--many` 84 → 86） |
| B6 | 文档：`AGENTS.md` 一条不变量（"状态条不得进入会话轮询 / 不得订阅瞬态事件 / 不得跨组件提升 get_state 快照"）+ 三处门禁数字 | 数字一致 |

自动化行（B7）等 `2026-11-10-automation-design-v2.md` 落地后自然点亮 —— 契约已预留（`automation: null` 就是不出现）。
