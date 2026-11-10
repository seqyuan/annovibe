# 工作台与自动化：审核结论 + 执行计划 v2（A 斜杠过滤 / B 状态条 / C 定时任务 / D 技能徽章）

> 日期：2026-11-10 · 基线：`0.8.206`（`main == origin/main`，`npm test` 1264 / `test:api` 106 / `smoke:ui` 80，`--many` 83 —— 见 `docs/NEXT-SESSION-HANDOFF.md:12`）
> 状态：**v2，取代 v1**。v1 三份文档（`2026-11-10-workbench-automation-plan.md`、`-workbench-status-design.md`、`-automation-design.md`）保留为历史，**不要再照着 v1 实现**。
>
> v2 的三处改动性质不同，请分开看：
> - **§1 事实纠错（F1–F6）**：v1 写错了本仓库的真实 API/行为，照抄会直接编译失败或死锁。
> - **§2 契约冲突（F7–F13）**：三份 v1 文档对同一个功能给了两套字段/词表，必须选一套。
> - **§3 设计缺口（F14–F22）**：v1 没说清"谁来启动""怎么算请求数""状态从哪个组件来"，实现到一半必然返工。
>
> 修正后的契约在：
> - 状态条 → `docs/plans/2026-11-10-workbench-status-design-v2.md`
> - 定时任务 → `docs/plans/2026-11-10-automation-design-v2.md`

---

## 0 结论

四件事的**切法**是对的（A 过滤 / B 条 / C 内核 / D 徽章，各自可独立发版），顺序 A → B → C → D 也对。问题全在**细节契约**：v1 的伪代码里有两处调不通的 API、一处会把自己判成"有人在用"的并发闸门、一处不可能成立的"0 请求"断言，以及三对互相矛盾的字段名。

v2 的执行结论：

| 包 | 是否照 v1 开工 | v2 处置 |
|---|---|---|
| A 斜杠过滤 | 可开工，但排序规则会打乱分节 | 改成**节内**排序（F20/F23） |
| B 状态条 | **不可**开工 | 数据源与函数契约重写（F9/F10/F19） |
| C 定时任务 | **不可**开工 | 6 处硬错误（F1–F6）+ 4 处契约冲突（F7/F12/F13） |
| D 技能徽章 | 可开工 | 补恢复链与 IME（F21/F22） |

---

## 1 事实纠错：v1 对不上本仓库的六处

### F1 `startRpcSession()` 的签名写错了（C 阶段直接编译失败）

v1 计划 §5-C3 写：

```ts
startRpcSession({ cwd, sessionId: task.sessionId ?? undefined })   // ❌ v1
```

真实签名（`lib/rpc-manager.ts:1991`）是**位置参数**：

```ts
startRpcSession(sessionId: string, sessionFile: string, cwd: string, toolNames?: string[], channel?: "web" | "im")
```

而且 `sessionFile` 必须显式给：新会话用一次性 key（`__new__<uuid>`）+ `""`，`startRpcSession` 内部的 `openOrCreateSessionManager()`（`:1957`）会物化 header。唯一调用范例是 `app/api/agent/new/route.ts:59`。

### F2 任务会话的创建路径抄错了

v1 设计稿 §5.3 说照 `agent/new` 的"`materializeSessionHeader` → `startRpcSession` → `allowFileRoot` → `bumpSessionIndex/bumpProjectIndex`"顺序。真实情况：

- `materializeSessionHeader`（`app/api/agent/new/route.ts:54`）**只在传了 `parentSessionId`（fork）时才走**。普通新会话的 header 由 `startRpcSession` 内部物化。
- 那 30 行逻辑**没有任何共享函数**，只存在于路由里。

⇒ v2 把"创建会话"抽成 `lib/session-create.ts`（route 与 runner 共用一份），否则 runner 必然复制一份路由代码然后与路由漂移。

### F3 "等 settle" 读了私有字段

v1 设计稿 §5.5 的退路是 `inner.agent.waitForIdle?.()`。`waitForIdle` 只存在于扩展的 `commandContextActions`（`lib/rpc-manager.ts:664`），`inner` 是 wrapper 的私有成员。

可用的公共信号（都在 wrapper 自己的事件流上）：`prompt_admitted`（`:837`）/ `prompt_done`（`:899`）/ `prompt_error`（`:905`）/ `agent_settled`（`:1679`）。

⇒ v2 要求**新增一个可单测的** `waitForRunSettled(runId, timeoutMs)`（事件驱动 + 超时 + `abort`），不读 `inner`。

### F4 `RUN_TIMEOUT_MS = 10 min` 的理由是错的

v1 说"比 idle timer 的 10 min 略小，避免两个计时器同时想收尾"。真实实现（`lib/rpc-manager.ts:559-568`）：

```ts
this.idleTimer = setTimeout(() => {
  if (this.isBusy()) { this.resetIdleTimer(); return; }   // busy 期间自我重排
  this.destroy();
}, 10 * 60 * 1000);
```

busy 的 wrapper **不会**被 idle timer 收尾。两个计时器不会争。超时的唯一理由是"别让一次坏运行挂住 10 分钟以上" ⇒ v2 取 `RUN_TIMEOUT_MS = 8 min`（缩短 2 分钟给收尾留余量），理由改为"人可感知的等待上限"，不再提 idle timer。

### F5 全局并发闸门会把自己判成"有人类在跑"（会锁死到 1 并发）

v1 设计稿 §5.2：

```ts
getRunningRpcSessionIds() 非空时，automation 最多只起点 1 个   // ❌ 自锁
```

`getRunningRpcSessionIds()`（`lib/rpc-manager.ts:1902-1909`）收的是**所有 busy wrapper**，automation 自己正在跑的会话也在里面。第一个 automation run 启动的瞬间，"有人类在跑"就成立了。

⇒ v2：`getRunningRpcSessionIds()` 增加可选排除集，或 runner 维护 `automationSessionIds` 并做差集。断言要写成一条单测："一个 automation run 在跑时，人类并发判定仍为 0"。

### F6 断言数两份文档互相矛盾

| v1 口径 | v1 数字 |
|---|---|
| 计划 §5-C6 | `npm test` **+27**，且把 `api-auth` 的 4 条同时算进 `npm test` 与 `test:api` |
| 设计稿 §11 | schedule 9 + store 7 + runner 6 + error 2 + api-auth 4 = **28**，另加 workbench 8 |

⇒ v2 §5 给**单一来源**的表，每个文件一行，`api-auth` 的 4 条只算一次（`npm test`），`test:api` 新增数单独列。

---

## 2 契约冲突：三份文档对同一功能有两套定义

| # | 冲突 | v1 计划版 | v1 设计稿版 | **v2 裁决** |
|---|---|---|---|---|
| F7 | 任务模型 | `enabled: boolean`；`lastStatus: ok\|failed\|running\|skipped`；`lastError` | `state: active\|paused\|disabled`；`lastStatus: ok\|failed\|timeout\|interrupted\|running`；`lastErrorCode` 封闭集；`tools` | **设计稿版**（状态机 + 封闭集 + fail-closed 工具集），计划 §5-C1 作废 |
| F8 | `nextSlotAfter` 参数 | `(anchor, schedule, now)` | `(schedule, anchorMs, nowMs)` | 设计稿版（schedule 在前，纯函数惯例） |
| F9 | 状态条纯函数 | `summarizeWorkbenchStatus(input): WorkbenchLine[]`，输入里**没有** `now` / `hasSession` / `overdue` | `summarizeCollapsed()` + `summarizeExpanded()`，输入含 `now` / `hasSession` / `overdue` | **v2 重定义**（见 status-design-v2 §2）：计划版连"未选择会话"都表达不出来 |
| F10 | `environment` 行数据源 | "复用客户端已有 `/api/project-trust` / `/api/version` / `modelError`，零新请求" | `/api/workbench/status` 返回 `environment` | **端点返回**。实测：`AppShell` 只有 `versionStatus`（`components/AppShell.tsx:265`）；项目信任在 `ProjectTrustBanner` 内部自取（`:34`），`modelError` 在 `ChatWindow`/`ChatInput`（`components/ChatInput.tsx:1263`）。侧栏**拿不到**这三样，所谓"零新请求"不成立 |
| F11 | `imGateway` 词表 | 无 | `"running" \| "stopped" \| "unknown"` | 用既有 `ImGatewayStatusTone = "running" \| "stopped" \| "stale"`（`lib/im/gateway-status.ts:3`），`unknown` 不存在 |
| F12 | 创建入口 | D6：只放工具（模型调用），UI 只读 | §13-DECIDE-3：首期手改 JSON + CLI，工具下一期 | **首期无创建路由**。C 阶段只有 GET/PATCH/DELETE/run；创建走 CLI/手写 JSON；工具单独一包（C 之后）。两份 v1 都没有 `POST /api/automations`，说明首期本就没有创建路径 |
| F13 | 任务结果落点 | D5：默认 `replace_previous_turn`（覆盖上一轮，不堆积） | §5.3：复用同一会话，追加 | **追加**。`replace_previous_turn` 是 wisp 的语义，pi 没有；v1 计划这句话必须删。上下文增长靠 pi 自带 autoCompaction + `recentRuns` 记 `sessionId` 供接手 |

---

## 3 设计缺口：v1 没写、实现到一半必然返工

### F14 runner 由谁启动（C 阶段最致命的一条）

v1 只写 `ensureAutomationRunner()` 是 `globalThis` 单例。但仓库里**没有 `instrumentation.ts`**，且既有单例的启动模式是"路由懒启动"（`ensureIndexWatch()` 定义在 `lib/session-index-watch.ts:618`，由 `app/api/sessions/route.ts` 调用）。

照抄的后果：**用户不打开 UI，定时任务永远不跑。** 一个只在有人看屏幕时才工作的调度器不是调度器。

v2 三重保险，缺一不可：

1. 根目录新增 `instrumentation.ts`，`register()` 里 `if (process.env.NEXT_RUNTIME === "nodejs")` 再 `await import("./lib/automation-runner")` 并启动。
2. `GET /api/workbench/status` 与 `GET /api/automations` 里仍调 `ensureAutomationRunner()`（幂等）—— 覆盖 `instrumentation` 不可用的宿主。
3. `bin/pi-web.js` 起服务后打一次本机 warm-up（复用既有"等端口就绪"逻辑），确认 runner 已在跑。

**验收**：克隆里 `npm run build` 后起服务，不打开任何页面，5 分钟的任务按时跑；`npm run build` 期间 `automations.json` 的 mtime 不变。

### F15 "折叠态 0 请求"不可能成立

v1 计划 §4-B3 / 设计稿 §7 都写"折叠 + 无自动化任务 → **0** 请求"。但"有没有自动化任务"本身就要问一次。

v2 的口径：

| 场景 | 探针（挂载时） | 轮询 |
|---|---|---|
| 折叠、无任务 | 1 次 | **0** |
| 折叠、有任务 | 1 次 | 30s |
| 展开 | 1 次 | 10s |
| `document.hidden` | — | 0 |
| 失败 | — | 挂起（不重试） |

smoke 断言改成 **"30 秒内 `/api/workbench/status` 请求数 ≤ 1（且无第 2 次）"**。要防的是轮询，不是那一次探针。

### F16 "失败"之后的语义缺失

v1 设计稿 §5 只说错误态显示"状态不可用"（`muted`）。按 `lib/subagent-status-poll.ts` 的第 2/3 条纪律（失败不自动重试 + **有界**复活），v2 明确两个复活入口，每个**只发一次**请求：

1. 用户点击状态条；
2. `cwd` 变化 / 窗口重新可见。

再失败就继续挂起。**不**订阅 SSE、**不**在 `agent_settled` 上自动重试（那会变成"每次回复都探一次"）。

### F17 两个端点的数据最小化口径不同，但断言只写了一条

- `/api/workbench/status`：**不含** prompt / cwd / sessionId（v1 设计稿 §11 已断言）。
- `/api/automations`：**含** prompt（用户自己写的，`/api/automations` 是它的编辑器）。

v2 要求两个端点**分别**写断言，否则实现者会照状态条那条把 automations 的 prompt 也删掉（API 变砖），或者反过来把 prompt 带进状态条。

### F18 run 结束 `destroy()` 会踢掉正在看这个会话的标签页

v1 设计稿 §5.5 要求结算后 `destroy()`。`destroy()` 会向 listeners 直发 `session_detached`（AGENTS「Wrapper lifetime ≠ transport lifetime」），浏览器会被判定为"连接终止并重连"。

而 idle timer 在 busy 期间根本不淘汰（F4 的代码），结算后 10 分钟无活动自然会走。⇒ **v2 不主动 `destroy()`**，让 idle timer 收尾。省一次踢人，也省一处状态机。

### F19 状态条的 runtime 行没有可达的数据路径

v1 计划 §4-B2/B3 要求 `AppShell` 把 `contextUsage` / `sessionStats` 传给侧栏 —— 但这些状态在 `ChatWindow` 里由 `useAgentSession` 持有（`hooks/useAgentSession.ts:379` `contextUsage`），`AppShell` 没有。

把 `get_state` 快照提升到 `AppShell` 是**跨组件状态重构**，为了一行"上下文 42%"，收益与风险不成比例。

⇒ v2 做减法：

- `runtime` 行数据来自 `SessionSidebar` **已有**的 `runningSessionIds`（`components/SessionSidebar.tsx:207`，走 `lib/running-session-feed.ts` 的既有 SharedWorker/轮询），以及已作为 prop 传入的 `selectedSessionId`（`:204`）。
- **删掉 `contextPercent`**（它是最不 actionable 的一个数，也是唯一需要跨组件提升的那个）。上下文占比在 ChatInput 的 composer 状态栏里已经有了。

结果：状态条组件完全自洽，`AppShell` 只需多传一个 `updateAvailable: boolean`（它已有 `versionStatus`，`components/AppShell.tsx:265`）。

### F20 斜杠过滤的 `data-slash-index` 重排没说清"三组独立 JSX"

`components/ChatInput.tsx` 的三段渲染是两个 map + 一个 map（`:1847` native / `:1909` shortcut / `:1958` dynamic），offset 由长度相加得到（`:697-698`）。过滤后：

- 三组**各自**过滤，**空的组整段不渲染**（否则 section 标题还在，视觉上出现空标题）；
- `slashOffsetShortcut` / `slashOffsetDynamic` 必须用**过滤后**的长度重算；
- `slashEntries` 也由三组过滤结果拼成 —— 任何一处漏改，`Enter` 就插错行（这正是 `entryIds` 对齐错误的手前端版本）。

### F21 技能徽章会改 `onSend` 签名，但恢复逻辑不在 ChatInput 里

v1 计划 §6-D3 只写"把 `attachedSkills` 一起还给 composer"。真实链路：

- `ChatInput` 内部的 `handleSend` → `props.onSend`
- `ChatWindow`：`const sendOriginal = handleSend`（`components/ChatWindow.tsx:528`）→ `handleSendWithFileContext`（`:529-537`）
- 失败恢复在 `hooks/useAgentSession.ts`（AGENTS「Prompt recovery」那一段），它通过 `chatInputRef` 回填 text + images

⇒ v2 明确：新增第 4 个参数 `skills`，`handleSendWithFileContext` 同步扩参，`useAgentSession` 的恢复分支扩到 text/images/**skills** 三样；`lib/draft-store.ts` 不动（技能不持久化，与附件一致）。

### F22 斜杠过滤框必须挡 IME 上屏

新增的过滤输入框会让中文输入法的 `Enter`（上屏）误触"插入命令"。仓库里已有先例：`components/ChatInput.tsx:1064` 的 `!e.nativeEvent.isComposing`。过滤框的 `Enter` 分支必须同款守卫。

### F23 排序规则会打乱分节（v1 规则 3 的副作用）

v1 的"名字前缀 > 名字子串 > 描述子串"如果作用在**拍平后的 44 行**上，`/compact` 会被排到技能中间，分节语义（native / shortcut / dynamic）消失。

⇒ v2：**节内排序，节间顺序不变**。纯函数按节调用（见 status/plan §4-A1 的新契约）。

---

## 4 工作包（v2 执行卡）

### A 斜杠菜单打字过滤（0.1 级）

**文件**：新建 `lib/slash-menu-filter.ts`、`lib/slash-menu-filter.test.mjs`；改 `components/ChatInput.tsx`、`scripts/ui-smoke.mjs`。

**契约（v2，替换 v1 §3-A1）**

```ts
export interface SlashFilterable {
  command: string;       // "/skill:gzh-design"
  label: string;
  description?: string;
  source?: string;
  dormant?: boolean;
}

/** trim + 去前导 "/" + 小写；空结果表示"不过滤"。 */
export function normalizeSlashQuery(query: string): string;

/** 0 = 名字前缀 · 1 = 名字子串 · 2 = 仅描述命中 · -1 = 不命中 */
export function rankSlashItem(item: SlashFilterable, normalizedQuery: string): -1 | 0 | 1 | 2;

/**
 * 节内过滤 + 节内稳定排序。**节间顺序由调用方保持**。
 * 归一化后为空 → 原引用返回（避免无意义重渲染）。
 */
export function filterSlashSection<T extends SlashFilterable>(items: readonly T[], query: string): readonly T[];
```

**断言 8 条**：空查询返回同一引用 / 归一化（空白、前导 `/`、大小写）/ `gzh` 命中名字子串 / 前缀排在子串前 / 仅描述命中排最后 / 中文描述命中（`排版` → gzh-design）/ 无命中返回 `[]` / 不改动入参（`Object.freeze` 过的数组照跑）。

**ChatInput 改动**

- `slashQuery` state；打开菜单时清空（与 `setSlashActiveIndex(-1)` 同处，`:1702` 附近）。
- 过滤框放在 `Commands` 标题上方：`autoFocus`、`type="search"`、`role="searchbox"`、`aria-label="过滤命令"`、`data-slash-filter`。
- 三组各自 `filterSlashSection(...)`；空组整段不渲染；`slashEntries` / `slashOffsetShortcut` / `slashOffsetDynamic` 全部用过滤后长度重算。
- 空态：`<div className="slash-empty">无匹配命令</div>`（有 `data-slash-empty`）。
- `Escape`：有 query → 清 query；无 query → 关菜单 + 焦点回触发按钮（保持 0.8.206）。
- 过滤框 `onKeyDown` 里 `Enter` 必须 `if ((e.nativeEvent as KeyboardEvent).isComposing) return;`。
- **不**实现"Backspace 到空时把焦点还给触发按钮"（v1 有，收益低且会打断输入）。

**门禁**：`npm test` +8；`smoke:ui` +1（`slash filter narrows the list and Enter inserts the filtered row`）；`expectedChecks` 80 → 81、`--many` 83 → 84。

**验收**：44 行 → `gzh` 剩 1 行 → `Enter` 插入 `/skill:gzh-design`；`zzz` 显示空态；`↑↓` 在过滤后的 3 行里走位；0.8.206 的两条键盘 smoke 仍绿。

---

### B 工作台状态条（0.1 级）

契约细节见 **`docs/plans/2026-11-10-workbench-status-design-v2.md`**（本文件只列执行边界）。

**文件**：新建 `lib/workbench-status.ts` + `.test.mjs`、`components/WorkbenchStatusStrip.tsx`、`hooks/useWorkbenchStatus.ts`、`app/api/workbench/status/route.ts`；改 `components/SessionSidebar.tsx`（插入点：`<SidebarProjectSwitcher>` 闭合之后、`Projects` 段头 div 之前，`:1056`–`:1076`）、`components/AppShell.tsx`（多传 `updateAvailable`）、`lib/api-auth.test.mjs`、`scripts/api-smoke.mjs`、`scripts/ui-smoke.mjs`。

**执行边界（不许扩散）**：不碰 `hooks/useAgentSession.ts`、不碰 `ChatWindow`、不订阅任何 SSE、不在侧栏的会话列表刷新链路里加请求。

**门禁**：`npm test` +10；`test:api` +2；`smoke:ui` +2；`expectedChecks` 81 → 83、`--many` 84 → 86。

---

### C 定时任务内核（1–2 级）

契约细节见 **`docs/plans/2026-11-10-automation-design-v2.md`**。开工前置：v1 §8 的五项实测**必须先做完并留下结论**（其中第 1 项已被本文件 F1/F2 部分回答，第 2 项由 F3 的 `waitForRunSettled` 回答）。

**先决改动（不在 routes 里写私货）**

1. `lib/session-create.ts`：把 `app/api/agent/new/route.ts:27-92` 里"建会话 + allowFileRoot + bump index + 可选 sessionName"抽出来，route 与 runner 共用。
2. `lib/rpc-manager.ts`：新增 `waitForRunSettled()`；`getRunningRpcSessionIds()` 支持排除集。
3. `instrumentation.ts`：`register()` 启动 runner（F14）。

**门禁**：见设计稿 §11 的表（单一来源）。

---

### D 技能徽章（1 级）

**文件**：新建 `lib/composer-skills.ts` + `.test.mjs`；改 `components/ChatInput.tsx`、`components/ChatWindow.tsx`、`hooks/useAgentSession.ts`（恢复分支）、`scripts/ui-smoke.mjs`。

**必须一起改的三处**（v1 只提了第一处）：`onSend` 第 4 参 → `handleSendWithFileContext`（`ChatWindow.tsx:529`）→ `useAgentSession` 的恢复分支。

**门禁**：`npm test` +6；`smoke:ui` +1；`expectedChecks` 83 → 84（若 C 的 smoke 已并入则 84 → 85，按 §5 表实际累计）。

---

## 5 门禁总数（单一来源，逐包累加）

| 包 | `npm test` | `test:api` | `smoke:ui` | `--many` |
|---|---|---|---|---|
| 基线 `0.8.206` | 1264 | 106 | 80 | 83 |
| A | +8 → 1272 | 106 | +1 → 81 | 84 |
| B | +10 → 1282 | +2 → 108 | +2 → 83 | 86 |
| C | +31 → 1313 | +4 → 112 | +1 → 84 | 87 |
| D | +6 → 1319 | 112 | +1 → 85 | 88 |

C 的 +31 拆解（单一来源，与 automation-design-v2 §11 的表一致）：`automation-schedule` 9 + `automation-store` 7 + `automation-runner` 6 + `rpc-manager-settle` 3 + `automation-error` 2 + `api-auth` 4（分类断言，`lib/api-auth.test.mjs` 本来就跑在 `npm test` 里）。`test:api` 的 +4 是**另一层**黑盒断言（401 / 200 / PATCH 400 / run 409），不与前者互相折抵。

每个包发版时：`AGENTS.md`、`docs/prompts/00-context-primer.md`、`docs/NEXT-SESSION-HANDOFF.md` 三处数字同一 commit 更新。

---

## 6 发布纪律（每个包）

1. `node_modules/.bin/tsc --noEmit` && `npm run lint` && `npm test`。
2. 浏览器可见的包（A/B/D）必须 `npm run smoke:ui`，且在**克隆**里 build（本机 30141 有长命实例在服务）。
3. 新增/变更 API 路径的包（B/C）：同一 commit 补 `lib/api-auth.test.mjs` + `scripts/api-smoke.mjs`。
4. 一个包 = 一个 patch 版本 + `CHANGELOG` 条目 + annotated tag（`annovibe-release` skill）。
5. 新债写进 `docs/tech-debt.md`（现状 / 触发条件 / 验收 / 出处）。

---

## 7 待 Captain 拍板的两项（我给默认值，不阻塞开工）

| # | 问题 | 默认（照此执行） | 若要改 |
|---|---|---|---|
| P1 | 任务会话是否进侧栏 | **进**，`sessionName` 前缀 `⏱`，不引入新字段 | 不进 → 需要一个"任务会话"隐藏字段，侧栏与 `/api/sessions` 都要改 |
| P2 | C 阶段是否现在做 | **A → B → D 先发，C 单独一版**（C 要改 `rpc-manager` + 新增进程级单例，风险面与前三者不同量级） | 现在做 → 先做完 v1 §8 的五项实测，结论写进设计稿 §12 |
