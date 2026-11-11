# 定时任务（automation）：设计 v2

> 日期：2026-11-10 · 基线：`0.8.206` · 状态：**v2，取代 `2026-11-10-automation-design.md`（v1 不再作为实现依据）**
> 关联：`docs/plans/2026-11-10-workbench-automation-plan-v2.md` §4-C、`docs/plans/2026-11-10-workbench-status-design-v2.md` §4
>
> v1 的**边界判断全部保留**（进程内 / 幂等 / 会自己停下 / 不做 cron / 不做系统守护）。v2 只改实现层的硬错误：

| # | v1 | v2 为什么改 |
|---|---|---|
| E1 | `startRpcSession({ cwd, sessionId })` | 真实签名是位置参数（`lib/rpc-manager.ts:1991`），照抄直接编译失败 |
| E2 | "照 `agent/new` 的顺序建会话" | 那段逻辑**只存在于路由里**，且 `materializeSessionHeader` 只在 fork 分支走 ⇒ 抽出 `lib/session-create.ts` 共享 |
| E3 | `inner.agent.waitForIdle?.()` | `waitForIdle` 只在扩展的 `commandContextActions` 里（`:664`），`inner` 是私有 ⇒ 新增 `waitForRunSettled()` |
| E4 | `RUN_TIMEOUT_MS = 10min`"比 idle timer 略小" | idle timer 在 busy 期间自我重排（`:559-568`），不会与 runner 争 ⇒ 取 8min，理由改为"人的等待上限" |
| E5 | 并发闸门用 `getRunningRpcSessionIds()` | 它收**所有** busy wrapper，automation 自己也在里面 ⇒ 自锁到 1 并发（`:1902-1909`） |
| E6 | runner 由 `ensureAutomationRunner()` 启动，未说调用点 | 仓库没有 `instrumentation.ts`；既有单例是"路由懒启动"（`lib/session-index-watch.ts:618`）⇒ 用户不开 UI 就永不运行 |
| E7 | 结算后 `destroy()` | 会向 listeners 直发 `session_detached`，踢掉正在看这个会话的标签页 ⇒ 不主动 destroy |
| E8 | 状态条 `imGateway: "unknown"` | 既有词表是 `running \| stopped \| stale`（`lib/im/gateway-status.ts:3`） |
| E9 | 计划版 `enabled: boolean` + `lastError`（与本文档 `state` + `lastErrorCode` 冲突） | 统一到 v2 §2/§3 的**一套**字段 |

---

## 1 边界（不做）

| 不做 | 理由 |
|---|---|
| cron / RRULE | 还没有第一个定时任务；时区 + DST + 搜索域的复杂度不属于第一阶段 |
| 系统级守护（systemd / crontab） | 绕开 auth 与 `PI_CODING_AGENT_DIR` 解析；`bin/pi-web.js` 已在管进程 |
| 任务依赖 / DAG / 重试编排 | YAGNI；失败只做退避 + 自动禁用 |
| **首期 UI/HTTP 创建** | 见 §8：C 阶段只读（GET/PATCH/DELETE/run），创建走 CLI / 手写 JSON |
| 跨进程文件锁（完整方案） | 单进程假设 + pid 探测（§6.3）；真锁记为债 |
| IM / 系统通知推送 | 首期不做；结果落在会话 + 状态条一行 |

---

## 2 两条状态机

### 2.1 任务（task）

```
            ┌──────────── edit schedule ────────────┐
            ▼                                       │
   active ──pause──▶ paused ──resume──▶ active       │
     │                  │                    │       │
     │ 10 次连续失败      │                    └───────┘
     ▼                  │
  disabled ◀────────────┘（paused 不跑，也就不会累积失败）
```

- `active`：可被 claim
- `paused`：永不 claim，`nextRunAt` 冻结；恢复时重算，**不补跑**
- `disabled`：连续失败 `MAX_CONSECUTIVE_FAILURES = 10` 后自动进入；**只能由人**改回 `active`（清零 `consecutiveFailures`）
- 不做 `completed`：周期任务没有"完成"；`once` 类型首期不支持

### 2.2 一次运行（run）

```
due ──claim──▶ running ──┬─▶ ok
  │                      ├─▶ failed      (errorCode 封闭集, §7)
  │                      ├─▶ timeout     (超 8 min)
  │                      └─▶ interrupted (进程死亡后由下次启动回收)
  └─（claim 失败：另一个 tick 已持有）→ 什么都不写
```

**不变量**：任一时刻一个 task 至多一个 running run；写 `running` 与写 `runId` 在**同一次**原子写里完成。

---

## 3 存储

`~/.pi/agent/automations.json`，`0600`，`writePrivateFileAtomicSync()`（`lib/atomic-file.ts:71` —— 不要用 `writeFileSync({mode})`，umask 会吃掉）。

```jsonc
{
  "version": 1,
  "tasks": [{
    "id": "0f0a1c2e-…",
    "name": "每日进展汇总",                        // ≤ 80 字
    "cwd": "/Volumes/data/github/seqyuan/annovibe",
    "prompt": "把昨天的提交与失败用例汇总成三段",      // ≤ 8000 字
    "schedule": { "type": "daily", "hour": 9, "minute": 0 },   // 或 { "type": "interval", "minutes": 60 }
    "tools": "read-only",                         // "read-only" | "full"
    "state": "active",                            // active | paused | disabled
    "sessionId": null,                            // 首次运行后固定
    "nextRunAt": "2026-11-11T01:00:00.000Z",
    "lastRunAt": null,
    "lastStatus": null,                           // ok | failed | timeout | interrupted | running
    "lastErrorCode": null,                        // §7 封闭集
    "consecutiveFailures": 0,
    "createdAt": "…", "updatedAt": "…",
    "recentRuns": [
      { "at": "2026-11-10T01:00:03.120Z", "status": "ok", "durationMs": 41200,
        "sessionId": "01a1…", "catchUp": false }
    ]
  }]
}
```

读写规则（每条一个断言）：

1. 文件不存在 → `{ version: 1, tasks: [] }`；**损坏 → 抛 `AutomationStoreError`，拒绝写回**（`models-config` 的既有口径）。
2. 上限：`MAX_TASKS = 100`、`MAX_RECENT_RUNS = 20`、`name ≤ 80`、`prompt ≤ 8000`、`MIN_INTERVAL_MINUTES = 5`。
3. 未知字段**保留**（前向兼容）；未知 `schedule.type` 的任务**不跑**且 UI 显示 `muted`（不是静默失败）。
4. `recentRuns` 只 append + 截断最旧。
5. 每次写盘后 `nextRunAt > lastRunAt`（自检）。
6. 「与 `annovibe-settings.json` 无关」写进文件头注释：`writeAnnoVibeSettings()` 是全量 read-modify-write，任务表进来会被任何一次设置保存牵连。

---

## 4 时间语义

- **interval**：`nextRunAt = anchor + k × interval`，`k` 取使结果**严格大于** now 的最小值。锚点是 `createdAt`（或最后一次编辑 schedule 的时间），**不是 now** —— 从 now 推进会让每次轮询都漂移。
- **daily**：`hour/minute` 是**本地墙钟**，`nextRunAt` 存绝对 UTC ISO。跨 DST 那天可能 23 或 25 小时，仍按本地 `09:00` 触发 ⇒ 计算必须走本地时区，不能"上次 + 24h"。
- **补跑**：停机期间漏掉的槽折叠成一次（`recentRuns` 标 `catchUp: true`），`nextRunAt` 指向下一个**未来**槽。停机超过 `MAX_CATCH_UP_LAG`（24h）不补，写一条 `status: "skipped"` 记录。
- **时钟**：全部注入 `nowMs`（纯函数），`npm test` 不需要真等。

签名（v2，统一参数顺序）：

```ts
export type Schedule = { type: "interval"; minutes: number } | { type: "daily"; hour: number; minute: number };
export function nextSlotAfter(schedule: Schedule, anchorMs: number, nowMs: number): number;
export function planCatchUp(schedule: Schedule, anchorMs: number, nowMs: number): { due: boolean; nextRunAt: number; skipped: boolean };
export function backoffFor(consecutiveFailures: number): number;
export const BACKOFF_MS = [30_000, 60_000, 300_000, 900_000];
export const MAX_CONSECUTIVE_FAILURES = 10;
export const MIN_INTERVAL_MINUTES = 5;
export const MAX_CATCH_UP_LAG_MS = 24 * 60 * 60 * 1000;
export const MAX_RECENT_RUNS = 20;
```

---

## 5 执行

### 5.1 启动（v2 新增，v1 缺失）

```ts
// instrumentation.ts（仓库根目录，Next 16 官方文件约定）
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startAutomationRunner } = await import("./lib/automation-runner");
  startAutomationRunner();          // 不 await 首次 tick：register 会拖慢服务就绪
}
```

三重保险：

1. `instrumentation.ts` 的 `register()`（Next 文档：每个 server 实例**一次**，`register` 完成前不接请求 —— 所以只做"起定时器"，不做首次 tick）。
2. `GET /api/workbench/status` / `GET /api/automations` 里调 `ensureAutomationRunner()`（幂等）—— 覆盖 `instrumentation` 不被加载的宿主。
3. `bin/pi-web.js` 在端口就绪后打一次本机 warm-up（复用既有就绪探测），把"服务起来了但 runner 没起"变成可观测的一步。

**build 期不许跑**：`if (process.env.NEXT_PHASE === "phase-production-build") return;`（route 模块在 `next build` 会被求值）。**验收**：克隆里 `npm run build`，`automations.json` 的 mtime 不变、无 tick 日志。

### 5.2 一次 tick

```
tick(now):
 1. 读 store（1s 内缓存）
 2. 取 state === "active" 且 nextRunAt <= now，按 nextRunAt 升序
 3. 并发闸门（§5.3）
 4. claim(task)：同步 read-modify-write，写 lastStatus="running" + runId（写成功才算 claim）
 5. 执行 run（§5.4）
 6. 结算：lastStatus / lastErrorCode / durationMs / recentRuns / nextRunAt（成功失败都写）
 7. 不 destroy wrapper（§5.6）
```

`setInterval(tick, 15_000).unref()`；`globalThis.__piAutomationRunner` 单例（模块级变量撑不过 HMR）；首次 tick 前跑 `recoverInterrupted()` + `catchUpOnce()` + `reconcileSchedules()`。

### 5.3 并发闸门（v2 改写，v1 会自锁）

```ts
MAX_CONCURRENT_AUTOMATION_RUNS = 2;
// 人类在跑 = 所有 busy wrapper − automation 自己的会话
const humanRunning = getRunningRpcSessionIds({ exclude: automationSessionIds() });
const cap = humanRunning.length > 0 ? 1 : MAX_CONCURRENT_AUTOMATION_RUNS;
```

`lib/rpc-manager.ts` 的 `getRunningRpcSessionIds()` 增加可选排除集；`automationSessionIds()` 由 runner 维护（正在跑的 task 的 `sessionId` 集合）。

**断言**：一个 automation run 在跑时，人类并发判定仍为 `0`（这条单测就是为 F5 存在的）。

### 5.4 会话：新建还是复用

| 情况 | 行为 |
|---|---|
| `sessionId` 为空（首次） | 走 `lib/session-create.ts` 的共享函数（从 `app/api/agent/new/route.ts:27-92` 抽出）：`tempKey = __new__<uuid>` → `startRpcSession(tempKey, "", cwd, toolNames)` → `allowFileRoot(cwd)` → `sessionName = "⏱ <task.name>"` + `createdBy: "automation"`（session meta）→ `bumpSessionIndex`/`bumpProjectIndex`；成功后把 `realSessionId` 写回任务 |
| `sessionId` 存在但文件没了 | `failed` + `session_missing`，**不自动重建**（重建会静默丢历史） |
| 浏览器正在这个会话里跑 | `failed` + `session_busy`，本轮跳过，不影响下一槽（`isSessionBusyError`，`lib/rpc-manager.ts:141`） |

**结果落点 = 复用同一会话 + 追加**（pi 没有 `replace_previous_turn` 语义，那个词属于 wisp）。上下文增长交给 pi 的 autoCompaction；`recentRuns[].sessionId` 让用户能接手。计划 v1 的 D5「覆盖上一轮」作废。

### 5.5 等待 settle（v2 新增公共 API，**信号优先级已实测**）

`AgentSessionWrapper` 新增：

```ts
/** 等某一次 prompt run 落定。超时自己结算（并 abort 一次），**不**等事件。 */
waitForRunSettled(runId: number, timeoutMs: number): Promise<"settled" | "error" | "timeout">;
```

实现要点（每条都有 C0 实测支撑，见 §12）：

- **主信号是 `prompt_done` / `prompt_error`，不是 `agent_settled`。** 实测：
  `prompt_admitted(1)` → `prompt_done(1)` → `agent_settled`；其中 `agent_settled` 到达时
  `finishPromptRun()` 已经跑过，所以它**不带 `__runId`**（`undefined`）。如果它在运行中途到达，
  `forwardEvent()` 才会注入 `__runId`。⇒ 用它做“提前结束”没问题，**只快不慢、且必须按 runId 匹配**，
  但**不能**把它当作唯一信号。
- **超时必须自己结算。** 实测：`send("abort")` 之后**一个事件都不发**（只看到 `prompt_admitted`；
  `prompt_error` 分支在 `abortedPromptRunId === promptRunId` 时直接 return）。所以
  `waitForRunSettled` 在超时时自己 `abort` 一次并立即 resolve `"timeout"` —— 任何“abort 后再等一个
  事件”的写法都会挂到 timeout 之外。
- 订阅 wrapper 自己的事件流（`onEvent`），**不读 `inner`**；可单测。
  单测注意：`send({type:"prompt"})` 只在 SDK 调用 `options.preflightResult()` 后才返回 `{runId}`，
  所以假会话**必须**调它，否则 await 永久挂起（这条把一个既有的探针路由打挂了，见 `docs/tech-debt.md` §27）。
- `RUN_TIMEOUT_MS = 8 * 60 * 1000`（人的等待上限；理由不再引用 idle timer，见 E4）。

### 5.6 收尾不 destroy（v2 改，v1 会踢人）

`destroy()` 会向 listeners 直发 `session_detached`（AGENTS「Wrapper lifetime ≠ transport lifetime」），浏览器会判定连接终止并重连。而 idle timer 在 busy 期间自我重排、结算后 10 分钟自然淘汰 —— 已经是我们想要的收尾。

⇒ runner **不**调 `destroy()`。省一次踢人，也少一处状态机。

### 5.7 工具集（fail-closed）

| `tools` | 工具集 | 何时允许 |
|---|---|---|
| `read-only`（默认） | `read, grep, find, ls` | 永远允许 |
| `full` | 沿用项目 preset | 仅当 `task.tools === "full"` **且** `getProjectTrustStatus(cwd, agentDir).trusted === true`；否则**降级为 read-only** 并记 `lastErrorCode = "downgraded"` |

降级必须留痕（否则用户以为任务是全权的）。与子 agent capability ceiling 同思路，但**不**复用 `lib/subagent-ceiling-*`（那是给 pi-subagents 的进程内注册表用的）。

### 5.8 prompt 构造

```
<automation task="每日进展汇总">
（用户写的 prompt 原文）
</automation>
```

不注入人格、不加"你是定时任务"。包一层只为会话里可辨认。

---

## 6 幂等与自愈

### 6.1 启动三步（每进程一次）

1. `recoverInterrupted()`：`lastStatus === "running"` → **无条件** `interrupted`、`consecutiveFailures += 1`、
   `nextRunAt = now + backoffFor(新失败数)`（v2 初稿写的 `2 × RUN_TIMEOUT_MS` 窗口是错的：自愈只在启动跑一次，
   「崩溃 → 16 分钟内重启」的任务会永久卡在 `running`，`selectDueTasks` 永远跳过它、也没有任何错误码。
   实测：kill -9 后重启 40 秒，任务仍是 `running`、`consecutiveFailures` 还是 0。
   0 是安全的，因为启动时刚拿到单实例锁 —— 不可能有本应用的运行还在飞）
2. `catchUpOnce()`：§4 的补跑，每任务最多一次
3. `reconcileSchedules()`：**只修坏值**（缺失 / 无法解析 / 超出容忍窗口），
   任何窗口内（`min(间隔, 15min)`）的未来值都保留 —— 否则它会把第 1 步刚算出的退避值覆盖成网格槽，
   退避表在每次重启后都变成装饰品（实测：恢复写了 now+30s，对账改成下一个 5 分钟槽）

共同原则：**只修状态，不删任何东西**。

### 6.2 单实例

`~/.pi/agent/automations.lock`（`{ pid, startedAt, version }`）：

- 启动时读；pid 活着（`process.kill(pid, 0)`）→ 本进程 runner 不启动，端点暴露 `lockHolder: "other"`（状态条显示"另一实例在运行任务"，`muted`）
- pid 死了 → 接管并重写
- `SIGINT`/`SIGTERM`/`beforeExit` → 删锁；崩溃留下的锁靠 **pid 探测**回收（不靠 `startedAt` 超时）

不做：`flock` 与接管竞态 —— 记为债，与 `docs/tech-debt.md` §25（models.json 跨进程写者）同一类。

---

## 7 失败分类（封闭集）

| `errorCode` | 触发 | 计入 `consecutiveFailures` | 文案 |
|---|---|---|---|
| `timeout` | 8 分钟未 settle | 是 | 运行超时 |
| `provider_error` | `prompt_error` / agent 报错 | 是 | 模型调用失败 |
| `prompt_rejected` | `send` 抛 preflight 拒绝 | 是 | 提示词被拒绝 |
| `session_busy` | 会话正被浏览器使用 | **否** | 会话占用中，已跳过 |
| `session_missing` | `sessionId` 指向的文件不存在 | **否** | 任务会话已丢失 |
| `cwd_missing` | `task.cwd` 不存在或不在允许根内 | 是（且不再重试直到被编辑） | 项目目录不可用 |
| `downgraded` | `full` 因未信任被降级 | 否 | 已降级为只读工具 |
| `interrupted` | 进程在运行中死亡 | 是 | 上次运行被中断 |
| `internal` | 其余（写盘失败等） | 是 | 内部错误 |

规则：**只有"值得再试一次"的失败才推进退避**。`session_busy` 连 10 次也不该把任务禁掉。

文案表放 `lib/automation-error.ts`（纯函数），路由只回 code，UI 本地化 —— 与 `lib/model-selection-error.ts` 一致。

---

## 8 路由契约

| 路由 | 方法 | 请求 | 响应 | 错误 |
|---|---|---|---|---|
| `/api/automations` | GET | — | `{ tasks: TaskSummary[] }`（含 `recentRuns` ≤ 20） | 500 |
| `/api/automations/[id]` | PATCH | `{ state?: "active"\|"paused", name?, schedule?, tools? }` | `{ task }` | 404 `TASK_NOT_FOUND`；400 `INVALID_SCHEDULE` |
| `/api/automations/[id]` | DELETE | — | `{ success: true }`（**不删**它绑定的会话文件） | 404 |
| `/api/automations/[id]/run` | POST | — | `{ success: true }`（异步启动） | 409 `ALREADY_RUNNING` / **409 `TASK_NOT_ACTIVE`** / 409 `AUTOMATION_LOCKED` / 400 `CWD_MISSING` / 404 `TASK_NOT_FOUND` |
| `/api/workbench/status` | GET | `?cwd=` | 见 status-design-v2 §4 | 500 |

- 全部 `session` 类（`lib/api-auth.ts` 兜底），**不得**进 `PUBLIC_PATHS`；同一 commit 补 `lib/api-auth.test.mjs` 4 条分类断言。
- **没有 `POST /api/automations`**（v2 裁决 F12）：C 阶段只读。创建走 `annovibe` CLI 或手写 JSON；模型可调用的创建工具是**下一个包**，不是 C。
- `run` 是"启动"不是"等待"（同步等会让一次 8 分钟的运行挂住 HTTP 连接）。
- **`TASK_NOT_ACTIVE`（409）是 C4 的实现里加的第五个码**：`paused` / `disabled` 的任务确实存在，
  而 §2.1 说 `paused` 永不 claim —— 用一个「正在运行」的码去描述一个**没在跑**的任务，是让状态词
  自说自话。若以后要收回，合并进 `ALREADY_RUNNING` 是一行映射。
- `CWD_MISSING` 有两条通道（已知且刻意）：`run` 路由用同步 `statSync` 判目录在不在（→ 400）；
  「目录在、但不在允许根内」只能由异步的允许根复查发现，于是走**运行结算**的 `cwd_missing`（计一次失败）。
  同一个码两种后果，是因为"允许根"是异步 API（`isProjectCwdAllowed`）。
- 错误一律 `apiErrorResponse(error, { context })`。

---

## 9 可观测性

`~/.pi/agent/automation-audit.jsonl`：**一次运行一行**，`lib/subagent-audit.ts` 同款纪律（best-effort、超 1 MiB 写一条 `audit_disabled` 标记后停止）。

```jsonc
{ "at": "2026-11-10T01:00:03.120Z", "taskId": "0f0a1c2e", "status": "ok", "errorCode": null,
  "durationMs": 41200, "turns": 3, "sessionId": "01a1c60e", "catchUp": false, "tools": "read-only" }
```

**不写 prompt**（`~/.pi/agent` 可被本应用读取且无脱敏出口；权威副本在任务文件与会话 JSONL 里）。`taskId` 用前 8 位。

---

## 10 安全

| 面 | 规则 |
|---|---|
| `cwd` | 创建/编辑时过 `isProjectCwdAllowed(cwd)`（`lib/file-access.ts:154`，realpath）；运行时再查 `existsSync` + 允许根。**手写 JSON 也必须先把项目注册过**（`POST /api/projects`，或在这个应用里打开过它）——允许根来自「有会话的 cwd + 项目注册表 + `~/pi-cwd-*` + `allowFileRoot()`」，一个从没在这应用里打开过的目录会得到 `cwd_missing`（实测：手工验收脚本第一版就踩到了） |
| 项目信任 | `tools: "full"` 需要信任；未信任 → 降级 + 留痕（§5.7） |
| prompt 注入 | 无人值守会执行模型给的任何工具调用 ⇒ 用**更窄的工具集**解决，不是更严的提示词；默认 `read-only` |
| 凭据类 | 四个路由全落 `session` 类；不发明第二套授权 |
| 写盘 | `0600` + 原子写；`automations.json` / `.lock` 都不经 `/api/files`，不加 `file-access` root |
| 日志 | 审计行不含 prompt；错误只回封闭码；`ANNOVIBE_VERBOSE_ERRORS` 也不放 prompt 进 `detail` |

---

## 11 测试（单一来源）

| 层 | 文件 | 新增 | 内容 |
|---|---|---|---|
| 纯函数 | `lib/automation-schedule.test.mjs` | 9 | interval 不漂移 / daily 本地墙钟 / DST 日 / 漏 5 槽只补一次 / 超 24h 不补 / `MIN_INTERVAL_MINUTES` / backoff 表 / 10 次后保持最大退避 / 非法 hour 拒绝 |
| 存储 | `lib/automation-store.test.mjs` | 7 | 空文件 / 损坏拒绝写回 / 原子写 + `0600`（**测试必须显式设 umask**，`022` 才能验出 chmod 的必要性）/ caps / 未知字段保留 / `nextRunAt` 自洽 / `recentRuns` 截断 |
| runner 决策 | `lib/automation-runner.test.mjs` | 6 | claim 只成功一次 / `session_busy` 不计失败 / `disabled` 不 claim / `recoverInterrupted` / `catchUpOnce` / **并发闸门排除自身**（E5） |
| settle | `lib/rpc-manager-settle.test.mjs` | 3 | `prompt_done` → settled / `prompt_error` → error / 超时 → timeout + abort 被调用 |
| 文案 | `lib/automation-error.test.mjs` | 2 | 每个 code 都有文案 / 未知码落 `internal` |
| 凭据 | `lib/api-auth.test.mjs` | 4 | 四个路径 `classifyApiPath === "session"` |
| API | `scripts/api-smoke.mjs` | 4 | 401 / 200 / PATCH 非法 schedule 400 / run 在跑 409 |
| 浏览器 | `scripts/ui-smoke.mjs` | 1 | 列表渲染 + 暂停切换 + "上次失败"文案可见 |

`npm test` 合计 **+31**（9 + 7 + 6 + 3 + 2 + 4）。与 plan-v2 §5 的 C 行一致；`test:api` 的 +4 是另一层黑盒断言（401 / 200 / PATCH 400 / run 409），不与之折抵。

手动验收（写进 `docs/manual-verify-checklist.md`）：

1. 手写 `interval: 5` → 两次运行、`recentRuns` 两条、`nextRunAt` 不漂移
2. `kill -9` 在 running 中途 → 重启后 `interrupted`，不双跑
3. 关服务 3 小时 → 只补一次（`catchUp: true`）
4. 未信任项目 + `tools: "full"` → `downgraded` 且实际只读（用一个会写文件的 prompt 验证：文件没出现）
5. **不打开任何页面**，5 分钟任务按时跑（F14 / E6 的验收）

---

## 12 里程碑

### 12.0 C0 实测结论（2026-11-11，已在克隆里做完）

方法：克隆里加一个 `ANNOVIBE_ENABLE_SMOKE=1` 门控的临时探针路由（`app/api/smoke/c0`），
里面放**抽取后的 `lib/session-create.ts`** 与一个**可控假会话**（同 `/api/smoke/prompt-admission` 的形状）。
测完即删除，未进仓库。

| # | 问题 | 实测结果 | 结论 |
|---|---|---|---|
| 1 | `startRpcSession()` 在 route 之外是否安全 | 在 `setTimeout` 回调里调用共享的创建函数：`ok:true`，`elapsedMs:38`，会话文件已物化（首行 `type:"session"`），并出现在 `/api/sessions?cwd=` 里、名字为 `⏱ c0 probe` | **安全**。runner 可以建会话，`allowFileRoot` + `bumpSessionIndex`/`bumpProjectIndex` 在请求外同样生效 |
| 2 | 等 settle 用哪个信号 | `prompt_admitted(1)` → `prompt_done(1)`（61ms）→ `agent_settled`（112ms，**无 runId**）；若 `agent_settled` 在运行中到达则由 `forwardEvent()` 注入 `__runId`；`prompt_done` 之后 `isBusy()=false`、phase `idle` | 主信号 = `prompt_done`/`prompt_error`；`agent_settled` 只做提前量 |
| 2b | abort 之后有没有事件 | **一个都没有**（只有 `prompt_admitted`）；`isBusy()=false` | 超时路径必须**自己**结算，不能等 abort 的回声 |
| 3 | `next build` 会不会执行 `register()` | build 后 marker 不存在；`next start` 后恰好一行 `NEXT_RUNTIME=nodejs NEXT_PHASE=-`（后续请求不增加） | `instrumentation.ts` 是正确启动点；`NEXT_PHASE` 判断只对路由懒启动那条兜底有用 |
| 4 | 保存设置会不会碰 `automations.json` | 只调 `writeAnnoVibeSettings()`：`automations.json` 的 sha256 与 mtime **完全不变**，`annovibe-settings.json` 变；`automations.json` 权限保持 `600` | 独立文件成立 |
| 5 | 状态条会不会打成轮询风暴 | 0.8.208 的 smoke 反向断言：稳定后 30 秒内新增 `/api/workbench/status` 请求 **0**（`baseline=21 after=21`） | 已验，不必重测 |
| 6 | 崩溃重启会不会把任务卡死 | kill -9 运行中 → 重启：**初版会永久卡在 `running`**（16 分钟窗口 + 只启动跑一次）；改成启动时 `staleMs = 0` 后：`interrupted` + `fails:1` + `nextRunAt = now + 30s`，退避到期自动重试并**复用同一会话** | 已修，见 §6.1 |
| 7 | 结算后 `lastStatus` 与 `lastErrorCode` 会不会自相矛盾 | 会：`claimTask` 不清旧错误码 ⇒ `running` + `interrupted` 同时上屏（状态条会把上次失败当这次结论） | 已修，`claimTask` 现在清 `lastErrorCode` |

附带发现（不在 C 范围，已记进 `docs/tech-debt.md` §27）：`app/api/smoke/prompt-admission` 与
`scripts/smoke_prompt_admission.py` 自 pi 1.4 引入 `preflightResult()` 后**永久挂起**（curl 10s 无响应）——
它的假会话不调用该回调，而 `send({"prompt"})` 现在要等它。

---

| 步 | 内容 | 前置 |
|---|---|---|
| C0 | 五项实测（plan-v1 §8），结论写进本文件 | — ✅ 已完成，见 §12.0 |
| C1 | `automation-schedule` + `automation-store` + 单测 | C0 |
| C2 | `lib/session-create.ts` 抽取 + `waitForRunSettled()` + `getRunningRpcSessionIds({exclude})` | C0 |
| C3 | `automation-runner` + 锁 + 自愈三步 + `instrumentation.ts` | C1 C2 |
| C4 | 四个路由 + api-auth / api-smoke 断言 | C3 |
| C5 | 状态条自动化行接上 | C4 + B |
| C6 | `ui-smoke` 一条 + 手动验收清单 + 审计文件 | C5 |

---

## 13 待决策（默认值：照此执行，不阻塞）

| # | 问题 | 默认 |
|---|---|---|
| DECIDE-1 | 任务会话是否进侧栏 | **进**，`sessionName` 前缀 `⏱` + session meta 的 `createdBy: "automation"`；前者给人看（CLI 也在用），后者给 UI 判类型（重命名杀不掉它） |
| DECIDE-2 | 默认工具集 `read-only` 是否太保守 | 保持 `read-only`；`full` 是显式开关 + 需要项目信任。无人值守的写盘/执行是唯一不可逆的风险面 |
| DECIDE-3 | 创建入口 | 首期：手写 JSON + `annovibe automation add`；工具下一期 |
| DECIDE-4 | 补跑窗口 24h | 保持；按任务覆写（`catchUpWindowHours`）留到有真实需求 |

---

## 14 与状态条的接口

```jsonc
{ "automation": { "total": 3, "active": 2, "nextRunAt": "…", "lastStatus": "ok",
                  "lastErrorCode": null, "overdue": false,
                  "lockHolder": "self" | "other" | "none" } | null }
```

`overdue` = `nextRunAt < now − 2 × 期望间隔`（interval 用 `minutes`，daily 用 24h），**服务端算**（客户端不重算，避免时钟偏差）。它比 `lastStatus` 更能发现"runner 根本没在跑"。

**不返回**：任务名、prompt、任务 cwd、会话 id（`/api/automations` GET 才返回 prompt 与 name —— 它是编辑器；两个端点各写各的最小化断言，见 plan-v2 F17）。
