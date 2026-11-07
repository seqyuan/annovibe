# 子 agent 三层方案：观察 → 控制 → 治理

> 日期：2026-11-05 · 基线：`0.8.185`（`main == origin/main`）· 状态：**待评审后开工**
>
> 本文件是**三份子方案审核后的合并版**。三份原始子方案（各由独立 pi 进程产出，互不通信）位于：
> - A（观察层，两份独立稿，后者自带 4 点分歧裁决）：`/tmp/subagent-plans/plan-A.md`（1,355 行）
> - B（控制层）：`/tmp/subagent-plans/plan-B.md`（610 行）
> - C（语义与治理层）：`/tmp/subagent-plans/plan-C.md`（653 行）
>
> 合并不是拼接：§2 记录**裁决**（采纳 / 修正 / 否决）与理由；§8 记录**动手前必须先实测的 6 件事**。
> 三份方案的原始证据（`文件:行号`、实测数字）在本文件中被保留，但**凡是三份都未实测的结论，一律降级为假设**。

---

## 0 一句话

子 agent 这件事，AnnoVibe 缺的不是 UI，是**三层各缺一条**：缺一条把磁盘上已有的事实读过来的路（观察）、
缺一条把命令送到扩展去的路（控制）、缺一条让"父关掉的工具子也开不了"的路（治理）。
三份子方案独立得出的最一致的结论是：**子会话不进侧栏、不加 `file-access` roots、不改 `api-auth` 分类**——
这三条不要在这次工作里被顺手破掉。

---

## 1 事实基线（本次实测，可直接引用）

### 1.1 磁盘布局（pi-subagents 0.84.0 写的，AnnoVibe 全都没读）

| 路径 | 内容 | 稳定性 |
|---|---|---|
| `~/.pi/agent/sessions/--<cwd>--/<ts>_<uuid>.jsonl` | 父会话（pi 的 JSONL） | 高 |
| `…/<父 base>/<runGroupId>/run-<N>/session.jsonl` | 全新子会话（`getSubagentSessionRoot()` + `sessionDirForIndex()`） | **中**：未写进 docs，属实现细节 |
| `…/<父 base>/forks/<runDir>/<ts>_<uuid>.jsonl` | fork-context 子会话 | **低**：本机无样本 |
| `…/subagent-artifacts/<runId>_<agent>[_<idx>]_{input,output,meta,transcript}.*` | 每步产物 | 中：**7 天按龄清理**（`DEFAULT_ARTIFACT_CONFIG.cleanupDays = 7`） |
| `<tmp>/pi-subagents-<uid>/async-subagent-runs/<id>/status.json` | background 运行状态 | 低：temp、24 h、跨 agent-dir 共享 → **不读** |

真实样本（本机）：`--…-annovibe--/2026-11-02T02-13-59-074Z_01a19a08…/9d14247a…/run-0/session.jsonl`
= **734,545 B / 159 行**，首行 `type:"session"`，`parentSession` 指回父文件；
`subagent-artifacts/` 下 **13 组** `_meta.json`（共 87 KB），其中一条 `exitCode:-2 / detached:true`。

**两个必须记住的坑**：
1. **目录名 ≠ 会话 id**：目录 `9d14247a…`，其 `session.jsonl` 首行 `id` 是 `01a19b36…`。
   所以子会话**只能用目录枚举定位**，任何"用 `resolveSessionPath(headerId)` 找子会话"的写法都是错的，要写进代码注释。
2. **header 的 `parentSession` 不可靠**：同机上有的子会话带、有的不带；`session_info.name` 也跨版本改过。
   所以**分类靠路径形状，header 只做亲缘校验**（§2 采纳 C 的判定顺序）。

### 1.2 父会话 transcript 已经有足够做用量行的数据

`toolResult.message.details` 实测包含：`mode / runId / context / totalChildUsage / totalCost / artifacts{dir,files[]}
/ results[{index,agent,task,sessionId,exitCode,usage{input,output,cacheRead,cacheWrite,cost,turns},model,thinking,
outputState,progressSummary{toolCount,tokens,durationMs},artifactPaths{…},finalOutput,acceptance,detached}]`。
**也实测到一条没有 `details.results` 的 `subagent` toolResult** → 解析必须防御。

`meta.json` 的 `task` 与 `input.md` 都是 `[prompt redacted]`（`PROMPT_REDACTED`）→ **磁盘上的任务文本是脱敏的**；
任务文本只能来自客户端 tool-call 的 `input.task`。

### 1.3 扩展的两个公开面（我已独立核实，不是转述）

| 面 | 事实 | 我核实的证据 |
|---|---|---|
| **进程内 RPC 总线** | 方法 `ping/status/manage/spawn/steer/interrupt/stop/resume/cost`；事件 `subagent:async-started / async-complete / process-terminal / child-status / jobs-changed / control-event / steering-notice` | `pi-subagents/docs/extension-api.md:96-183`、`src/extension/rpc.js:592-651` |
| **SDK 侧可注入总线** | `createEventBus` 由 pi SDK 导出；`resourceLoaderOptions.eventBus?: EventBus` 存在 | `pi-coding-agent/dist/index.d.ts:7`、`dist/core/resource-loader.d.ts:74` |
| **能力上限（ceiling）** | `registerSubagentCapabilityCeiling({sessionId, source, ceiling})` → `{update, dispose}`；`ceiling` 字段 `allowedTools / allowedAgents / denyExtensions`；按 `ctx.sessionManager.getSessionId()` 注册；取交集并单调传播到嵌套与 async 子会话 | `pi-subagents/src/api/capability-ceiling.d.ts:1-52`、`src/runs/shared/capability-ceiling.d.ts:3-13` |
| **安装版本** | `0.84.0`（ceiling 按 session id 查询的修复在 `0.83.1`，本项目满足） | `~/.pi/agent/npm/node_modules/pi-subagents/package.json` |

### 1.4 现有 UI 的三个静默缺陷（可复现）

1. `omitted` 解析出来但从不进摘要（`lib/subagent-widget.ts:182-185` vs `:211-237`）→ 超过 20 条 lane 时 chip 静默少数。
2. `mergeSnapshotRuns()` 用 `parentId` **覆盖** `runId`（`lib/subagent-run.ts:81`）→ 覆盖掉的正是钻取键。
3. `exitCode === -2`（detached receipt）被 `runStatusFromResult()` 判成 `failed`（`components/SubagentPanel.tsx:105`）。

---

## 2 三份子方案的裁决

### 2.1 三份一致同意的（直接采信）

- 子会话**不进侧栏**、不纳入 `listSessions` 扫描（`lib/session-reader.ts:153-154` 保持只扫顶层）。
- **不加** `lib/file-access.ts` 的 roots（加了等于把 `~/.pi/agent/auth.json`、`models.json` 变成 `/api/files` 可读）。
- **不改** `lib/api-auth.ts` 分类（`/api/sessions/*` 与 `/api/agent/[id]` 都已在 `session` 类，`lib/api-auth.ts:78`）。
- 钻取**不**用 `getSessionEntries()` / `buildSessionContext()` 全量解析（734 KB → 718 KB 响应、33 ms）。
- 用量行是**一行字符串**的唯一格式化处，不散落在组件里。

### 2.2 采纳与修正

| # | 议题 | 子方案主张 | 裁决 | 理由 |
|---|---|---|---|---|
| 1 | 时间线读法 | A1：复用 `resolveSessionTailPage()`；A2：自建有界反向投影 | **采 A2** | A2 实测 `limit=50` 返回 **90 条 / 348,887 B**（turn 对齐溢出 `ALIGN_MAX_EXTRA=40`，`lib/session-tail.ts:23`），且会写坏主会话的 skeleton LRU（`MAX_SKELETON_FILES=16`，`:26`）。A2 的 `limit=40` = **15,824 B / 7.39 ms / 1 chunk** |
| 2 | `view=session`（看完整子会话） | A1 提供 | **否决** | 与"子会话不进侧栏、不可 fork"冲突；要做得整块 P3 另议（A2 自己也这么判） |
| 3 | 用量行数据源 | A1：`meta.json` 为主；A2：父会话 `details` 为主、`meta` 兜底 | **采 A2**，并加一条：**P1 起改由 `cost` RPC 作权威值** | `details` 零额外读盘且天然按会话归属；`meta` 是扁平目录要按 `parentSessionId` 过滤；`cost` 是扩展自己的官方口径（含 async 子会话、`unresolvedAsyncChildren` 下界语义） |
| 4 | 成员集键 | A1：runId 或 meta 文件名前缀（双形态）；A2：`runId` + 整数 `child` + header 亲缘校验 | **采 A2** | 单键 + 亲缘校验更难写错；双形态建议做成规范化而不是双索引 |
| 5 | 控制面挂载 | B 给两条路：inline factory / 注入自有 `eventBus`，推荐后者 | **采后者** | 我已核实 `createEventBus` 导出与 `resourceLoaderOptions.eventBus`；且不需要跨 reload 持有 `pi` 引用（B 的 §5.0 对比表成立） |
| 6 | 控制面可见范围 | B：只控 background async 运行 | **采纳，但修正 B 的一句措辞** | B 说"foreground 拿不到 runId"只在**流式**成立：落盘后父会话 `details.runId` 是有的（§1.2 实测 4 条）。所以 runId 是**延迟可得**——按钮应在 reload 后出现，而不是永不出现 |
| 7 | 四类会话 | C：`root / fork / subagent / unknown`，路径形状优先，判定不出不猜 | **采纳**，并补一条：`origin === "subagent"` 的条目在 `/api/sessions` **不返回**（类型保留），`test:api` 断言 `origin` 只可能是 root/fork | 与 §2.1 第一条一致；否则将来谁把嵌套目录纳入列表，`buildSessionTree` 会把它当 root 静默显示 |
| 8 | 父工具授权 → 子 agent | C：`allowedTools = 父 active tools` 直接启用 | **改为两阶段：先 dry-run 一版，再 enforce** | 失败形态是"agent 因 ceiling 冲突**启动失败**"（fail-closed，C 自己引的 `docs/agents.md:483`）。在单机工作台上这是硬中断，必须先在审计里看到"会删掉哪些工具" |
| 9 | 审计写点 | C：`tool_execution_start` 同步 `appendFileSync` | **采纳位置，改写入方式** | 那是事件热路径；改 `setImmediate` 延迟写 + 1 MiB 封顶 + `off` 状态不写 |
| 10 | 三份都改 `createAgentSessionServices` 选项 | B 加 bus、C 加 factory | **合并为单一装配点** `lib/subagent-integration.ts` | 否则两个人各改一遍 `lib/rpc-manager.ts:1863` 的 `extensionFactories` 与 options，必然冲突 |
| 11 | `stop` vs "不做 DeepSeek 续跑" | B 提供 `steer/interrupt/stop`；C §9 拒绝 `send_message/interrupt_agent/list_agents` | **不冲突，写进边界** | B 控的是**扩展管理的 async run**（不产生新会话、不改侧栏、无 watch-only 子会话 UI）；C 拒的是**用户直接对话子会话**。两者语义不同，实现时不得互相扩张 |

### 2.3 否决（不做）

见 §9。三份方案共提出 9 条明确拒绝，合并去重后 7 条，其中 2 条（Halo 的 per-call gate、Wisp 的 digest watermark）
被结论为"只借一句话，不借机制"。

### 2.4 我对三条关键前提的独立复核

1. `createEventBus` / `resourceLoaderOptions.eventBus` —— **成立**（§1.3 第二行）。
2. ceiling 的导出面与 `registerSubagentCapabilityCeiling` 签名 —— **成立**（§1.3 第三行）。
3. `ALIGN_MAX_EXTRA` / `MAX_SKELETON_FILES` / `readLinesBackward` / `scanTopLevelFields` 的行号 —— **成立**
   （`lib/session-tail.ts:20,23,26,180,354`）。

**仍未被任何人验证的地基**：§8 第 1 条（dynamic import 的模块实例与扩展 loader 加载的实例是否共享
`globalThis` 注册表）。这一条决定 ceiling 方案能不能成立，必须在 S13 的第一个验收里实测。

---

## 3 目标形态

```
                    ┌─────────────────────────── 浏览器 ───────────────────────────┐
                    │ SubagentPanel / SubagentRunDetail / 控件（能力门控）          │
                    └───────┬───────────────────────────────┬──────────────────────┘
                     GET 列表/钻取                 POST subagent_* + SSE 事件
                            │                               │
┌───────────────────────────▼───────────────────────────────▼──────────────────────┐
│ Next 服务端                                                                       │
│  /api/sessions/[id]/subagents[/runId]   ← 反向行投影读子会话（P0，零 AgentSession）│
│  /api/agent/[id]  subagent_* 命令       → subagent-control-box                    │
│  SSE: subagent_activity / subagent_child_status（transient，不入 replay 环）       │
│                                                                                   │
│  lib/subagent-integration.ts  ← 唯一装配点                                        │
│     ├─ 自有 EventBus  ──→ lib/subagent-rpc-client.ts ──→ 扩展的 RPC 总线           │
│     └─ inline factory ──→ lib/subagent-ceiling-*  ──→ 扩展的 capability ceiling   │
└───────────────────────────┬───────────────────────────────────────────────────────┘
                            │ 同进程（wrapper 内）
┌───────────────────────────▼───────────────────────────────────────────────────────┐
│ pi-subagents 0.84.0                                                               │
│   foreground 子会话（同进程）        background 子会话（detached runner 进程）      │
│   · 父 turn abort 才能停             · steer/interrupt/stop 走跨进程文件收件箱      │
│   · 无浏览器可见 runId（流式中）      · async run id 全程可见                       │
└───────────────────────────────────────────────────────────────────────────────────┘
```

**三层各管什么**（写死，防止越界）：

| 层 | 只做 | 绝不做 |
|---|---|---|
| P0 观察 | 读磁盘 + 已有 transcript；`GET` only | 任何写路由、任何 `AgentSession` 唤醒、任何 SSE 流 |
| P1 控制 | 对 **async run** 发 steer/interrupt/stop，读 `cost` | 续聊子会话、改子会话上下文、自动 resume 父 turn |
| P2 治理 | 类型化四类会话、容器/深度呈现、ceiling、审计一行 | 板子/总线/worktree/外部后端/per-call gate |

---

## 4 阶段与步骤

每步独立可提交、可回滚。`→` 表示前后依赖；同一阶段内标 `‖` 的可并行。

### P0 观察层

**S1 会话四分类（纯函数，零运行时风险）**
- 新增 `lib/session-origin.ts`：`classifySessionOrigin({filePath, sessionsRoot, parentSession})`
  → `{origin: root|fork|subagent|unknown, reason}`。判定顺序：路径段形状优先（`run-<N>/session.jsonl`、
  含 `forks` 段），header 只做辅证；非绝对路径直接 `unknown`。
- 改 `lib/types.ts` `SessionInfo` 加 `origin`；`lib/session-reader.ts:274-292` 现算（**不进 projection cache**）；
  `lib/session-sidebar-model.ts:77` 建边条件收成 `origin === "fork" && parentSessionId`。
- 新增 `lib/session-origin.test.mjs`（≥8 例，含 Windows 分隔符与两种子会话布局）。
- **验收**：`npm test` 782 → 790；`test:api` 93 → 94（`GET /api/sessions` 的 `origin` ∈ {root,fork}）；`tsc` 干净。

**S2 目录/元数据层（纯函数）**
- 新增 `lib/subagent-artifacts.ts`：`resolveSubagentLayout()` / `listRunDirNames()`（成员集，需显式排除
  `subagent-artifacts` 目录）/ `readArtifactMetas()`（按 `parentSessionId` 过滤、单文件 ≤4 KB 用 `readSync`）/
  `locateChildSession()`（成员集 → 候选路径 → `realpathForSecurity()` + `isExistingPathWithinRoots()` →
  header `parentSession` 亲缘校验）。
- 新增 `lib/subagent-artifacts.test.mjs`（16 例，含符号链接越界、header 指向别的会话、篡改 runId）。
- **验收**：`npm test` +16；无 route 改动。

**S3 时间线投影层 + 基准脚本**
- 新增 `lib/subagent-timeline.ts`：`projectTimeline(file, {limit, offset})`，用 `readLinesBackward()`
  （`lib/session-tail.ts:180`）+ `scanTopLevelFields()`（`:354`）处理 >64 KB 巨行；**不写 skeleton 缓存**。
- 上界：`limit ≤ 100`、单条预览 ≤ 240 字符、`MAX_TIMELINE_CHARS = 64 KB`、`MAX_TIMELINE_BYTES_READ = 4 MB`。
- 新增 `scripts/bench-subagent-open.mjs`（仿 `bench-session-open.mjs`）+ `package.json` 脚本 `bench:subagent-open`。
- **验收**：`limit=40` 响应 ≤ 32 KB、`bytesRead ≤ 2 chunk`、服务端 ≤ 10 ms；夹具文件 < 30 KB（**不要把 734 KB 提交进仓库**）。

**S4 列表路由**
- 新增 `app/api/sessions/[id]/subagents/route.ts`（`resolveSessionPath()` → 404；进程内 memo 键含三处 mtime）。
- `lib/types.ts` 加 `SubagentUsage / SubagentChildSummary / SubagentDiskRun / SubagentRunsResponse`。
- **验收**：真实会话 `curl` 200 且 `runs[0].usage` 就位；`test:api` 29a–29b。

**S5 钻取路由**
- 新增 `app/api/sessions/[id]/subagents/[runId]/route.ts`：`child` 整数、`view ∈ {timeline,output,full}`、
  `limit ≤ 100`、`maxOutputBytes ≤ 65536`；错误码 `INVALID_RUN_ID|INVALID_LIMIT|INVALID_VIEW|SESSION_NOT_FOUND|RUN_NOT_FOUND`。
- 响应**不含任何绝对路径**；`type:"image"` 只置 `hasMedia`，永不拷 base64。
- **验收**：734 KB 真实子会话 `limit=40` < 32 KB / < 10 ms；`test:api` 29c–29f。
  **不要**断言 `!body.includes("data:image")`——实测一条 `grep` 结果里就带着 `app/smoke/page.tsx` 的内联
  SVG data URL（真实用户内容，不是图片载荷）。要钉的是"没有图片 block 的 `data` 被拷出来"：构造一条带
  `{type:"image", data:"…"}` 的夹具，断言响应里 `hasMedia === true` 且不含那段 base64 的前 32 个字符。

**S6 用量行（纯逻辑 + 面板一行）**
- `extractSubagentRuns` / `mergeSubagentDetails` / `runStatusFromResult` 从 `components/SubagentPanel.tsx:72-170`
  **搬到 `lib/subagent-run.ts`**（`npm test` 只扫 `lib/**/*.test.mjs`）。
- 新增 `lib/subagent-run-format.ts`：`formatRunUsageLine()`（复用 `lib/format-tokens.ts:15`）；
  合并顺序 `mergeSubagentRuns(mergeSnapshotRuns(extract, snapshot), diskRuns)`——`diskRuns` **只补字段不改 status**。
- **验收**：面板行出现 `· 91 tools · 115k→56k tok · 6m12s · exit 0`；`npm test` +16。

**S7 诚实呈现修复**
- `omitted` 进摘要（顺序 `running · failed · queued · complete · +N not shown`，**在第一次 `slice` 前拼入**，
  否则 20+ lane 时正好被截掉——这正是当前成因）。
- `lib/subagent-run.ts:81` `runId: parentId` → `parentNodeId` + 新增 `nodeId`（保留"只数叶子"口径）。
- `exitCode === -2` → `detached: true, status: "unknown"`，**不要**把非 0 全渲染成 failed。
- **验收**：22 lane 时 chip 显示 `… +2 not shown`；`PathList` 的 `run` 显示真实 uuid；`npm test` +4。

**S8 前端钻取接线**
- 新增 `hooks/useSubagentRuns.ts`（`enabled` 才拉；running 时 3 s `setTimeout` 链、不用 `setInterval`；
  详情关闭即 `AbortController.abort()`；caller 回调进 `useRef`，见 AGENTS "identity-stable"）。
- 新增 `components/SubagentRunDetail.tsx`（时间线 / 输出两页 + `加载更早`；**不复用 `MessageView`**——
  那会把整条消息（含 base64）拉回，抵消 S3/S5 的全部收益）。
- `SubagentFloatingPanel` 抽屉宽度 250 → 560（详情打开时）；`MessageList.tsx:335-341` 传 `sessionId`。
- **验收**：`smoke:ui` 62 → 65；手动：运行中 3 s 自动追新，关闭面板后 DevTools 零请求。

### P1 控制层

**S9 装配层 + RPC 客户端（纯函数）**
- 新增 `lib/subagent-integration.ts`：**唯一**改 `lib/rpc-manager.ts:1863` 的地方——注入
  `createEventBus()` 到 `resourceLoaderOptions.eventBus`，并注册 ceiling factory。**禁止任何第二处再注入 bus**
  （否则同会话两个 bridge → 一个请求两条应答）。
- 新增 `lib/subagent-rpc-client.ts`：`request(method, params, {timeoutMs})`，`randomUUID()` →
  `bus.on("…reply:<id>")` → 首条合法应答即结算并退订 → 超时 reject；`dispose()` 让 in-flight 立即失败。
  **零值导入**（只 `import type`），保证 `npm test` 可直接加载。
- 超时预算：`ping` 1.5 s、`status` 4 s、`cost` 6 s、`steer/interrupt/stop` 15 s。
- **验收**：`lib/subagent-rpc-client.test.mjs` 7 条（含"重复应答只取第一条"、"每次请求都退订"）。

**S10 六条命令 + 服务端投影**
- 新增 `lib/subagent-control-box.ts`（能力只来自 `ready`/`ping`，**不猜版本号**；`ping.session.sessionId`
  不匹配 → `stale-context`；订阅在首次 `status` **之前**）。
- 命令（`POST /api/agent/[id]`，**全部不进 `IDLE_GATED_COMMANDS`**）：`subagent_capabilities / _status /
  _steer / _interrupt / _stop / _cost`。**先校验、后 RPC**（字段校验离线可断言）；**拒绝 `dir` 参数**
  （等价于让浏览器指定任意 async 运行目录）。
- 白名单投影：`ping.session.{cwd,sessionFile}`、`stop.data.asyncDir`、`cost.children[].sessionFile` **永不出服务端**；
  RPC `error.message` 过 `redactSubagentText()`（去绝对路径 + 2 KB 截断）后才 `expose`。
- **语义钉死**：`stop` 回包 `state:"stopping"` 是**受理回执，不是终止证明**，UI 永不因它显示 `stopped`。
- **验收**：`test:api` +6（29g–29l：无 cookie 401、跨站 403、空 `message` 422、多余 `dir` 422、
  未安装时 501 + 闭合 `code`、响应体无 `/tmp/` 绝对路径）。

**S11 SSE 事件 + 客户端控件**
- 服务端新增 `emitTransient()`：**不走 `forwardEvent()`**（它会 `recordRuntimeEvent()` 刷新 `lastEventAtMs`
  并塞进 200 条 replay 环，`lib/rpc-manager.ts:397-406`、`:491-497`）。只转发
  `jobs-changed / child-status / async-complete` 三个，其余不转发。
- 客户端：`lib/agent-event-model.ts` 加 `delegate-subagent` effect（与 `extension_ui_request` 同模式，不写 `AgentEventState`）；
  `hooks/useAgentSession.ts:1221` 的活跃时钟**必须排除**这两个新类型，否则 25 s stall 自愈被每秒 activity 永久续命。
- 新增 `lib/subagent-control.ts`（`deriveRowActions` 能力 × 状态矩阵；`stopping` 只能被**权威终态**清除，60 s 超时降级）。
- 控件：`stop` 走 `window.confirm`（与 fork 一致）、`steer` 行内 textarea、成本行标"下界"当
  `unresolvedAsyncChildren > 0`；`capabilities.available === false` 时**整块不渲染**（未装插件的体验与今天完全一致）。
- **验收**：`smoke:ui` +3（能力在 → 有 stop；能力缺失 → `data-testid="subagent-stop"` 计数 0；
  点 stop 后显示 stopping 而非 stopped）；真 RPC 往返**不进 CI**（需凭据/网络），走 `docs/manual-verify-checklist.md`。

### P2 治理层

**S12 容器 / 深度 / 预算呈现**
- 新增 `lib/subagent-tree-model.ts`：`buildSubagentRows()` 保留容器节点（`kind: "workflow"` 行不给 agent 芯片）、
  缩进按 depth、`parentLabel/childLabel` 只做**显示名**（不改 id——id 是扩展的所有物）。
- `lib/render-limits.ts` 追加 4 个面板常量；空 section 打印 `None.`（缺席 ≠ 没有）。
- **验收**：`smoke:ui` +3（嵌套 2 层 + `+N` 提示 + 容器行无 agent 芯片）。

**S13 ceiling dry-run（只观测，不强制）**
- 新增 `lib/subagent-ceiling-model.ts`（纯）：`buildSubagentCeiling(activeToolNames)` → `{allowedTools, denyExtensions}`；
  `ceilingChanged(a, b)`。
- 新增 `lib/subagent-ceiling-runtime.ts`：`getPiSubagentsStatus()` 不 ready → no-op；`version < 0.83.1` → no-op + 一次 warn；
  解析 `pi-subagents/capability-ceiling`（`exports` 已核实 → `bundle/capability-ceiling.js`），运行时 dynamic import。
- **`ANNOVIBE_SUBAGENT_CEILING = off | dry-run | enforce`，默认 `dry-run` 一版**：dry-run 只写审计
  （`policy: "dry-run"` + `wouldRemoveTools`），**不注册** ceiling。
- **验收**：`lib/subagent-ceiling-*.test.mjs`（版本门槛三例 + 解析失败不抛 + 纯函数 4 例）；
  手动一条：`/smoke` 起一个真 subagent，看到审计行。**这一步就是 §8 第 1 条地基的实测点。**

**S14 ceiling enforce（一次发布）**
- 打开 `enforce`：`allowedTools = [...new Set(父 active tools)].sort()`；`denyExtensions = !projectTrusted`
  （只对后台子会话有效，前台子会话从不加载 ambient 扩展——正好是"未受信时该关的那一半"）。
- `set_tools` 成功后 `handle.update()`；`destroy()` 里 `handle.dispose()`（否则同 session id 重开继承旧 ceiling）。
- **CHANGELOG 必须能被搜到**（行为变化：以前父关工具完全不约束子 agent）。
- **验收**：手动 checklist 两条（父禁 `read` 后，需要 `read` 的 agent **明确失败**且错误可读；
  MCP 依赖型 agent **不丢 MCP 工具**——`mcp:` 选择器不受 `allowedTools` 约束是读源码得来的，必须实测）。

**S15 纪律落文档**
- `AGENTS.md` 新增 4 条 trap（§5）；`docs/adr/0006-subagent-output-never-auto-injected.md`；
  `docs/tech-debt.md` 2 条（foreground 子 agent 无流式 runId；pi-subagents `<0.83.1` 时 ceiling 不生效）；
  `docs/prompts/00-context-primer.md` / `docs/NEXT-SESSION-HANDOFF.md` 门禁数字同 commit 更新。
- 新增 `lib/subagent-context-discipline.test.mjs`：源码扫描，禁止在 P0 route 里出现 `appendMessage` /
  `SessionManager.open`，禁止在 P1 里出现 `dir` 参数透传。
- **验收**：`npm test` 全绿；文档互链有效；`grep` 无死链。

---

## 5 必须写进 `AGENTS.md` 的 4 条（本次工作的产物，防后人破坏）

1. **子会话是第三种会话**：`root / fork / subagent / unknown` 由**路径形状**判定（`lib/session-origin.ts`），
   header 的 `parentSession` 只做亲缘校验。子会话**不进侧栏**、不进 `listSessions`、不进 `file-access` roots。
   目录名 ≠ 会话 id（`9d14247a…` 的 header id 是 `01a19b36…`），子会话只能按目录枚举定位。
2. **子 agent 事件是 transient，不是 runtime 事件**：`subagent_activity` / `subagent_child_status`
   **不得**走 `forwardEvent()`、**不得**进 replay 环、**不得**刷新客户端 stall 时钟。
   违反了就是"半截回复再也不自愈"——与 0.8.141 的请求风暴是同族事故。
3. **一个会话只能有一个 EventBus**：由 `lib/subagent-integration.ts` 注入。任何第二处注入都让同会话出现两个
   bridge → 一个请求两条应答。ceiling 与 bus 都在这**一个**装配点落地。
4. **子 agent 的输出默认不进父上下文**：只有用户展开时才拉，且拉的是有界预览（240 字 / 32 KB），不是完整消息。

---

## 6 测试与门禁增量（估算，实现时以脚本输出为准）

| 门禁 | 现状 | P0 | P1 | P2 | 估算终值 |
|---|---|---|---|---|---|
| `npm test` | 782 | +54 | +22 | +18 | ~876 |
| `npm run test:api` | 93 | +10 | +6 | +1 | ~110 |
| `npm run smoke:ui` | 62（--many 300 为 65） | +3 | +3 | +3 | ~71 |

**诚实说明**：真 RPC 往返与真 ceiling 生效**测不到**在 CI 里（fixture 的 throwaway agent dir 没有 pi-subagents，
装它需要网络与凭据）。它们由单测（fake bus / fake registry）+ 手工 checklist 覆盖。
**不要在 PR 描述里声称 CI 钉住了这两条。**

---

## 7 风险登记（按严重度）

| # | 风险 | 触发条件 | 缓解 |
|---|---|---|---|
| 1 | ceiling 的 `Symbol.for` 注册表在我们的 dynamic import 与扩展 loader 之间**不共享** | S13/S14 | 先 dry-run；S13 第一个验收就是实测它；不成立则 ceiling 整块降级为"文档约束 + 审计观测" |
| 2 | ceiling 导致 agent **启动失败**（父关工具 → 子缺必需工具） | S14 | dry-run 一版先看审计；`ANNOVIBE_SUBAGENT_CEILING=off` 可现场关；CHANGELOG 明写 |
| 3 | 子 agent 事件污染流式自愈 | S11 | `isSubagentControlEvent()` 单测 + `smoke:ui` 断点；AGENTS 第 2 条 |
| 4 | 目录布局是扩展实现细节，升级后 route 静默 404 | 任何 P0 step | 刻意 fail-closed（不猜、不 glob、不递归搜全库）；用量行数据来自父会话 `details`，与本条解耦 |
| 5 | `appendFileSync` 在 `tool_execution_start` 热路径阻塞 | S13 | `setImmediate` 延迟 + 单行 ≤512 B + 1 MiB 封顶 + `off` 不写 |
| 6 | 钻取的 4 MB 反向读上限在并发 3 个详情时拖慢其它请求 | S5 | Node 单线程；S5 必须压一次 10 并发再定上限 |
| 7 | artifacts 7 天后被清理 → 输出页 `no-artifact` | 常态 | 时间线仍可用（子会话文件不受 artifacts 清理影响）；UI 降级文案固定 |

---

## 8 动手前必须先实测的 6 件事

1. **`globalThis` 注册表跨模块实例共享**（决定 ceiling 成立与否）。方法：S13 起一个真 subagent，看子会话实际工具集。
2. **fork-context 子会话布局**：本机无样本（`find ~/.pi/agent/sessions -maxdepth 3 -type d -name forks` 为空）。
   跑一次 `context: "fork"` 的 subagent，确认目录名/文件名/header。若 header 不带 `parentSession`，
   forks 分支的安全校验要降级成"必须命中 `readdirSync(forksDir)`"并单独立 tech-debt。
3. **多子节点产物命名**：13 个 meta 全是 `_0_`；`parallel`/`chain`/`workflow` 的 `_<idx>_` 只靠读代码。
4. **async（detached）子会话落点**：async 用 runner 进程里的 `parentSessionFile`，可能落到别处。
5. **`tool_execution_start.args` 是否带 `agent / action / tasks`**：SDK 类型是 `any`，内容未实测。
   拿不到就写 `action:"other"`、`agent:"(unnamed)"`——**审计允许信息少，不允许信息假**。
6. **`mcp:` 选择器不受 `allowedTools` 约束**（读源码得来）：若错了，依赖 MCP 的 agent 会静默丢工具。

---

## 9 不做（合并三份，去重后 7 条）

| 拒绝 | 一句话理由 |
|---|---|
| Halo 的 message bus / blackboard / checks / digest watermark **全套** | 前提是"多成员、多会话、跨机器、每 turn 一个 driver"；我们是单机单 wrapper、10 分钟 idle 就销毁、多 tab 共享同一 AgentSession。板子会随 wrapper 消失，还会造出第二个真相源。**只借三条形状**：审计一行、摘要是指针、空节打印 `None.` |
| Halo 的 **per-call** delegation gate 本体 | 我们没有"借来的 turn"。实现它要 tool 级 hook，会与 pi 自己的授权层形成两个真相。**只借一句话：能删就删（ceiling），不靠模型配合** |
| Wisp 的 git worktree 隔离 | 每个 worktree 都要 `allowFileRoot()`，"哪些路径可写"从进程级常量变成随子 agent 增长的集合——而文件删除/重命名是 `docs/tech-debt.md` §19 记着的最脆处；且 tab 的 viewer state 与工作区记忆都以 cwd 为键。何况我们连"写并行"都还没做 |
| Wisp 的 background 完成 + 自动 resume 父 turn | 自动 resume = 替用户发一条 message，绕过 `activePromptRunId` 与 409 `SESSION_BUSY` 的归属语义，还会打乱 `prompt` 失败回填输入框的分支 |
| DeepSeek 的 `subagentCatalog` **session 事件** | 要往 pi 的 JSONL 加外来 entry type；`isContextEntry()` 一旦与 SDK 不同步，`entryIds[idx]` 全错位——本项目代价最高的已知失败模式。需要的信息我们已经有了 |
| DeepSeek 的 provider 注册表 / ACP / Codex / Claude Code 外部后端 | 把凭据与模型选择搬到我们进程之外，`ModelRuntime` 的 credential store、`invalidateModelsCache()`、能力驱动的 auth 列表都管不到；`test:api` 的凭据矩阵会失真 |
| 把子会话纳入侧栏 / 允许用户在子会话里对话（watch-only 之外的写） | 会让父指针含义被稀释、分页 `total` 失真、`session-reparent.ts` 要处理第三种父关系。真要做是"父作用域按需拉取"，另立 P3 |

---

## 10 附录

- 三份子方案原文：`/tmp/subagent-plans/plan-{A,B,C}.md`（含被否决的方案细节与全部实测命令输出）。
- 关键外部文档：`pi-subagents/docs/{extension-api,observability,configuration,agents,tool-reference}.md`；
  `docs/subsystems/subagent.md`（DeepSeek）；`docs/agent-delegation.md`（Wisp）；
  `src/main/apps/runtime/team/DESIGN.md`、`src/main/apps/runtime/delegation-gate.ts`（Halo）。
- 本方案的取舍依据全部来自 `AGENTS.md` 与 `docs/tech-debt.md` 的既有条目；若二者冲突，以事故换来的那条为准。

---

## 11 进度与审核记录

### 已落地

| 步 | 提交内容 | 测试 | 审核结论 |
|---|---|---|---|
| **S1** | `lib/session-origin.ts`（+153）、`lib/session-origin.test.mjs`（12 例）、`SessionInfo.origin`（必填）、`lib/session-reader.ts` 现算、`buildSessionTree` 只在 `origin === "fork"` 建边 | 782 → 794 | 通过（补 4 处构造点，见下） |
| **S2** | `lib/subagent-artifacts.ts`（+590）、`lib/subagent-artifacts.test.mjs`（24 例） | 794 → 818 | 通过（改 3 处，见下） |

当前门禁：`npm test` **818 / 818**、`node_modules/.bin/tsc --noEmit` **0**、`npm run lint` 干净。
`test:api` / `smoke:ui` **未动**（S1/S2 不新增路由与 UI）。

### 审核发现并已修（不是子 agent 的自述，是复核后的改动）

1. **`origin` 必填把 `tsc` 打红 4 处**（`app/smoke/session-stream/page.tsx:34`、`components/AppShell.tsx:418`、
   `hooks/useAgentSession.ts:1416`/`:1616`）。S1 如实上报了、并按"不改越界文件"的约束没动——判断正确，但
   `tsc` 干净是发版硬规则，必须我补：新建会话 → `"root"`，本地 fork 出来的会话 → `"fork"`，smoke 夹具 → `"root"`。
2. **`locateChildSession()` 的 `run-*` 枚举没有上界**：成员集被 `MAX_RUNS` 封顶，但 run 目录内部那次
   `readdirSync` 没有。已按 `MAX_CHILDREN` 封顶（forks 文件名枚举同样封顶）。
3. **`forks` family 的自我授权**：family root 原先只取 `realpath(<runRoot>/forks/<runId>)` 当容器根，
   若该目录是**指向树外**的符号链接，它自己的目标就成了自己的授权根。现在每个 family root 还必须在
   `realpath(<runRoot>)` 之内。回归测试 `locateChildSession rejects a forks root that resolves outside the
   parent directory` 已实测：**关掉这条检查它必红，打开必绿**（不是"写了就算"）。
   顺带记录了第一层防线：`Dirent.isDirectory()` 对符号链接为 false，所以链接型的 run group 根本进不了成员集。

### 审核后保留的已知限制

- **fork-only 的 run 无法钻取**：`listRunDirNames()` 刻意排除 `forks`，所以 `<runRoot>/forks/<runId>/` 只有在
  同 id 还拥有 run group 目录时才可达。这是 fail-closed，等 §8.2 实测 fork 布局后再决定是否放宽。
- `readArtifactMetas()` 的 `parentSessionId` 是父会话 **uuid**（不是路径）——S4 的 route 必须先解析 header id。

### 下一步（S3 起）

`lib/subagent-timeline.ts` + `scripts/bench-subagent-open.mjs`（S3），然后列表路由（S4）、钻取路由（S5）。
S3 起才会出现第一条新路由，`test:api` 的门禁数字从那时开始变。

### S3 / S4（2026-11-05 夜）

| 步 | 提交内容 | 测试 | 审核结论 |
|---|---|---|---|
| **S3** | `lib/subagent-timeline.ts`（413）、`lib/subagent-timeline.test.mjs`（20 例）、`scripts/bench-subagent-open.mjs`（218）、`package.json` 一条 `bench:subagent-open` | 818 → 838 | 通过 |
| **S4** | `lib/subagent-runs.ts`（289）、`lib/subagent-runs.test.mjs`（15 例）、`app/api/sessions/[id]/subagents/route.ts`（182）、`lib/types.ts` 响应类型、`lib/api-auth.test.mjs` +1 | 838 → 853 | 通过（改 3 处，见下） |

当前门禁：`npm test` **853 / 853**、`tsc` **0**、`lint` 干净、`node scripts/bench-subagent-open.mjs` 退出 0。
`test:api` / `smoke:ui` 仍未动（S5 才需要）。

**真机端到端（不是估算）**：拿本机一个真实父会话（13 个 run 目录、13 个 meta）跑数据层——
13 runs / 13 metas / 0 errors / 13 个 child 全部 `hasSession` / **12.6 ms** / 响应 **7.8 KB**；
拿一个 734,545 B 的真实子会话跑时间线——`limit=40` → **40 items / 9,289 B / 6.39 ms / 1 chunk**，
`limit=100` → 22,159 B / 13.13 ms / 2 chunk，`degraded` 为 null，`truncated` 与 `hasMedia` 都按预期。

### S3/S4 审核发现并已修

1. **`MAX_META_BYTES = 4096` 把真实数据丢掉 77%**（最严重的一条，只有真机端到端才看得见）：本机 13 个
   `*_meta.json` 里有 **10 个是 7.5–12.4 KB**（`launchResolvedExtensions` / `acceptance` / `usage` 撑大），
   于是列表对 10 个 run 显示"无 agent、无 model、无 usage"，而数据就在磁盘上。改为 **32 KB**
   （仍封顶：超限只读 4 KB 前缀后拒收）。修后 13/13 命中、0 errors。**这个数字是我拍的，测试没覆盖真实尺寸——
   已写进常量注释，谁再改必须拿真机样本说事。**
2. **`omitted.children` 靠解析错误文案**（`meta-scan-truncated:<n>`）：正是本项目禁止的"从文案反推结构化字段"。
   `readArtifactMetas()` 现在直接返回 `truncatedFiles: number`，错误串只为日志保留。
3. **列表 memo 的键不含每个 run 目录的 mtime**：子会话落进已有 run group 时不改变 `runRoot` / `artifactsDir`
   的 mtime，而 `artifactDir: "temp"` 时 artifacts 目录永不出现 → `hasSession: false` 会被缓存住。
   键里加入 `runDirSignature()`（≤50 次 `statSync`）；mtime 仍先于内容读取，方向安全。

保留的已知限制（S5 要知道）：页内一条 >4 MB 的行会吃光字节预算（该页只剩 1 条，翻页要重读整行）；
`entry` 类行没有 `text`（`compaction` / `session_info` / `model_change`），详情页必须给它们一个可读样式；
同一 `childIndex` 可能有多条 meta；纯 fork-context 子会话在列表层仍不可达（fail-closed，等 §8.2 实测）。

### S5 / S6（2026-11-05 深夜）

| 步 | 提交内容 | 测试 | 审核结论 |
|---|---|---|---|
| **S5** | `app/api/sessions/[id]/subagents/[runId]/route.ts`（~300）、`lib/subagent-output.ts`（+测试 6 例）、`lib/types.ts` 响应类型、`scripts/api-smoke.mjs` 追加 30a–30d（**未运行**） | 853 → 872 | 通过 |
| **S6** | `lib/subagent-run.ts`（搬家 `extractSubagentRuns` 三件套 + 扩字段 + 三处语义修复）、`lib/subagent-run-format.ts`（+8 例）、`lib/subagent-widget.ts`（`omitted` 进摘要）、`SubagentPanel.tsx` 接线 | 872 → 894 | 通过（改 2 处，见下） |

当前门禁：`npm test` **894 / 894**、`tsc` 0、`lint` 干净、`node --check scripts/api-smoke.mjs` 通过、`bench:subagent-open` 退出 0。
**`npm run test:api` 仍未跑**（需要 production build，会打断正在运行的 dev server）——30a–30d 已写但未验证。

**真机端到端**：617,583 B 的真实子会话，`locateChildSession` → 40 条时间线 → `output.md` 尾部 =
响应 **14.3 KB / 4.2 ms / 1 chunk**；用量行实测
`worker · deepseek/deepseek-flash:high · 89 tools · 100k→34k tok · 15m46s · exit 0`。
父会话 682 条消息里抽出 **22 行** run（其中 13 条完成、1 条 `running / detached`、9 条真实失败）。

### S5/S6 审核发现并已修

1. **`locateChildSession()` 会替补一个没被要求的兄弟子节点**（S5 在路由层挡了一次，但根因在我的模块）：
   原来在 `run-<childIndex>` 缺失时会回退到**任意** `run-*`，于是"只有 `run-0` 的 run"被问 `child=3` 时会返回
   `run-0` 的时间线——摘要为 null、内容却是别人的。改为**仅当该 run 只有一个子目录时**才回退（真正的索引不一致场景），
   多个兄弟时索引就是有意义的，错答比不答更坏。测试是钉死的：把守卫去掉它必红。
2. **`subagent({action:"status"})` 被当成 run 渲染**：这是一句"查询"，不是一次运行。真机会话里 31 行有 **18 行**
   是幻影，其中 8 行是这类查询（回复 "Tool subagent not found" 就变成 `failed` 行，把真 run 埋掉）。
   现在：带 `action` 且未点名任何工作（`agent`/`chain`/`tasks`/`workflow`）的调用**不进列表**；点名了工作的照常是 run。
   修后 31 → 22 行，剩下的 9 条 failed 是真失败（当初扩展还没装）。

### S5/S6 上报的偏离，裁决结果

| 偏离 | 裁决 |
|---|---|
| S5：成员集取「run 目录名 ∪ meta 的 runId」，让"有 meta 但目录已清理"的 run 不 404 | **采纳**（`runId` 只作集合成员，取路径时 `locateChildSession` 会重做成员集 + 容器 + 亲缘校验） |
| S5：`degraded:"empty"` 在响应闭集里没有对应值，用 `fileBytes === 0` 承载 | **采纳**（把空文件标成 `unreadable` 是假话） |
| S5：`child` 未被该 run 枚举时不调 `locateChildSession`，直接 `no-session` | **采纳**，但根因已在上面第 1 条修掉，这层保留为双保险 |
| S5：`view=full` 实测 36.5 KB，超过"≤32 KB" | **采纳并修正验收口径**：32 KB 是**时间线**预算；`full` = 时间线 + 最多 32 KB 输出，worst case ≈ 54 KB。S7 的两页 UI 必须按页取 `view=timeline` / `view=output` |
| S5：`readParentSessionId()` 在两个路由里各有一份 | **暂留**，列入 tech-debt（应移进 `lib/subagent-artifacts.ts`，但那是本轮的定稿文件） |
| S6：改了一条既有断言（`runId === "wf"` → `parentNodeId === "wf"`） | **采纳**——那条断言钉的正是要修的缺陷 |
| S6：`formatRunUsageLine` 入参多三个字段（`mode`/`resultCount`/`tokens`） | **采纳**（否则面板今天显示的 `mode`、`N results` 会被静默丢掉） |
| S6：没做 `mergeSubagentRuns(…, diskRuns)` 合成层 | **采纳**，归 S8 hook 接线 |

### 下一步

**S7**（前端钻取：`hooks/useSubagentRuns.ts` + `components/SubagentRunDetail.tsx` + 面板/抽屉接线 + `smoke:ui` 65→68），
然后 **S8**（`diskRuns` 合成层 + 冲突/降级文案），之后才进 P1 控制层（S9–S11）。
`test:api` 的 30a–30d 需要一次 production build 才能验证——**等你许可再跑**（会打断 dev server）。

### S7（前端钻取）与浏览器验证

| 内容 | 结果 |
|---|---|
| `hooks/useSubagentRuns.ts`（414）、`components/SubagentRunDetail.tsx`（398）、`lib/subagent-run.ts` +`mergeSubagentRuns()`、面板/抽屉/MessageList 接线 | 提交 `9e8fcac` |
| `npm test` 902/902、`tsc` 0、`lint` 干净 | 绿 |

**门禁全部在克隆里跑**（`/tmp/annovibe-verify`：`git clone --shared` + 软链 `node_modules`，端口 31299/31234）：
**`test:api` 97/97**（含 30a–30d）、**`smoke:ui` 62/62**、新 drill-down 浏览器探针 **14/14**。
本机 30141 的实例全程未被触碰；仓库 `.next` 未被重建（仍是 2026-10-30 的产物）。

浏览器探针实测（真 Chromium + 真 HTTP）：关着的面板 **0 请求** → 打开 **1 次**列表 → 行显示
`single · deepseek/deepseek-flash:high · 7 tools · 1k→300 tok · 1m15s · exit 0` → 点`详情`发出**一次**
`view=timeline`（**全程无 `view=full`**）→ 时间线出现子 agent 的 `read CHANGELOG.md` 与它的回答 →
切`输出`发出**一次** `view=output` 并渲染 → 切回时间线 **不发请求**（hook 缓存）→ 无页面错误。

### S7 审核发现并已修

**toolCall 行原本什么都不说**：真机时间线读出四十行 `toolCall read` / `toolCall read` / …，无法区分。
`scanContent()` 现在从白名单字段（`file_path`/`path`/`command`/`pattern`/`url`/`query`/`description`/
`notebook_path`）取**目标**作为行文本，空白折叠：`read /Volumes/…/AGENTS.md`。
payload 字段永不进预览（测试断言 `SECRET` 不出现）；`arguments` 与 `input` 两种形状都接受（照 `name`/`toolName`
的既有双读）；一条消息带多个调用时显示 `+N more` 而不是只报第一个。
真机：`limit=40` 由 9,289 B → 10,598 B，仍 1 chunk / 6.6 ms。

### 一条教训（写下来给下一个人）

**手写 JSONL 夹具会静默丢条目**：第一版夹具的 `toolResult` 行少了一个闭合括号，`pi` 的解析器按"跳过坏行"
处理，于是 UI 里 `details.runId` 为空、`详情`按钮永久 disabled。第一轮探针因此**看起来像产品缺陷**。
现在 `scripts/subagent-fixture.py` 用 `json.dumps` 生成每一行，并在结尾**逐行 `json.loads` 自证**——
夹具先证明自己合法，再让人去怀疑产品。

### 下一步（S8）

把 drill-down 的夹具与 14 条断言**收进** `scripts/ui-fixture.sh` + `scripts/ui-smoke.mjs`（现在它们在 `/tmp`），
让 `smoke:ui` 从 62 → 约 68。之后是 P1 控制层 S9（自有 EventBus 装配 + RPC 客户端）。

### S8（把验证收进套件）

| 内容 | 结果 |
|---|---|
| `scripts/subagent-fixture.py` 参数化（`--agent-dir` / `--cwd` / `--cwd-dir-name` / `--session-id` + argv 归一化，argparse 不吃 `-` 开头的值） | 提交 `846022c` |
| `scripts/ui-fixture.sh` 调用它生成 fixture（新会话 id `…b1a6`，不撞 b1a1–b1a5） | 同上 |
| `scripts/ui-smoke.mjs` +6 条断言（62 → 68；`--many` 65 → 71） | 同上 |
| 门禁数字统一到 **902 / 97 / 68 / 71**（`AGENTS.md` / `00-context-primer.md` / `NEXT-SESSION-HANDOFF.md`） | 同上 |

**克隆里两种模式都验过**：普通 `smoke:ui` **68/68**；`--many 300` + `UI_SMOKE_MANY=1` **71/71**。
新断言的 detail 是真观测（`row=SUBAGENTS COMPLETED (1) worker completed single · deepseek/deepseek-flash:high ·
7 tools · 1k→300 tok · 1m15s · exit 0`，`TOOLCALL read CHANGELOG.md`），不是"跑过了"。

**S8 上报但未处理（留给下一次）**：`00-context-primer.md` / `NEXT-SESSION-HANDOFF.md` 原来还写着
`npm test 782` / `test:api 93`，与实测差得远——已在本 commit 一并改成 902 / 97。
`AGENTS.md` 里 smoke 那段"35+12+…=59≠62"的尾注算式本来就对不上，仍未动（属文档债）。

### 现在的状态（P0 全部完成）

| 层 | 状态 |
|---|---|
| 观察（P0 S1–S8） | **完成**：四类会话分类、artifacts 层、时间线投影、列表与钻取两条路由、用量行、诚实呈现、前端钻取、浏览器断言进套件 |
| 控制（P1 S9–S11） | 未开始：自有 `EventBus` 装配 + RPC 客户端 + 六条命令 + transient SSE |
| 治理（P2 S12–S15） | 未开始：容器/深度呈现、ceiling dry-run → enforce、审计、纪律落文档 |

`git log`：`0e67f0d` 观察层三大件 → `8d66553` 钻取 + 三条静默缺陷 → `9e8fcac` 前端钻取 + toolCall 目标 →
`846022c` 断言进套件。工作树干净。

### P1 控制层：后台已落地并**真机验证**（0.8.190 前，未发版）

| 步 | 内容 | 验证 |
|---|---|---|
| **P1-1** | `lib/subagent-rpc-client.ts`（结算纪律：首条应答即退订、重复丢弃、dispose 立断）、`lib/subagent-integration.ts`（**每 wrapper 一条 bus**） | 真扩展 `ping` ✓，能力广告 13 项 ✓，`dispose` 立断 ✓ |
| **P1-2** | `lib/subagent-control-box.ts`、`lib/subagent-control-commands.ts`（六条命令 + 先校验后 RPC）、`lib/subagent-control-projection.ts`（剥绝对路径 / 丢未知字段 / 脱敏文案）、`lib/rpc-manager.ts` +75 行接线 | 真机 HTTP 全链路见下 |

**真机 HTTP 验证**（克隆里的 production build + 独立 agent dir + 真实 `pi-subagents` 软链，端口 31234）：

```
POST subagent_capabilities → available:true, source:"ready", actions×5, events×3
POST subagent_status       → 扩展真回包（mode:management / fleet.totalActive:0 / asyncSnapshot）
POST subagent_cost         → 真实用量账（parent/childTotal/total）
POST get_state             → subagentControl 快照（首次调用即有，说明 ready 事件先到）
POST subagent_steer(空)     → 422 SUBAGENT_INVALID_PARAMS
POST subagent_status(dir)  → 422（拒绝让浏览器指定任意 async 运行目录）
```

**这一步解决了一个此前只有类型级证据的假设**：注入自有 `EventBus` 之后，pi-subagents 的 RPC
**照常注册并且应答**（`status` 返回真数据而不是 `no_active_session`），且会话启动不受影响。
`get_state` 的 `subagentControl` 在第一次调用时就是 `available: true` —— 说明 `ready` 事件先于查询到达，
不需要主动 ping 也能知道能力。

**教训（给自己）**：第一次探针读成 `subagentControl: null`，因为我把 GET `/api/agent/<id>`（只回 `running`）
当成 `get_state` 了。**接口形状要按 POST 命令读，不要按 GET 猜。**

**剩余**：P1-3（transient SSE + 客户端控件 + smoke 断言），之后才能发版——现在的控制面只有 API，没有按钮。

### P1 控制层：完成（0.8.190）

| 步 | 内容 |
|---|---|
| **P1-1** | `lib/subagent-rpc-client.ts`、`lib/subagent-integration.ts`（每 wrapper 一条 bus） |
| **P1-2** | control box / 六条命令 / 投影脱敏 / `rpc-manager` +75 行接线 |
| **P1-3** | `lib/subagent-control.ts`（纯逻辑：事件识别、能力解析、行动作、`stopping` 状态机、成本格式化）、`hooks/useSubagentControl.ts`（面板状态机 + `SubagentControlProvider`）、`emitTransient()` 瞬态通道、`delegate-subagent` effect、能力门控按钮与 steer textarea、`/smoke` 两个 props 驱动区块 + 3 条断言 |

**验证（全部在克隆里，本机实例未碰）**：`npm test` 1015 → **1047**；`smoke:ui` 68 → **71/71**
（`--many 300` 71 → **74/74**）；`tsc`/`lint`/`node --check` 干净。
新增三条浏览器断言的实际输出：

```
stop on a running row moves it to stopping, never stopped | stop buttons=1 state=stopping
a missing capability renders no control buttons at all     | stop=0 controls=0
the expanded row prints a $ cost ledger line               | parent $0.5000 · children $0.2500 · total $0.7500 (下界)
```

**真机 HTTP 复验**（P1-3 之后重跑）：`get_state.subagentControl` 首次调用即
`available:true, source:"ready", actions×5`；`subagent_capabilities` 同；空 `message` / 多余 `dir` 仍 422。

**两条流式护栏（缺一条就是回归）**：
1. `emitTransient()` 不入 replay 环、不刷 `lastEventAtMs` —— `jobs-changed` 每秒一次会把 200 条环挤满，
   重连即 `replay_gap` 整段重载；刷 `lastEventAtMs` 则让 25 s stall 自愈被永久续命。
2. 客户端把这两种类型排除在 `lastStreamActivityAtRef` 之外，且 `reduceAgentEvent` 的 patch 为空
   （不得把 idle 翻成 running）。

**一处规格内的取舍**：`control` 用 React context 下行而不是逐层 prop —— 抽屉由 `MessageList` 渲染，
而 `MessageList` 不在 P1-3 的可改清单里。context 只承载渲染所需的动作与状态，不引入新的请求。

**P1 之后仍未做**：P2 治理层（容器/深度呈现、capability ceiling、审计行、纪律落文档）与 `tech-debt §21`。
