# 定时任务（automation）：设计

> 日期：2026-11-10 · 基线：`0.8.206` · 状态：**设计稿（未开工）** · 关联：`docs/plans/2026-11-10-workbench-automation-plan.md` §5（工作包 C）、`2026-11-10-workbench-status-design.md`
>
> 一句话：一个**进程内的**、**幂等的**、**会自己停下**的排期器 —— 按时把一句话送进一个专属会话，把结果与失败原因写回一行状态，别的一概不做。

---

## 1 边界（先说清楚不做什么）

| 不做 | 理由 |
|---|---|
| cron / RRULE 语法 | 我们还没有第一个定时任务。时区 + DST + 搜索域的复杂度属于"每月第二个周一"的需求，见 `2026-11-10-workbench-automation-plan.md` D7 |
| 系统级守护（systemd / crontab） | 会绕开我们的 auth 与 `PI_CODING_AGENT_DIR` 解析；`bin/pi-web.js` 已经在管进程（`AUTO_RESTART_*`） |
| 任务依赖 / DAG / 重试编排 | YAGNI；失败只做退避 + 自动禁用 |
| UI 创建向导 | 创建交给模型（工具调用）或手改 JSON；UI 只读 + 运行/暂停/删除。理由：两套创建逻辑必然漂移（参照 CodePilot 的 list-only 决定） |
| 跨进程互斥（完整方案） | 单进程假设 + `automations.lock` 的 pid 探测（§6.3）；真正的文件锁记为债 |
| IM / 系统通知推送 | 首期不做。运行结果落在会话里 + 状态条一行；通知通道以后另议（`lib/browser-notifications.ts` 是页面级的，不适用） |

---

## 2 术语与两条状态机

### 2.1 任务（task）

```
            ┌──────────── edit schedule ────────────┐
            ▼                                       │
   active ──pause──▶ paused ──resume──▶ active       │
     │                  │                    │       │
     │ 10 次连续失败      │                    └───────┘
     ▼                  │
  disabled ◀────────────┘（paused 的任务不会跑，也就不会累积失败）
```

- `active`：可被 claim
- `paused`：永不 claim，`nextRunAt` 冻结（恢复时重算，不补跑）
- `disabled`：连续失败 `MAX_CONSECUTIVE_FAILURES = 10` 后自动进入；**只能由人**改回 `active`（改回时清零 `consecutiveFailures`）
- 不做 `completed`：周期任务没有"完成"，`once` 类型首期不支持

### 2.2 一次运行（run）

```
due ──claim──▶ running ──┬─▶ ok
  │                      ├─▶ failed      (errorCode 封闭集, 见 §7)
  │                      ├─▶ timeout     (超 10 min)
  │                      └─▶ interrupted (进程死亡后被下次启动回收)
  └─（claim 失败：别的 tick / 另一个进程已持有）→ 什么都不写
```

**不变量**：任一时刻**一个 task 至多一个 running run**；写 `running` 与写 `runId` 在同一次原子写里完成（否则崩溃后无法判断"这条 running 是谁的"）。

---

## 3 存储

### 3.1 为什么是独立文件

`annovibe-settings.json` 的写法是 `writeAnnoVibeSettings()` 的**全量 read-modify-write**（`lib/annovibe-settings.ts`）。任务表放进去，任何一次"保存设置"都会连带重写任务表，而且无法给任务表单独设 `0600`。所以：

- `~/.pi/agent/automations.json` —— 任务定义（`0600`，原子写）
- 运行历史**内嵌**在该任务的 `recentRuns`（上限 20 条）—— 不为历史另开文件：总量有界（100 任务 × 20 条 ≈ 2000 条小对象），一次读盘就能给状态条一个准确的"上次结果"

### 3.2 形状

```jsonc
{
  "version": 1,
  "tasks": [{
    "id": "0f0a1c2e-…",              // randomUUID
    "name": "每日进展汇总",             // ≤ 80 字
    "cwd": "/Volumes/data/github/seqyuan/annovibe",
    "prompt": "把昨天的提交与失败用例汇总成三段",   // ≤ 8000 字
    "schedule": { "type": "daily", "hour": 9, "minute": 0 },   // 或 { "type": "interval", "minutes": 60 }
    "tools": "read-only",            // "read-only" | "full"（§5.3）
    "state": "active",               // active | paused | disabled
    "sessionId": null,               // 首次运行后固定
    "nextRunAt": "2026-11-11T01:00:00.000Z",
    "lastRunAt": null,
    "lastStatus": null,              // ok | failed | timeout | interrupted | running
    "lastErrorCode": null,
    "consecutiveFailures": 0,
    "createdAt": "…", "updatedAt": "…",
    "recentRuns": [
      { "at": "2026-11-10T01:00:03.120Z", "status": "ok", "durationMs": 41_200, "sessionId": "01a1…", "catchUp": false }
    ]
  }]
}
```

### 3.3 读写的六条规则（每条一个断言）

1. 文件不存在 → `{ version: 1, tasks: [] }`；**损坏 → 抛 `AutomationStoreError`，拒绝写回**（`models-config` 的既有口径：解析失败时不覆盖用户的文件）
2. 写盘走 `writeFileAtomicSync(path, json, 0o600)`（`lib/atomic-file.ts:13`）—— `writeFileSync({ mode })` 会被 umask 吃掉（AGENTS 里那条实测）
3. 上限：`MAX_TASKS = 100`、`MAX_RECENT_RUNS = 20`、`name ≤ 80`、`prompt ≤ 8000`、`MIN_INTERVAL_MINUTES = 5`
4. 未知字段**保留**（前向兼容：老版本读到新字段不该把它删掉）；未知 `schedule.type` 的任务**不跑**且状态显示为 `muted`（不是静默失败）
5. `recentRuns` 只 append + 截断最旧，不改写历史
6. 每次写盘后 `nextRunAt` 必须与 `schedule` 自洽（自检：`nextRunAt > lastRunAt`）

---

## 4 时间语义

### 4.1 两条规则

- **interval**：`nextRunAt = anchor + k × interval`，`k` 取"使结果严格大于 now 的最小值"。锚点是 `createdAt`（或最后一次编辑 `schedule` 的时间），**不是 now** —— 从 now 推进会让每次轮询都漂移（`wisp-science/crates/wisp-store/src/schedules.rs:13-19` 的 `next_slot_after` 就是为此存在）。
- **daily**：`hour/minute` 是**本地墙钟**；`nextRunAt` 用绝对时间戳存（UTC ISO）。跨 DST 的那一天可能 23 或 25 小时，任务仍在本地 `09:00` 触发 —— 所以计算必须走本地时区，不能"上次 + 24h"。

### 4.2 补跑（catch-up）

- 停机期间漏掉的槽**折叠成一次**：启动后跑一次、`recentRuns` 里标 `catchUp: true`，`nextRunAt` 指向**下一个未来槽**（不是"补满漏掉的所有次"）。
- 补跑不越过 `MAX_CATCH_UP_LAG`（默认 24h）：停机超过一天不补，直接跳到下一个未来槽并在 `lastErrorCode = "missed"` 里记一条（`status: ok` 的那次运行会覆盖它 —— 所以 `missed` 只写进 `recentRuns` 的一条 `status: "skipped"` 记录）。
- 选 24h 的理由：一天一次的任务补跑有意义；一小时一次的任务补 24 次没有意义。

### 4.3 时钟

- 全部用注入的 `now()`（`lib/automation-schedule.ts` 的纯函数签名带 `nowMs`），`npm test` 不需要真等。
- 服务器时区变化（用户改了 `TZ` 或跨时区迁移）→ 下一个 tick 重算 `nextRunAt`，不改历史。

---

## 5 执行语义

### 5.1 一次 tick 的七步

```
tick(now):
 1. 读 store（1s 内缓存）
 2. 取 state === "active" 且 nextRunAt <= now 的任务，按 nextRunAt 升序
 3. 全局并发闸门：getRunningRpcSessionIds().length × 也要算（§5.2）
 4. claim(task)：同步 read-modify-write，把 lastStatus="running" + runId 落盘（写成功才算 claim 成功）
 5. 执行 run（§5.3）
 6. 结算：写 lastStatus / lastErrorCode / durationMs / recentRuns / nextRunAt（成功或失败都要写）
 7. destroy wrapper（§5.5）
```

`claim` 必须在**同一次** `writeFileAtomicSync` 里完成 `running` + `runId`：Node 单线程保证了"读—判—写"不会被同进程的另一个 tick 穿插（这正是 `models-config-write` 的 revision 栅栏所依赖的同一条性质）。

### 5.2 并发闸门（两个，都要）

- **单任务**：`lastStatus === "running"` 的任务不参与 claim（由 §3.3 的原子写保证）
- **全局**：`MAX_CONCURRENT_AUTOMATION_RUNS = 2`，并且还要看当前是否有**人**在跑：`getRunningRpcSessionIds()` 非空时，automation 最多只起点 **1** 个。理由：定时任务不该和用户抢模型配额与上下文

### 5.3 会话：新建还是复用

| 情况 | 行为 |
|---|---|
| `sessionId` 为空（首次） | 创建**专属会话**：`cwd` = `task.cwd`，`sessionName` = `⏱ <task.name>`，`deferPrompt: true` 的同一路径（`app/api/agent/new/route.ts:54-91` 那套：`materializeSessionHeader` → `startRpcSession`（`:59`）→ `allowFileRoot`（`:64`）→ `bumpSessionIndex`/`bumpProjectIndex`（`:82`）），成功后把 `sessionId` 写回任务 |
| `sessionId` 存在但文件没了 | 视为损坏：`failed` + `errorCode: "session_missing"`，**不自动重建**（重建会静默丢掉历史；由人决定删任务或清空 `sessionId`） |
| 浏览器正在这个会话里跑 | `failed` + `errorCode: "session_busy"`，本轮跳过，不影响下一槽（`isSessionBusyError` 已存在，`lib/rpc-manager.ts`） |

**会话进不进侧栏**：进。它是用户自己的会话（有 `sessionName`），在侧栏的项目分组里可见 —— 这是"结果落在哪"的答案，也是用户能接手继续对话的入口。任务会话**不隐藏**，但状态条上会标"由任务创建"（`sessionName` 前缀 `⏱` 是唯一的标记，不引入新字段）。

### 5.4 工具集（fail-closed）

无人值守的运行 + 项目未信任 = 不该写盘。默认值：

| `tools` | 工具集 | 何时允许 |
|---|---|---|
| `read-only`（**默认**） | `read, grep, find, ls` | 永远允许 |
| `full` | 不额外收窄（沿用项目 preset） | 仅当 `task.tools === "full"` **且** 项目已信任（`getProjectTrustStatus(cwd).trusted === true`）；否则**降级为 `read-only` 并在 `lastErrorCode = "downgraded"` 记一次** |

这条与子 agent capability ceiling 是同一个思路（"父关掉的，子不能自己打开"），但**不**复用 `lib/subagent-ceiling-*`（那是给 pi-subagents 的进程内注册表用的，我们没有子 agent 这条链路）。这里只是 `startRpcSession` 的 `toolNames` 参数（`lib/rpc-manager.ts:1991`）。

失败要**说出来**而不是静默：降级必须留痕，否则用户会以为"任务是全权的"。

### 5.5 等待 settle 与超时

- 发 prompt：`session.send({ type: "prompt", message: buildPrompt(task) })`。**`send("prompt")` 只在 pi 的同步校验 + 扩展 preflight 接受后才返回**（AGENTS「Prompt admission and queue visibility」），所以"发送成功"是真的被接受了，不是"看起来接受了"。
- 等待：优先 `agent_settled` 事件（pi 0.84+ 已转发，`AGENTS.md`）；退路 `inner.agent.waitForIdle?.()`；两条都超时 → `abort` → `status: "timeout"`。
- 预算：`RUN_TIMEOUT_MS = 10 min`（比 idle timer 的 10 min 略小，避免两个计时器同时想收尾）。
- 结算后 **`destroy()` wrapper**（`lib/rpc-manager.ts:1320`）：既省内存，也避免 idle timer 与下一次运行争同一个 wrapper。会话文件不动 —— runner **不碰** `.jsonl`（`session-reparent.ts` 的教训：全量重写会撕裂文件）。

### 5.6 prompt 的构造

```
<automation task="每日进展汇总">
（用户写的 prompt 原文）
</automation>
```

不注入额外指令、不加"你是定时任务"这类人格提示 —— 任务的语义由用户自己写。包一层标签只是为了**会话里可辨认**（用户接手对话时能看出这一段来自任务）。

---

## 6 幂等与自愈

### 6.1 启动三步（每次进程启动只跑一次）

1. `recoverInterrupted()`：`lastStatus === "running"` 且 `lastRunAt` 早于 `2 × RUN_TIMEOUT_MS` → `status: "interrupted"`、`consecutiveFailures += 1`、`nextRunAt` 重算
2. `catchUpOnce()`：§4.2
3. `reconcileSchedules()`：把 `nextRunAt` 与 `schedule` 重算一遍（时区变了、手改过 JSON 都能自愈）

三者的共同原则：**只修状态，不删除任何东西**。删任务只能由人来。

### 6.2 build 期不许跑

route 模块在 `next build` 阶段会被求值。runner 的启动必须：

```ts
if (process.env.NEXT_PHASE === "phase-production-build") return;
```

并在 `docs/plans/...` §8 的第 3 条里实测（克隆里 `npm run build`，断言 `automations.json` 的 mtime 不变、没有 tick 日志）。

### 6.3 单实例

`~/.pi/agent/automations.lock`：`{ pid, startedAt, version }`。

- 启动时读：pid 活着（`process.kill(pid, 0)`）→ **本进程的 runner 不启动**，并把 `GET /api/workbench/status` 的 `automation.lockHolder: "other"` 暴露出去（状态条显示 `另一实例正在运行任务`）
- pid 死了 → 接管并重写
- 退出（`SIGINT`/`SIGTERM`/`beforeExit`）→ 删锁；**崩溃留下的锁靠 pid 探测回收**（不靠 `startedAt` 超时）

不做的部分：真正的文件锁（`flock`）与非原子接管的竞态 —— 记为债，与 `models.json` 的跨进程写者同一条（`docs/tech-debt.md` §25）。

---

## 7 失败分类（封闭集）

| `errorCode` | 触发 | 是否计入 `consecutiveFailures` | 文案（状态条/列表） |
|---|---|---|---|
| `timeout` | 10 分钟未 settle | 是 | 运行超时 |
| `provider_error` | `prompt_error` / `agentError` | 是 | 模型调用失败 |
| `prompt_rejected` | `send` 抛 preflight 拒绝 | 是 | 提示词被拒绝 |
| `session_busy` | 该会话正在被浏览器使用 | **否** | 会话占用中，已跳过 |
| `session_missing` | `sessionId` 指向的文件不存在 | **否** | 任务会话已丢失 |
| `cwd_missing` | `task.cwd` 不存在或不在允许根内 | 是（且不再重试直到被编辑） | 项目目录不可用 |
| `downgraded` | `full` 因未信任被降级 | 否（不阻断本次运行） | 已降级为只读工具 |
| `interrupted` | 进程在运行中死亡 | 是 | 上次运行被中断 |
| `internal` | 其余（写盘失败等） | 是 | 内部错误 |

规则：**只有"值得再试一次"的失败才推进退避**。`session_busy` 连 10 次也不该把任务禁掉（用户只是在用电脑）。

`errorCode` 与 UI 文案一一对应，文案表放 `lib/automation-error.ts`（纯函数，可测），路由只回 `errorCode`，UI 负责本地化 —— 与 `lib/model-selection-error.ts` 的既有做法一致。

---

## 8 路由契约

| 路由 | 方法 | 请求 | 响应 | 错误 |
|---|---|---|---|---|
| `/api/automations` | GET | — | `{ tasks: TaskSummary[] }`（含 `recentRuns`，最多 20 条） | 500 |
| `/api/automations/[id]` | PATCH | `{ state?: "active"\|"paused", name?, schedule?, tools? }` | `{ task }` | 404 `TASK_NOT_FOUND`、400 `INVALID_SCHEDULE`（`MIN_INTERVAL_MINUTES` 在这里拦） |
| `/api/automations/[id]` | DELETE | — | `{ success: true }` | 404 |
| `/api/automations/[id]/run` | POST | — | `{ success: true }`（异步启动） | 409 `ALREADY_RUNNING`、409 `AUTOMATION_LOCKED`（另一实例持锁）、400 `CWD_MISSING` |
| `/api/workbench/status` | GET | — | 见工作台设计 §6.2 | 500 |

- 全部 `session` 类（`lib/api-auth.ts:72-79` 的兜底），**不得**进 `PUBLIC_PATHS`；同一 commit 补 `lib/api-auth.test.mjs` 的 4 条分类断言（AGENTS 硬规矩）
- 错误一律 `apiErrorResponse(error, { context })`；**不返回** `prompt`、`cwd` 之外的任何路径
- `run` 是"启动"不是"等待"：立即返回，结果通过列表轮询/状态条体现（同步等待会让一次 10 分钟的运行挂住一个 HTTP 连接）

---

## 9 可观测性

`~/.pi/agent/automation-audit.jsonl`：**一次运行一行**，`lib/subagent-audit.ts` 同款纪律（best-effort、写完即弃、超 1 MiB 写一条 `audit_disabled` 标记后停止）。

```jsonc
{ "at": "2026-11-10T01:00:03.120Z", "taskId": "0f0a1c2e", "status": "ok", "errorCode": null,
  "durationMs": 41200, "turns": 3, "sessionId": "01a1c60e", "catchUp": false, "tools": "read-only" }
```

**不写 prompt**（理由与子 agent 审计完全一样：`~/.pi/agent` 可被本应用读取且没有脱敏出口；prompt 的权威副本在任务文件与会话 JSONL 里）。

`taskId` 用前 8 位（够区分、不够定位一个可被枚举的对象）。

---

## 10 安全

| 面 | 规则 |
|---|---|
| `cwd` | 创建/编辑任务时过 `isProjectCwdAllowed(cwd)`（`lib/file-access.ts:154`，realpath）；运行时再查一次 `existsSync` + 允许根（`allowFileRoot` 在创建会话时调用，同 `/api/agent/new`） |
| 项目信任 | `tools: "full"` 需要信任；未信任 → 降级 + 留痕（§5.4） |
| prompt 注入 | 无人值守运行会执行模型给的任何工具调用 → 这是"更窄的工具集"而不是"更严的提示词"要解决的问题；默认 `read-only` 就是这条的答案 |
| 凭据类 | 四个路由全落 `session` 类；不发明第二套授权 |
| 写盘 | `0600` + 原子写；`automations.json` 与 `automations.lock` 都不经 `/api/files`（不加 `file-access` root） |
| 日志 | 审计行不含 prompt；错误只回封闭码；`ANNOVIBE_VERBOSE_ERRORS` 也不放 prompt 进 `detail` |

---

## 11 测试策略

| 层 | 文件 | 断言数 | 内容 |
|---|---|---|---|
| 纯函数 | `lib/automation-schedule.test.mjs` | 9 | interval 不漂移 / daily 本地墙钟 / DST 日 / 漏 5 槽只补一次 / 超 24h 不补 / `MIN_INTERVAL_MINUTES` / backoff 表 / 10 次后保持最大退避 / 非法 hour 拒绝 |
| 存储 | `lib/automation-store.test.mjs` | 7 | 空文件 / 损坏拒绝写回 / 原子写 + `0600` / caps / 未知字段保留 / `nextRunAt` 自洽 / `recentRuns` 截断 |
| runner 决策 | `lib/automation-runner.test.mjs` | 6 | claim 只成功一次（同步） / `session_busy` 不计失败 / `disabled` 不 claim / `recoverInterrupted` / `catchUpOnce` / 全局并发闸门 |
| 文案 | `lib/automation-error.test.mjs` | 2 | 每个 `errorCode` 都有文案 / 未知码落到 `internal` |
| 凭据 | `lib/api-auth.test.mjs` | +4 | 四个路径 `=== "session"` |
| API | `scripts/api-smoke.mjs` | +4 | 401 / 200 且不含 prompt / PATCH 非法 schedule 400 / run 在跑 409 |
| 浏览器 | `scripts/ui-smoke.mjs` | +1 | 列表渲染 + 暂停切换 + "上次失败"文案可见 |

**手动验收（写进 `docs/manual-verify-checklist.md`）**：
1. 手写 `interval: 5` 任务 → 两次运行、`recentRuns` 两条、`nextRunAt` 不漂移
2. `kill -9` 在 running 中途 → 重启后 `interrupted`，不双跑
3. 关服务 3 小时 → 只补一次（`catchUp: true`）
4. 未信任项目 + `tools: "full"` → `downgraded` 且实际只读（用一个会写文件的 prompt 验证：文件没有出现）

---

## 12 里程碑

| 步 | 内容 | 可独立发版 |
|---|---|---|
| C1 | `automation-schedule` + `automation-store` + 单测（无 UI、无 runner） | ✅ 纯地基 |
| C2 | `automation-runner` + 锁 + 自愈三步 + 决策测试 | ✅ 但还看不见 |
| C3 | 四个路由 + `api-auth` / `api-smoke` 断言 | ✅ |
| C4 | 状态条自动化行接上（`automation` 数据来自新端点） | ✅ |
| C5 | `ui-smoke` 一条 + 手动验收清单 + 审计文件 | ✅ |

---

## 13 待决策（开工前需要拍板）

| # | 问题 | 我的建议 |
|---|---|---|
| DECIDE-1 | 任务会话是否进侧栏 | **进**（带 `⏱` 前缀）。不进的话"结果落在哪"就没有答案，用户只能去状态条看一行摘要 |
| DECIDE-2 | 默认工具集 `read-only` 是否太保守（连 `bash` 都不给，很多生信任务需要跑命令） | 保持 `read-only` 作默认；`full` 作为显式开关 + 需要项目信任。理由：无人值守的写盘/执行是唯一不可逆的风险面 |
| DECIDE-3 | 创建入口 | 首期：手改 JSON + `annovibe` CLI 加一个 `automation add` 命令；下一期再加工具（模型调用） |
| DECIDE-4 | 补跑窗口 24h | 保持；按任务可覆写（`catchUpWindowHours`）留到有真实需求再加 |

---

## 14 与工作台状态条的接口

状态条只需要这一段（见 `2026-11-10-workbench-status-design.md` §6.2）：

```jsonc
{ "automation": { "total": 3, "nextRunAt": "…", "lastStatus": "ok", "overdue": false,
                  "lockHolder": "self" | "other" | "none" } }
```

`overdue` 的定义：`nextRunAt < now - 2 × 期望间隔`（interval 用 `minutes`，daily 用 24h）。它比 `lastStatus` 更能发现"runner 根本没在跑"。
