# 审核意见 1：《AnnoVibe 全面审查与修改方案（2026-11-30）》

> 审核对象：`docs/plans/2026-11-30-comprehensive-review-and-remediation-plan.md`（下称「原方案」）
> 审核日期：2026-11-30　基线：工作区 `0.8.222`（`git status` 仅有原方案一个未跟踪文件）
> 方法：逐条对照代码核实 R1–R20 的证据与影响，并在本机复跑只读门禁。**未修改任何项目代码**，
> 未执行 `next build` / `test:api` / `smoke:ui`（主树 30141 有在服务实例，见 §2）。

---

## 0. 总体结论

原方案的问题定位能力不错：**20 条里 13 条机制属实**，其中 R3（widget 自动发 prompt）、
R4（准入期 abort 无栅栏）、R9（发布不消费 preflight）、R11（api-smoke 无断言数闸门）
是真实且值得立刻做的发现。

但**不建议照此施工**，原因有三条结构性问题（§1）与一批事实性偏差（§3）：

1. **与既有台账脱节**。R2 / R13 已经是同目录 `2026-11-30-review-followup-v2.md` 的 WP2 / WP3，
   且 v2 的核实深度明显更高；R20-1 就是 `docs/tech-debt.md` §25；R1 是
   `2026-11-10-automation-design-v2.md` §6.2 明确「记为债」的项。AGENTS.md 要求
   「从 tech-debt 出发，不从 roadmap 出发」，原方案实际上新开了第三份 roadmap。
2. **优先级错位**。两条「升级后才会出现」的问题（R8 dispose、R14 context_edit）
   **在 1.4.0 今天就存在**；一条纯 bug 处理（R7 默认绑定）实际是受 ADR-0005 保护的
   产品决策；一条被放进 P2 文档项（R17 minimatch）其实是**审计门禁自身的规则已被违反**。
3. **部分修改方案不可实现或会引入新缺陷**。R3 的 nonce 方案对「恶意 widget 自己读 nonce」
   无效；R8 照抄 SDK dispose 会**因 `cleanupSessionResources()` 抛错而漏发 `session_detached`**（§4.3 施工更正：原先写的「误杀 fork 新会话」不成立）；R19 的「确认停止后再结算」
   在 abort 不发事件的前提下无法实现。

建议：把原方案降级为**输入材料**，按 §5 的顺序并入 v2 的 WP 体系，而不是并行推进两套计划。

---

## 1. 三条结构性意见

### 1.1 与既有计划 / 技术债台账的关系没有交代

| 原方案条目 | 既有出处 | 处置建议 |
|---|---|---|
| R2 shell 环境密钥 | `2026-11-30-review-followup-v2.md` **WP2**（已实测、已设计） | 并入 WP2，不重复立项 |
| R13 TypeBox | 同上 **WP3** 第 1 条（三处导入位置已核实一致） | 并入 WP3 |
| R16 MCP / 凭据锁 | 同上 **WP4** 表 + 「工程实践跟进」 | 并入 WP4 |
| R20-1 models.json 跨进程 | `docs/tech-debt.md` **§25**（含方案与触发条件） | 引用 §25，不重写 |
| R1 自动化锁竞态 | `2026-11-10-automation-design-v2.md` §6.2「不做：flock 与接管竞态 —— 记为债」 | **补一条 tech-debt 条目**（当前台账里确实没有），再排期 |
| R17 minimatch 豁免 | `docs/tech-debt.md` §4 季度复核记录（2026-11-30 已记「复审条件已触发」） | 引用，不重复发现 |

原方案没有引用上述任何一份文档。这不只是礼貌问题：v2 的 WP2 里有原方案**遗漏的三个施工陷阱**
（见 §4.1），照原方案的写法施工会直接踩中。

### 1.2 「1.7.0 才有」与「今天就有」被混为一谈

- **R8**：`AgentSession.dispose()` 在**已安装的 1.4.0** 就存在
  （`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.d.ts:391`，实现
  `dist/core/agent-session.js:1011-1030`：abort retry / compaction / branchSummary / bash / agent，
  invalidate 扩展 runner，取消 cacheWarmer，`cleanupSessionResources(sessionId)`）。
  `lib/rpc-manager.ts:1388-1422` 的 `destroy()` **不调用它**，这是**当下的资源泄漏**，
  与升级无关。原方案把影响写成「SDK 升级后可能出现」，会让它被排到阶段 C 之后。
- **R14**：`ContextEditEntry` 与 `buildSessionProjection()` 同样**1.4.0 就有**
  （`dist/core/session-manager.d.ts:120`、`:200`；`buildSessionContext()` 内部已委托投影，
  `dist/core/session-manager.js:235-285`）。而且 `context_edit` **今天就会被写入**：
  失败恢复的 `_omitRecoveryAttempt()` 会 `appendContextEdit(targetId, null)`
  （`dist/core/agent-session.js:843-866`），扩展 boundary draft 也能写（`:589`）。
  本仓显示路径走 `buildContextEntries` + `sessionEntryToContextMessages`
  （`lib/session-tail.ts:876-877`、`:945`），**不经过 edit 应用**；`lib/types.ts:215-224`
  的 union 也没有 `context_edit`。所以这是**现存的「UI 显示 ≠ 模型上下文」风险**，
  不是升级引入的。（我没有做真机复现，建议先写一条恢复场景的回归用例确认。）

结论：R8 / R14 应从「升级方案」里拆出来，作为独立的正确性条目排在前面。

### 1.3 证据强度与验收的可执行性

- 原方案 §2 明确没跑 build / `test:api` / `smoke:ui`，这是对的（主树有在服务实例），
  但**结论层没有相应降级**：R3 / R6 是纯前端 / 流式行为，只有渲染页面才能证伪。
  本仓已有克隆验证手法（`docs/tech-debt.md` §22、v2 §1d：`/tmp/annovibe-verify` +
  `PI_CODING_AGENT_DIR` + `ANNOVIBE_ENABLE_SMOKE=1`），应当用它补黑盒证据，而不是跳过。
- 多数条目只写「增加 XX 测试」，没有落点。本仓的惯例是**指名文件与断言**
  （`lib/*.test.mjs` / `scripts/api-smoke.mjs` 第几条 / `scripts/ui-smoke.mjs` 的
  `expectedChecks`）。建议每条补「先红后绿」的具体落点，否则验收无法判定。
- R19 的验收「确认停止后再结算」**不可实现**：`abort` 不发任何事件
  （AGENTS.md 与 `lib/rpc-manager.ts:430-431`、`:469-473` 注释均已写明），没有可等待的回声。

---

## 2. 基线复核（本机实测）

| 检查 | 原方案 | 我的实测 | 判定 |
|---|---|---|---|
| `tsc --noEmit` | 通过 | 通过（exit 0） | ✅ |
| `npm run lint` | 通过 | 通过 | ✅ |
| `npm test` | 1380 / 1380 | **1380 pass / 0 skipped**（Node 22.22.0，2.19 s） | ✅ 但有前提，见下 |
| `node scripts/audit-prod.mjs` | 通过，1 条豁免 | 通过，1 条豁免（minimatch） | ✅ |
| `npm audit --include=dev` | 18（0C/2H/8M/8L） | **18（8 low / 8 moderate / 2 high / 0 critical）** | ✅ |
| Node 版本约束缺失 | 是 | `package.json` 无 `engines`，无 `.nvmrc`；SDK `engines.node >= 22.19.0` | ✅ |
| next 安装漂移 | 16.4.3 vs 锁文件 16.4.6 | 属实（`eslint-config-next` 同为 16.4.3） | ✅ 但**归因错误** |

两点必须修正：

1. **`npm test` 的 1380 是「本机数字」，不是 CI 数字。**
   `lib/subagent-ceiling-contract.test.mjs` 依赖 `~/.pi/agent/npm/node_modules/pi-subagents`。
   本机**装了** `pi-subagents@0.90.0`，两条契约断言**真实执行**；把
   `PI_CODING_AGENT_DIR` 指向空目录后实测：`# pass 0 / # skipped 2`，**退出码仍为 0**。
   即 CI 上是 1378 pass + 2 skip。原方案 R11 说「该扩展不是项目依赖 ⇒ 静默 skip」——
   在 CI 成立，在本机不成立；而 §2 的「1380/1380」没有标注这个环境依赖。
2. **依赖漂移是有意为之，不是缺陷。** v2「施工偏离记录」第 3 条写明：主树 `node_modules`
   不动（30141 有在服务实例），版本 bump 只走 `npm install --package-lock-only`，
   真实安装 + 构建 + 全套门禁在克隆里做。R12 的「在干净环境执行 `npm ci`」若在主树执行，
   会打断正在服务的实例。另外 `@types/ws` 已在 0.8.222 从 `package.json` 删除
   （tech-debt §34 已关闭），本机看到的 extraneous 是**旧安装残留**，不是仓库问题。

---

## 3. 逐条判定

| 条目 | 判定 | 一句话 |
|---|---|---|
| R1 自动化锁非排他 | **机制属实，可达性夸大，已记债** | 有 `kill(pid,0)` 活性探测；竞态窗口仅启动瞬间；产品形态是单进程 |
| R2 宿主密钥进 shell | **属实，影响需修正** | 真正的提权是明文 `ANNOVIBE_PASSWORD`，不是 internal token |
| R3 widget 自动发送 | **属实，且不止一处** | `widget:link` / `widget:publish` 同样无闸门；nonce 方案无效 |
| R4 准入期 abort | **属实，窗口窄** | 两个 await 都不走网络；唯一栅栏在 `prompt()` 之后 |
| R5 结算覆盖新排期 | **部分属实（描述错误）** | 只覆盖 `nextRunAt`，其余字段用新鲜 task；一次错点后自愈 |
| R6 SSE 无背压 | **部分属实，量级夸大** | 无 `desiredSize` 属实；delta-only + 截断已把量级压到 MB 级 |
| R7 默认绑定 | **事实属实，处置需决策** | ADR-0005 明确保护 LAN/无密码工作流 |
| R8 destroy 不 dispose | **属实，且是当下问题** | 1.4.0 就有 dispose；照抄要 try/catch（fork 分支不受影响，见 §4.3 更正） |
| R9 发布不消费 preflight | **属实** | 但 tag/version/main 祖先检查**已存在**，`prepublishOnly` 也是一道门 |
| R10 CLI stop 误报 | **部分属实** | 基本是 Windows 专属；macOS/Linux 有 `lsof`/`ss` 兜底 |
| R11 打包/断言数/契约 | **部分属实** | pack 检查不止「文件存在」；ui-smoke 已有可复用的断言数模式 |
| R12 Node/依赖收敛 | **部分属实** | CI 已钉 `"22"`；漂移归因错误（见 §2） |
| R13 TypeBox | **属实，措辞需收窄** | 本仓只导入 `Type`，无 `Static`/`TSchema` |
| R14 context_edit | **归因错误，问题更严重** | 1.4.0 已有投影与写入路径，是现存缺口 |
| R15 reload/bash 兼容 | **属实（未在真机验证）** | `fullOutputError`、`settleCredentialWrites` 在 v1.7.0 tag 中存在 |
| R16 MCP 取舍 | **判断合理** | 与 v2 WP4 一致，建议合并 |
| R17 文档过时 | **属实，比说的更旧** | README 写的是 47 / 62，不是「旧值」那么轻 |
| R18 大会话性能 | **属实** | 两处证据都核对上了 |
| R19 失败路径 | **部分属实** | 前端丢输入属实；automation 的两条是已知取舍，方案不可实现 |
| R20 其他风险 | **属实** | 第 3 条我定位到了精确位置（§4.4） |

---

## 4. 需要修正的具体内容

### 4.1 R2：影响写错了对象，且遗漏三个施工陷阱

**影响修正**：`ANNOVIBE_INTERNAL_TOKEN` 能买到的东西比原方案说的少得多。
`lib/api-auth.ts:75` 只把 `/api/internal/*` 归为 `internal`，而该类**唯一路由**是
`GET /api/internal/runtime`（只读 pid/uptime/running-ids）；`proxy.ts:111` 另允许它走
`memory` 类（`POST /api/memory/dismiss|promote`）。会话与 agent 路由仍需 cookie。
**真正的提权是明文 `ANNOVIBE_PASSWORD` 留在 env**（可直接登录 Web UI）。
原方案「借此提升权限」的论证应改写，否则优先级论据站不住。

**遗漏的陷阱（v2 WP2 已核实，原方案没有）**：

1. `bin/pi-web.js:958` 在 `web-auth.json` 已存在时**直接 return**，密码 env 从未被使用却照样
   传给子进程。删除必须放在该分支**之前**。
2. SDK 的 `getShellEnv()`（`dist/utils/shell.js:147`）会把 agent `bin/` **前置到 PATH**。
   原方案「提供明确的环境构造实现」若直接覆盖 env，会丢掉这一段，shell 模式里 `pi` CLI 可能不可达。
   正确注入点是 `BashToolOptions.spawnHook`（`dist/core/tools/bash.js:135-157`，在 `getShellEnv()`
   **之后**调用）与 `executeBash` 的 `operations`（`dist/core/agent-session.js:3166`）。
3. 用 inline 扩展注册同名 `bash` 工具会与用户已有扩展冲突
   （1.4.0 `resource-loader.js:975` `detectExtensionConflicts()`）。需要先探针再决定让位策略。
4. 原方案只盯 bash，**漏了 `lib/npx.ts`**：skills 的 install/update/search 把
   `{ ...process.env }` 原样交给第三方 npm 包。`lib/external-app-guard.ts:18-25` 已有名单可收敛。

### 4.2 R3：nonce 方案无效，且不止 `sendMessage` 一个洞

**机制核实**（`components/WidgetRenderer.tsx:86-171`）：唯一守卫是 `:89` 的
`e.source !== iframe.contentWindow`，且 `iframeRef.current` 为 null 时**整条跳过**。
iframe 是 `sandbox="allow-scripts"` + `srcDoc`（`:498-499`）⇒ opaque origin，`e.origin === "null"`，
所以「校验 origin」在这里没有意义。脚本确实会执行：finalize 阶段重建 `<script>` 元素
（`lib/widget-utils.ts:548-595`），并暴露 `window.__widgetSendMessage`（`:696-700`），加载即可调用。
`components/ChatWindow.tsx:607-611` 空闲时直接 `handleSend`。**零测试覆盖**。

**对修改方案的否决意见**：原方案推荐「随机 nonce 经可信初始化消息传给 iframe」——
**这条对本威胁模型无效**。要防的就是 iframe 里那段模型生成的脚本，而 nonce 恰恰是发给它的，
它读得到。nonce 只能防跨 widget 重放 / confused-deputy，不能防「恶意 widget 自己发」。
跨 origin 也无法观测 iframe 内的真实点击（无 `allow-same-origin`）。
**可行的只有两类**：
- 产品策略改为**只填充输入框，由用户确认发送**（原方案第 3 条，建议作为默认）；
- 或保留自动发送，但由**父页面**提供一次显式授权/确认（父页面 chrome 上的按钮），并加速率限制。

**原方案漏掉的同型面**：
- `widget:link`（`:147-152`）对除 `javascript:` / `data:` 外的**任意 href** 执行 `window.open`，
  是外发/导航通道，无允许列表；
- `widget:publish`（`:161-165`）把**无界** `topic/data` 广播给其它所有 widget iframe；
- `widget:error` 可设置任意文本。`widget:captured` 是唯一有 requestId 闸门的（父页面发起）。

**已有的 containment 应写进影响评估**（否则会高估严重度）：iframe meta CSP 为
`default-src 'none'; connect-src 'none'`（`lib/widget-utils.ts:487-495`），无 `allow-same-origin`
⇒ 拿不到 cookie / DOM / localStorage / fetch。升级路径 precisely 是「借用户的工具集让 agent 去做」。

### 4.3 R8：照抄 SDK dispose 会误杀 fork 出来的新会话

> **施工时更正（2026-11-30，热修 R8 已落地）：下面第一条不成立。**
> 本仓的 `fork` **从不调用 `inner.fork()`**（`lib/rpc-manager.ts` 里 `.fork(` 零命中）：
> 它用 `SessionManager.create/newSession` 或 `SessionManager.open(...).createBranchedSession()`
> 直接建新文件，`this.inner` 始终是**原会话**。所以 fork 分支调 `dispose()` 是安全的，
> 不需要特殊规避。AGENTS.md 那条陷阱描述的是 **pi 自己的 `AgentSession.fork()`**。
> 真正必须处理的是 **`cleanupSessionResources()` 会抛 `AggregateError`** ——
> 不 try/catch 就会跳过 `notifyDetached()`。见 `docs/tech-debt.md` §41。

- ~~`destroy()` 的调用点包含 **fork 成功之后**（`lib/rpc-manager.ts:1188`）。按 AGENTS.md，
  `fork()` 就地改写 inner，此时 `this.inner` 已是**新会话**。在 `destroy()` 里无条件加
  `inner.dispose()` 会 abort 新会话并 `cleanupSessionResources(新 sessionId)`。~~
  原方案的验收只写了「不误杀后台 subagent」，**没有覆盖 dispose 抛错这条**。
- **API 归属搞错了**：1.7.0 里带 `await settleCredentialWrites()` 的异步 dispose 是
  **`AgentSessionRuntime.dispose()`**（pi-mono `v1.7.0:packages/coding-agent/src/core/agent-session-runtime.ts:434-443`），
  本仓不用它；`AgentSession.dispose()` 在 1.7.0 **仍是同步 `void`**（`agent-session.ts:1481`）。
  可行写法是：wrapper 已持有 `modelRuntime`（`lib/rpc-manager.ts:322`），
  升级后直接 `await this.modelRuntime.settleCredentialWrites()`。
- 进程退出钩子 `lib/rpc-manager.ts:1927` 是同步 `forEach(destroy)`，确实无法 await——
  这条原方案说对了，应作为「凭据落盘」的主要施工点。

### 4.4 R20-3：定位到精确位置

`hooks/useAgentSession.ts:1330` 的守卫是 `if (agentRunning) return;`（**React state**），
而 `agentRunningRef.current = true` 在 `:1384` 才设置，中间隔着 `:1346` 的
`await uploadChatImages(...)`。带图片的连续两次发送会双双通过守卫，创建两个会话。
修法很小：守卫改读 `agentRunningRef.current`，并在进入时立即置位。
建议从 P2 提到 P1（数据面后果是重复计费 + 会话树脏数据）。

### 4.5 R5：描述与代码不符

`settleRun()`（`lib/automation-runner.ts:615-658`）通过
`updateStoreTask(task.id, current => settleTask(current, …))` 写回，`settleTask` 展开的是
**新鲜的 `current`**（`lib/automation-decisions.ts:233-272`）。因此运行中被 PATCH 的
`name` / `schedule` / `tools` / `prompt` / `state` **不会被覆盖**；任务被删除时
`updateStoreTask` 返回 `null`，**不会复活**。真正被覆盖的只有 `nextRunAt`（用 claim 时的旧
schedule 算），后果是**最多一次错点执行**，下一轮 claim 即自愈。
原方案「用旧排期覆盖新设置」的措辞与「并发 PATCH 与结算均不会丢失更新」的验收都需要重写。
附带一条真问题：任务运行中被暂停，结算仍会写 `nextRunAt`（与「paused 冻结 nextRunAt」的不变量相悖）。

### 4.6 R1 / R19：可达性与可实现性

- **R1**：`lockHolder()` 有真实活性探测（`lib/automation-runner.ts:223-231`，`process.kill(pid,0)`，
  `EPERM` 视为存活）。竞态窗口是启动时 read→rename 的几毫秒。产品形态是**单进程**
  （`instrumentation.ts:29-35` 每进程一次；`bin/pi-web.js` 只 spawn 一个 next 子进程），
  双进程需要 dev+prod 或两个实例共享 `~/.pi/agent`——与 §25 同一触发条件。
  建议：**先补 tech-debt 条目**（设计文档说了「记为债」但台账里没有），
  验收里的「真实双进程测试」保留，但优先级不应高于 R3/R4。
- **R19 automation 部分**：`waitForRunSettled()`（`lib/rpc-manager.ts:433-479`）先
  `settle("timeout")`（`:470`）再 fire-and-forget abort（`:474-476`，且只在
  `activePromptRunId === runId` 时）。这是**有意设计**：abort 无事件可等，且抢占后会误停他人。
  「先 abort、确认停止、再结算」不可实现；可做的只有 await abort 的 promise + 明确文案。
  结算写盘失败（`:642-646`）确实只 warning，但**下次进程启动**的 `recoverInterrupted()`
  （`STARTUP_STALE_RUN_MS = 0`）会修复——代码注释已写明。原方案应改成
  「进程不重启则一直 running」，并考虑加一次进程内兜底，而不是描述成无人处理的遗漏。

### 4.7 R6：量级与验收

无 `desiredSize` / 字节 accounting / 强制断开属实（`app/api/agent/[id]/events/route.ts:57-127`），
且**没有 `cancel()` 回调与最大生命周期**。但已有缓解：15 s 心跳（`:108-117`）、
`req.signal` abort 清理（`:119`）、`session_detached` 终止（`:89`）、10 分钟 idle 销毁。
量级上，delta-only 投影 + `tool_execution_update` 只留一行（`lib/agent-event-wire.ts:57-69`）
+ SDK bash 输出 50 KB 截断，已经把上游那种单条 24 MB 的场景消掉了；
**真正的大帧是 `message_end`**（整条转发，含 base64 工具结果图片，`lib/rpc-manager.ts:529-534`；
HTTP 侧的 deferMedia 不适用于 SSE）与 `bash_done`。建议把 R6 的目标明确为
「给 `message_end` 的图片载荷设上限 / 走 media 端点」，而不是泛泛的「队列高水位」。
上游参考的准确位置是 `pi-web/lib/agent-event-stream.ts:227-257`、`:376-379`
（512 KB 高水位丢可重建事件；16 MB 硬上限 `controller.error()` 强制重连），原方案引的 `18-70` 漂了。
验收需补一条：丢 delta 后的重连恢复必须满足 AGENTS.md 的**稠密内容不变量**
（`lib/streaming-message.ts` 的 padding + `planEventReplay` 只在有 cursor 时报 gap）。

### 4.8 R7：这是产品决策，不是热修

事实全部属实：`README.md:63` 与 CLI help（`bin/pi-web.js:775`）都说默认 localhost；
`bin/pi-web.js:81` 未指定即 `null`，`:1241-1242` 不传 `-H`；已安装 next 的
`dist/server/lib/start-server.js:251` 以 `undefined` listen ⇒ 全网卡。
但 **ADR-0005 明确把「无密码 + 通配绑定的 LAN 工作流」列为受保护的既有行为**，
AGENTS.md 也把它记为「看起来像 bug 的已接受风险」。把默认改成 loopback 是**破坏性变更**。
建议拆成两步：
1. **立即可做**：修正 README 与 CLI help 的措辞（说清默认全网卡 + 如何只绑 loopback），
   并在启动输出里打印实际绑定地址；
2. **需用户拍板**：是否翻转默认 + 增加 `dev:lan` / `start:lan`。
（IM gateway 目标是 `http://127.0.0.1`，`bin/annovibe-im-gateway.js:90`，翻转不会影响它。）

### 4.9 R9 / R11 / R12 / R17 的措辞修正

- **R9**：`npm-publish.yml` **已有** tag↔version 校验（`:45-51`）、tag commit 在 main 祖先校验
  （`:53-59`）、NPM_TOKEN 校验（`:61-68`），`prepublishOnly` 还会跑 `check-npm-pack.mjs`。
  缺的是**行为门禁**（test/lint/audit/test:api/smoke:ui）。另发现一处原方案没提的漂移：
  publish 用 `ubuntu-latest`，preflight 刻意钉 `ubuntu-24.04`。
- **R11**：`check-npm-pack.mjs` 不止检查文件存在，还有运行时依赖允许列表（`:38-66`）、
  禁止路径（`:8-27`、`:98-107`）、体积上限（`:109-121`）。准确的缺口是**没有安装后启动/行为冒烟**。
  断言数闸门**已有现成模式可抄**：`scripts/ui-smoke.mjs:2208-2215` 的
  `expectedChecks = 86 / 89` 严格相等（多也算失败）；`scripts/api-smoke.mjs:2473-2475`
  确实只看失败数。契约测试的正确修法是**在 CI 里给一个临时 `PI_CODING_AGENT_DIR` 安装
  `pi-subagents`**（本机就是这么被解析到的，`lib/subagents.ts:40-44`），
  而不是把 `pi-subagents` 加进仓库依赖。
- **R12**：CI 四处 `setup-node` 已钉 `"22"`（浮动大版本，当前满足 ≥22.19）。
  `ad63e3b` 记的是 **runner OS 钉版 + Chromium 不依赖 apt**，不是 Node 钉版——别误引。
  缺口是 `engines` / `.nvmrc` 与发布产物的 Node 声明；注意 `engines` 默认只警告，
  要真拦住需配 `engine-strict`。
- **R17**：README 的实际数字是 **47 项 UI / 62 项 API**（`README.md:91-92`），
  比原方案说的「旧值」更旧；`README.md:70` 的 next 16.4.3 属实。
  **minimatch 一条应从 P2 提级**：我实测 `npm audit --include=dev --json` 的
  `vulnerabilities.minimatch.fixAvailable` 已是
  `{ name: "@earendil-works/pi-coding-agent", version: "1.7.0", isSemVerMajor: false }`，
  而 `scripts/audit-prod.mjs:23-32` 的豁免理由仍写「no fix available」。
  按门禁自身的规则（**只有 npm 报告无修复时才豁免**），这条豁免现在**不成立**。
  tech-debt §4 已记录复审条件触发，处置应是「随 1.7.0 升级删除豁免」，
  并在升级前把豁免理由改成带明确复审日期的显式例外，而不是继续声称无修复。

### 4.10 R13 / R15 的小修正

- 本仓**只导入 `Type`**，三处（`lib/memory-extension.ts:1`、`lib/plot-kernel-extension.ts:1`、
  `lib/automation-tool-extension.ts:34`），**没有任何 `Static` / `TSchema` 导入**。
  原方案「Type/Static/TSchema」夸大了改动面。
- 1.7.0 的 `pi-ai` 依赖里**没有 typebox**（改为 `pi-schema`），但 `pi-coding-agent@1.7.0`
  仍直接依赖 `typebox@1.3.27`，所以直接导入 typebox 在升级后仍可用——**但必须显式声明依赖**。
  v2 已给出另一选项（迁 `pi-schema` builders），建议一并评估。
- R15 的 `fullOutputError` 与 `settleCredentialWrites` 我在 pi-mono 的 **`v1.7.0` tag** 上核实存在
  （不是 HEAD-only），这点原方案的谨慎是对的。

---

## 5. 建议的重排顺序（并入 v2 的 WP 体系）

> **状态（2026-11-30）：第 0 步与第 1 批已全部落地，各自独立提交，未发版**
> （`7cb2378` 文档 / `b7ad307` R7 / `2118813`+`3857a27` R3 / `d69f639` R4 /
> `79614a6` R20-3 / `4bb1068` R8 / `722289e` R2）。
> 逐项验收与阴性对照见 `docs/tech-debt.md` §39–§43。第 2 批与第 3 批未开工。

**第 0 步（先做，成本极低）**
- 补 tech-debt 条目：自动化锁竞态（R1）、结算 `nextRunAt` 错点（R5）、
  显示路径不应用 `context_edit`（R14）、widget 消息通道无授权（R3）。
- 修正 README / CLI help 的绑定地址与门禁数字（R7 第 1 步、R17），
  并把 minimatch 豁免理由改成事实正确的表述。

**第 1 批：安全与正确性热修（各自独立提交，先红后绿）**
1. **R3** widget 发送授权（改为填充输入框 / 父页面确认）+ `widget:link` 允许列表
   + `widget:publish` 载荷上限。落点：`scripts/ui-smoke.mjs` 新增恶意 widget 用例。
2. **R4** 准入事务栅栏：每个 await 后复检 `abortedPromptRunId` / run 代次 / `_alive`。
   落点：`lib/*.test.mjs` 注入可控延迟。
3. **R2** 并入 **v2 WP2**（按其设计施工，勿照原方案）。
4. **R20-3** 发送守卫改读 ref（一行级修复，收益明确）。
5. **R8** 拆出「1.4.0 今天就该做的 dispose」——**必须 try/catch**（见 §4.3 的施工更正），
   凭据结算部分留到升级批。

**第 2 批：可靠性与门禁**
6. **R9** 发布消费 preflight（同 commit 成功才允许 publish）+ runner OS 对齐。
7. **R11** api-smoke 断言数闸门（抄 ui-smoke 模式）+ CI 临时 agent dir 装 `pi-subagents`
   + 打包后安装启动冒烟。
8. **R6** SSE 背压（重点收 `message_end` 图片载荷）。
9. **R12** `engines` + `.nvmrc`（`npm ci` 只在克隆里做）。
10. **R10** 收窄到 Windows 分支：无法确认即保留 state + 非零退出。

**第 3 批：pi SDK 1.7.0（= v2 WP3）**
11. **R14** 投影迁移（**提前到升级之前也可做**，因为 1.4.0 已有该 API）。
12. R13 TypeBox、R15 reload/bash/compat、R8 的凭据结算、删除 minimatch 豁免。

**第 4 批：择机（= v2 WP4）**
13. R16 MCP host、§25 跨进程锁、R18 性能、R19 前端失败恢复。

**需要用户决策的两项**：R7 是否翻转默认绑定；R3 是否直接取消 widget 自动发送能力。

---

## 6. 原方案中我认为判断正确、应保留的部分

- 「不推倒重写」的总体判断，以及保留本仓相对上游优势（分页 / delta-only / 子 agent 控制面 /
  自动化 / 多通道认证 / capability ceiling）的立场。
- 不把 pi-mono HEAD 当稳定版；不把 Experimental 的 `pi-durable` 混入现有 session 架构。
- 不通过降低审计门禁或增加无复审豁免来解决依赖问题（这条正好适用于 minimatch，见 §4.9）。
- R18 的两处性能证据核对无误：`lib/rpc-manager.ts:1876-1888` 的
  `branchHasWidgetOutput()` 每轮 `JSON.stringify` 历史（`.some` 会短路，
  最坏是「整段历史没有 widget」时全量序列化），调用点在 `before_agent_start`（`:2209`）；
  `app/api/sessions/[id]/route.ts:455` 为取首行整文件读取，而**同文件 `:480` 已经在用
  `readSessionHeaderLine()`**——直接复用即可，是低风险高收益的小修。

---

## 7. 本次审核的局限

- 未执行 `next build` / `test:api` / `smoke:ui`（主树有在服务实例）。因此 R3 / R6 的
  **浏览器侧行为未经真机复现**，结论基于代码路径分析。施工前应按克隆手法补黑盒证据。
- R14 的「显示与模型上下文分叉」未做真机复现，只确认了 API 与写入路径在 1.4.0 存在。
- R15 的 provider 兼容性（`tools: []` 省略、`developer` role 等）未做 live-model 回归。
- 未验证原方案 §2 声称的「审查期间工作区干净」——当前 `git status` 至少有原方案自身未跟踪。

---

## 附：本次复核用到的命令

```bash
export PATH="$HOME/.nvm/versions/node/v22.22.0/bin:$PATH"   # 默认 shell 的 node 是 18.19.1
node_modules/.bin/tsc --noEmit
npm run lint
npm test                                   # 1380 pass / 0 skipped
env -u NODE_ENV node scripts/audit-prod.mjs
env -u NODE_ENV npm audit --include=dev    # 18 (8 low / 8 moderate / 2 high)
D=$(mktemp -d); PI_CODING_AGENT_DIR="$D" node --experimental-strip-types \
  --test lib/subagent-ceiling-contract.test.mjs   # → pass 0 / skipped 2，退出码 0
```