# AnnoVibe 全面审查与修改方案（2026-11-30）

## 1. 审查范围与基线

本次审查针对 AnnoVibe `0.8.222`，并对照以下本地最新源码：

- `/Volumes/process/tmp/agents/pi-web`：上游 pi-web `v0.20.0`，使用 pi SDK `1.7.0`。
- `/Volumes/process/tmp/pi-mono`：pi 核心包 `1.7.0`；其仓库 HEAD 含尚未发布变更，升级基线应以 npm 正式版为准。

AnnoVibe 当前固定：

- `@earendil-works/pi-agent-core@1.4.0`
- `@earendil-works/pi-ai@1.4.0`
- `@earendil-works/pi-coding-agent@1.4.0`
- Next.js `16.4.6`
- React 19

本次仅做只读审查和验证，没有修改项目代码。除新增本文件外，没有改动既有文件、依赖或配置。

## 2. 已验证的门禁结果

| 检查 | 结果 |
|---|---|
| `node_modules/.bin/tsc --noEmit` | 通过 |
| `npm run lint` | 通过 |
| `npm test` | 1380 / 1380 通过 |
| `node scripts/audit-prod.mjs` | 通过，1 条已豁免 |
| `npm audit --include=dev` | 18 项：0 critical / 2 high / 8 moderate / 8 low |
| `git status --short` | 审查期间工作区干净 |

说明：

- 初次 `npm test` 使用到 Node 18，报 `--experimental-strip-types` 不支持；切换到 Node 22 后通过。项目应增加明确的 Node 版本约束。
- 当前 `node_modules/next` 实际为 `16.4.3`，与 `package-lock.json` 声明的 `16.4.6` 不一致；`eslint-config-next@16.4.3` 也处于 invalid 状态，另有 extraneous `@types/ws@8.18.1`。
- 为避免污染现有 `.next` 和影响运行中的实例，本次没有重新执行生产构建、API smoke 或浏览器 UI smoke。

## 3. 总体判断

项目的核心架构、安全边界和测试基础较扎实，不需要推倒重写。建议按以下顺序推进：

1. 修复自动化排他性、敏感环境变量、widget 自动发 prompt、abort 竞态等正确性和安全问题。
2. 修复 SSE 背压、资源销毁、任务结算覆盖等生命周期问题。
3. 升级 pi SDK 至 npm 正式版 `1.7.0`，处理破坏性 API 变化。
4. 完善发布门禁、安装后冒烟、真实 `pi-subagents` 契约测试和文档。
5. 择机跟进 MCP host 与上游产品增强，不直接混入 `pi-durable` 或 pi-mono HEAD 的未发布功能。

项目相对上游的既有优势应保留：服务端会话分页与 mtime LRU、delta-only SSE、子 agent 控制面、自动化 runner、cookie/TOTP/gateway/internal 多通道认证、capability ceiling。

---

## 4. P0：优先修复的正确性与安全问题

### R1. 自动化单实例锁不是排他锁

**证据**

- `lib/automation-runner.ts:871-895`：先 `readAutomationLock()` 判断持有者，再调用 `writeAutomationLock()`。
- `lib/automation-runner.ts:233-243`：通过临时文件加 rename 写锁，没有 `wx` 排他创建或锁协议。

**影响**

两个进程可以同时观察到无锁，随后都成功写入自己的 PID，造成重复 claim、重复执行和重复模型费用。手动运行路径也只拒绝 `holder === "other"`，`none` 状态无法证明没有其他进程正在竞争。

**修改方案**

1. 引入真正的排他锁创建，例如 `openSync(lockPath, "wx", 0o600)`，或采用经过验证的文件锁库。
2. 锁内容至少包含 PID、实例 ID、启动时间、心跳时间和版本；先持锁再读取任务、claim 和启动 runner。
3. 持锁失败时区分“活进程持有”和“陈旧锁”；清理陈旧锁仍需通过排他操作 fencing，不能直接 unlink 后重新开始。
4. 增加 owner token 或 fencing token，释放锁时只能删除自己持有的锁。
5. 手动运行与自动 runner 使用同一套锁语义。

**验收**

- 两个进程同时启动，只有一个进入 claim/run 循环。
- 第一个进程退出后，第二个进程可以安全接管。
- 旧进程不能在释放锁时删除新进程的锁。
- 增加真实双进程测试，而不只是对锁函数做静态源码断言。

### R2. 宿主敏感环境变量进入项目 shell

**证据**

- `bin/pi-web.js:957-968`：从 `ANNOVIBE_PASSWORD` / `PIDEX_PASSWORD` 读取密码后仍保留在进程环境中。
- `bin/pi-web.js:1130-1143`：子进程继承完整 `process.env`，并注入 `ANNOVIBE_INTERNAL_TOKEN`。
- `lib/rpc-manager.ts:1007-1051`：`executeBash()` 使用 SDK 默认本地操作。
- pi 1.4.0 的 `getShellEnv()` 返回 `{ ...process.env, ... }`，默认 bash operations 继承宿主环境。

**影响**

项目内执行的 shell 命令可以读取 Web 密码和内部 token。任何恶意扩展、被提示注入影响的命令或不受信任项目代码都可能借此提升权限。

**修改方案**

1. 建立项目命令专用环境白名单，默认只保留 `PATH`、`HOME`、`TMPDIR`、语言运行时所需变量等必要项。
2. 至少显式剔除：`ANNOVIBE_PASSWORD`、`PIDEX_PASSWORD`、`ANNOVIBE_INTERNAL_TOKEN`、Next 注入变量和不需要的代理凭据变量。
3. 为 SDK bash operations 提供明确的环境构造实现，不依赖默认 `process.env` 继承。
4. 对必须透传的变量采用允许列表，而不是不断增加黑名单。
5. 启动后清除可从进程环境读取的密码副本；内部 token 如无必要不进入项目子进程。

**验收**

- 在测试项目执行 `env`，确认认证密码和 internal token 不存在。
- 普通项目仍能调用 node、python、git 等必要命令。
- 子 shell、后台 shell 和 SDK 默认路径均使用净化环境。

### R3. 不可信 widget 可以自动发送模型请求

**证据**

- `components/WidgetRenderer.tsx:85-171`：接受 `widget:sendMessage`，只检查 `event.source === iframe.contentWindow`，文本不超过 500 字符就调用 `onSendMessage()`。
- `components/ChatWindow.tsx:607-613`：空闲时直接 `handleSend(content)`，运行中则插入输入框。
- 当前没有针对该消息类型的测试。

**影响**

模型生成的不可信 widget 可以在加载时主动 `postMessage`，无需用户点击就触发新 prompt，产生费用并形成提示注入回路。

**修改方案**

采用以下至少一种机制，推荐组合使用：

1. 每次渲染 widget 生成随机 nonce，通过可信初始化消息传给 iframe；`widget:sendMessage` 必须携带匹配 nonce。
2. 将自动发送限制为用户手势触发后的短时间窗口；纯加载消息不能直接发送。
3. 更严格的产品策略是 widget 只能填充输入框，必须由用户确认发送。
4. 为消息来源、目标 origin、消息类型和负载大小建立统一校验。

**验收**

- widget 加载后主动发送消息不会创建 prompt。
- 用户明确点击并授权后可以发送。
- nonce 不可跨 widget 复用，重渲染后旧 nonce 失效。
- 增加恶意 widget、错误 source、错误 origin 和超长文本测试。

### R4. prompt 准入期间 abort 无法阻止随后启动 prompt

**证据**

- `lib/rpc-manager.ts:885-990`：设置 `activePromptRunId` 后，先等待导航、模型选择等操作，再调用 `this.inner.prompt()`。
- `lib/rpc-manager.ts:993-1000`：abort 记录 `abortedPromptRunId` 并调用 `inner.abort()`，但不会取消尚未开始的准入步骤。

**影响**

用户在导航或模型选择期间点击停止，流程恢复后仍可能启动实际模型请求，导致“界面已停止但后台仍运行并计费”。

**修改方案**

1. 将一次 prompt 提交抽象为带 `runId` 的准入事务。
2. 每个 `await` 后检查当前 run 是否已被 abort、被新 run 取代或 wrapper 已销毁。
3. 命中取消条件时直接返回明确的取消结果，不调用 `inner.prompt()`。
4. 若 SDK 支持取消准入步骤，传入 `AbortSignal`；否则至少保证最终提交前有同步 fence。
5. 复用现有运行代次机制，避免另外引入一套状态。

**验收**

- 在导航、模型选择和 prompt 提交前分别注入 abort，均不会产生模型请求。
- abort 后立即提交新 prompt，旧准入流程不能抢占或影响新运行。
- 增加可控延迟的竞态测试，而不是只测同步 abort。

### R5. 旧运行结算会覆盖运行期间的新排期

**证据**

- `lib/automation-runner.ts:600-646`：`settleRun()` 使用 claim 时的旧 `task` 计算 `nextRunAt`，再写回 store。

**影响**

用户在一个长任务运行期间修改 schedule，旧任务结束时可能用旧排期覆盖新设置，导致下次执行时间错误或任务不再按预期运行。

**修改方案**

1. 结算时读取当前 task，基于当前 schedule 计算 `nextRunAt`。
2. 为任务增加 revision 或 schedule 版本，claim 时记录，结算时检测是否变化。
3. 若运行结果必须和原排期绑定，使用 CAS 更新，冲突时保留用户的新排期并记录运行结果。
4. 明确 catch-up、backoff、暂停和恢复在排期变化后的优先级。

**验收**

- 运行中 PATCH schedule，运行结束后新 schedule 保持不变。
- 运行中暂停任务，结算不会意外重新调度。
- 并发 PATCH 与结算均不会丢失更新。

### R6. SSE 缺少背压上限

**证据**

- `app/api/agent/[id]/events/route.ts:57-127`：持续 `controller.enqueue()`，只捕获异常，没有检查 `desiredSize`、队列字节数或强制断开。
- 上游 `pi-web/lib/agent-event-stream.ts:18-70` 已有高水位丢弃和硬上限重连机制。

**影响**

隐藏标签页、慢网络、大图片或大工具结果可能使服务端队列持续增长，最终造成内存压力。

**修改方案**

1. 为每个 SSE 流维护队列字节数或事件数高水位。
2. 超过高水位时优先丢弃可重建的 `message_update` delta，并发送可识别状态，让客户端通过快照恢复。
3. 超过硬上限时主动关闭流，客户端使用重连和快照重建流程恢复。
4. `message_end`、`prompt_done`、`prompt_error`、`bash_done` 等 authoritative 事件不能静默丢弃。
5. 保持 transient 子 agent 事件不进入 replay ring 的现有约束。

**验收**

- 慢消费者下服务端队列有上限。
- delta 丢弃后重连可以恢复完整消息，不出现内容空洞。
- authoritative 事件不会因背压策略丢失。
- 增加慢消费者、大 payload 和重连恢复测试。

### R7. 默认监听地址与文档不一致

**证据**

- `README.md:63` 声称默认只监听 localhost。
- `package.json:27-29` 的 `dev/start` 没有 `-H`。
- `bin/pi-web.js:80-81,1241-1243` 未指定 hostname 时不传 `-H`。
- Next 默认监听 `0.0.0.0`。

**影响**

直接运行 `npm run dev`、`npm start` 或 `annovibe` 可能暴露到所有网卡，与用户预期和文档不符。

**修改方案**

1. `dev/start` 默认显式使用 `-H 127.0.0.1`。
2. 增加 `dev:lan`、`start:lan` 作为显式 LAN 入口。
3. CLI 未传 `--hostname` 时默认 loopback；只有用户明确指定或使用 LAN 命令才绑定其他地址。
4. 保持 Host/Origin 校验逻辑不变。

**验收**

- 默认命令只接受 loopback 连接。
- LAN 命令和显式 hostname 行为不变。
- 启动输出、README 和 CLI help 对默认地址的描述一致。

---

## 5. P1：生命周期、可靠性与发布门禁

### R8. 销毁路径未排空凭据写入，也未释放新会话资源

**证据**

- `lib/rpc-manager.ts:1388-1422`：`destroy()` 只退订和通知，不调用 `inner.dispose()`，退出回调也无法 await。
- pi 1.7.0 新增 `settleCredentialWrites()`，`AgentSession.dispose()` 会终止任务并执行 `cleanupSessionResources()`。

**影响**

SDK 升级后可能出现会话资源泄漏、后台任务未终止、OAuth token 轮换未落盘等问题。

**修改方案**

1. 将 teardown 分为“立即停止接收事件”和“异步释放底层资源”两个阶段。
2. 立即执行现有 `session_detached` 通知，保持 SSE 重连行为。
3. 异步调用 SDK dispose，并等待凭据写入结算。
4. 在销毁期间拒绝新命令，防止资源释放后继续使用 inner session。
5. teardown 失败必须记录明确诊断，不能无声吞掉。

**验收**

- idle timeout、项目信任变化、删除会话等路径均释放资源。
- OAuth 刷新写入在进程退出前完成。
- 销毁过程中发送命令会快速失败，不悬挂。
- 销毁不误杀后台 subagent，保持既有产品语义。

### R9. 发布工作流不消费 preflight 结果

**证据**

- `.github/workflows/npm-publish.yml:20,70-86`：tag 发布只执行 typecheck 和 build。
- `.github/workflows/release-preflight.yml` 不监听 tag。

**影响**

单测、lint、审计、API/UI smoke 失败或尚未完成时，tag 仍可能触发构建并发布未充分验证的产物。

**修改方案**

1. 让发布流程依赖同一 commit 的 preflight 成功结果，或复用统一 workflow。
2. 发布前验证 tag、package version 和 main 祖先关系。
3. 固定 Node 版本和关键 runner 镜像，减少环境漂移。
4. 发布前增加打包检查与安装后冒烟。

**验收**

- preflight 失败的 commit 无法发布。
- 发布产物对应已通过完整门禁的 commit。
- tag/version 不匹配、非 main 祖先和缺少 token 时均在发布前失败。

### R10. CLI stop 在部分平台可能误报成功

**证据**

- `bin/pi-web.js:329-330`：Windows 直接跳过端口扫描。
- `bin/pi-web.js:370-407`：非 Linux 进程识别依赖 `ps`。
- `bin/pi-web.js:616-655`：候选进程无法确认时可能只清理 state 并返回 0。

**影响**

服务仍在运行，但管理状态被删除，后续 status/restart 行为异常。

**修改方案**

1. 无法确认候选进程身份时，不应把“未能验证”当作“已停止”。
2. 保留 state 并返回非零，提示用户检查。
3. Windows 使用平台支持的进程/端口查询方案，或明确停止自动端口扫描的行为。
4. 区分 stale state、已停止、部分停止和未知状态。

**验收**

- 无法识别进程时 stop 返回失败且保留可恢复状态。
- stale state 可以安全清理。
- 部分子进程停止失败时返回明确错误。

### R11. 安装后冒烟和测试断言数防线不足

**证据**

- `scripts/check-npm-pack.mjs:28-37` 主要检查打包文件是否存在。
- `scripts/api-smoke.mjs:2473-2475` 只根据失败数退出，没有固定预期断言数。
- `lib/subagent-ceiling-contract.test.mjs:30-32` 在 `pi-subagents` 缺失或加载失败时 skip，而该扩展不是项目依赖。

**修改方案**

1. 在临时目录执行 `npm pack`、安装 tarball，并启动打包后的 CLI/Next 服务。
2. 对打包产物执行最小 API 和页面冒烟，验证全局安装场景。
3. API smoke 固定预期断言数，检查意外减少。
4. 增加显式安装 `pi-subagents` 的 CI 任务，契约测试在该任务中不得静默 skip。
5. 区分“可选扩展未安装”与“已安装但契约加载失败”。

**验收**

- 打包布局损坏时 CI 失败。
- 误删 API smoke 检查时 CI 失败。
- ceiling 契约测试在指定 CI 任务中真实执行并通过。

### R12. Node 版本和依赖状态需要收敛

**证据**

- `package.json` 没有 `engines`。
- pi 1.4.0 已要求 Node `>=22.19.0`。
- 当前安装的 Next 和 eslint-config-next 与锁文件不一致。

**修改方案**

1. 增加 `engines.node` 和 `.nvmrc` / CI Node 版本约束。
2. 在干净环境执行 `npm ci`，消除 extraneous 和 invalid 依赖。
3. 在 CI 中检查 `npm ls --depth=0`。
4. 统一 README、锁文件、CI 和实际安装版本。

**验收**

- Node 18 或不支持的最低版本在安装/启动前得到明确提示。
- 干净安装后 `npm ls --depth=0` 无 invalid / extraneous。
- CI 与本地使用同一 Node 主版本和明确补丁版本策略。

---

## 6. P1：pi SDK 1.7.0 升级方案

### R13. TypeBox 导出移除

**证据**

- pi-mono `packages/ai/src/index.ts:6-50` 不再导出 `Type/Static/TSchema`。
- AnnoVibe 直接导入：
  - `lib/memory-extension.ts:1`
  - `lib/automation-tool-extension.ts:34`
  - `lib/plot-kernel-extension.ts:1`

**修改方案**

- 从 `typebox` 直接导入 `Type`，并显式声明依赖。
- 扩展层继续满足 SDK 的 TSchema 约束。
- 若直接构造 core `AgentTool`，按任意 JSON Schema 推导调整泛型。

**验收**

- SDK 升级后 typecheck 通过。
- memory、automation、plot kernel 三个扩展的 schema 和行为不变。

### R14. `context_edit` 要求新的会话投影

**证据**

- pi-mono `session-manager.ts:175-194,522-585` 新增 `ContextEditEntry` 和 `buildSessionProjection()`。
- 投影保留 `sourceEntry`，一个来源条目可以产生零条或多条消息。
- `lib/session-reader.ts:480-535`、`lib/session-tail.ts:872-878,937-972` 仍手工对齐 `messages` 和 `entryIds`。
- `lib/types.ts:215-224` 的 union 尚无 `context_edit`。

**影响**

升级后直接使用旧投影逻辑可能造成历史消息错显、`entryIds` 漂移，Fork/Continue 指向错误条目。

**修改方案**

1. 迁移到 `buildSessionProjection()`。
2. 用每个 projected message 的 `sourceEntry.id` 生成 `entryIds`。
3. 正确处理一个来源对应零条、一条和多条消息的情况。
4. 保留 compaction 和 `:extra:` 映射规则。
5. 将 `context_edit` 加入类型、读取、分页和缓存失效路径。

**验收**

- context edit 替换文本后 UI 与模型上下文一致。
- 隐藏条目不占 `entryIds`。
- 多消息来源的 Fork/Continue 指向正确原始条目。
- 增加 replace、omit、分页和 compaction 组合测试。

### R15. reload、bash 输出与工具兼容性

**证据**

- pi 1.7.0 在 streaming/compaction 时拒绝 reload。
- bash 消息新增 `fullOutputError`。
- `!!` 输出在 compaction 中按 0 token 计算。
- 无工具时省略 `tools: []`，旧代理可能需要 `compat.requiresToolsWithToolHistory`。

**修改方案**

1. reload 增加 busy 检测，拒绝时返回明确状态并按产品策略延后。
2. 验证 ceiling 的 shutdown/start 重注册和 subagent reload。
3. 在 `lib/pi-types.ts`、`lib/types.ts`、`components/MessageView.tsx` 和 RPC 路径透传 `fullOutputError`。
4. 对“输出被截断且无法保存”增加明确 UI 提示。
5. 审计第三方扩展对 telemetry、cache-miss setting、TUI readonly render 等已删除 API 的使用。

**验收**

- busy reload 不破坏会话。
- reload 后 ceiling 仍能重新注册。
- 截断且不可保存的 bash 输出有诚实提示。
- 无工具模式和主流 provider 的请求格式回归通过。

### R16. MCP 与其他上游能力的取舍

**建议跟进**

- 上游 `pi-web/lib/mcp-host.ts` 覆盖 prompt 前准备、失败不重试、idle release、项目信任和清理，可作为 AnnoVibe MCP host 的参考。
- 上游凭据 store 使用 `proper-lockfile` 保护 compare/delete，可借鉴到现有认证凭据路径。
- 模型 runtime 的扩展 provider 缓存和串行 offline refresh 值得评估。

**暂不建议**

- 不直接追 pi-mono HEAD 的未发布 MCP stateless 功能。
- 不将 Experimental 的 `pi-durable` 混入现有 `AgentSession` JSONL、wrapper registry、SSE 和 subagent 架构。

**验收**

- MCP host 在失败、idle、项目未信任和 shutdown 场景下均正确清理。
- MCP 工具纳入 capability ceiling 和项目信任边界。
- 升级前后现有 session、subagent、SSE 行为无回归。

---

## 7. P2：文档、性能与失败路径

### R17. 文档和审计描述过时

**证据**

- `README.md:70` 写 Next `16.4.3`，实际声明版本为 `16.4.6`。
- README 的 smoke/API 数量仍为旧值；当前基线是 UI 86、API 116。
- README 和 `scripts/audit-prod.mjs` 仍描述 minimatch 暂无修复，但 `docs/tech-debt.md` 已记录 pi-coding-agent 1.7.0 会触发复审条件。

**修改方案**

- 随版本升级一次性更新 README、审计注释、技术债和 session handoff。
- 将测试数量作为门禁契约，脚本变化时同步更新基准文档。

### R18. 大会话性能隐患

**证据**

- `lib/rpc-manager.ts:1876-1884,2205-2210` 每轮检测 widget 对消息执行 `JSON.stringify()`。
- `app/api/sessions/[id]/route.ts:454-455` 删除会话取首行仍整文件读取。

**修改方案**

- 缓存 widget 检测结果，避免每轮重复序列化完整历史。
- 删除会话使用有界头部读取。
- 用现有大会话 benchmark 做前后对比。

### R19. 失败路径可能丢输入或留下假运行态

**证据**

- `hooks/useAgentSession.ts:1777-1791,1827-1841`：steer/follow-up 失败删除乐观消息，但只 `console.error`。
- `lib/automation-runner.ts:591-593`：timeout 先结算，再异步 abort，状态可能宣称结束而模型仍在运行。
- `lib/automation-runner.ts:625-646`：结算写盘失败只 warning，任务可能长期保持 `running`。

**修改方案**

- 失败时恢复用户输入或保留可重试消息，并显示可见错误。
- timeout 先请求 abort，确认停止或达到明确边界后再结算。
- 结算写盘失败进入可恢复状态，下次启动能够修复。

### R20. 其他既有风险

- `lib/models-config-write.ts` 的 revision 只保护单进程，跨进程写 `models.json` 仍无互斥。
- `app/api/auth/api-key/[provider]/route.ts:80-94` 的类型检查与 logout 分离，存在跨请求 TOCTOU。
- 发送 guard 读取 React state 而非同步 ref，极快重复调用可能创建两个新会话。

上述项目应在主问题修复后逐项补测试和并发保护，不宜在一次升级中混入过多重构。

---

## 8. 推荐实施顺序

### 阶段 A：安全与正确性热修

1. R1 自动化排他锁。
2. R2 shell 环境净化。
3. R3 widget 发送授权。
4. R4 prompt abort fence。
5. R5 任务结算覆盖。
6. R7 默认 loopback 绑定。

每项独立提交，先补回归测试，再修改实现。

### 阶段 B：资源与发布可靠性

1. R6 SSE 背压。
2. R8 异步 teardown 和凭据结算。
3. R9 发布门禁。
4. R10 CLI stop 状态。
5. R11 安装后冒烟、断言数、真实 subagent 契约测试。
6. R12 Node 与依赖收敛。

### 阶段 C：pi SDK 1.7.0 升级

1. 干净安装并固定 npm 正式版 `1.7.0`。
2. 修复 TypeBox 导入。
3. 迁移 `buildSessionProjection()` 和 `context_edit`。
4. 接入 dispose、凭据结算和新 bash 字段。
5. 验证 reload、subagent、ceiling、compaction 和 provider 兼容性。
6. 更新升级文档和技术债。

### 阶段 D：择机增强

1. MCP host。
2. 凭据跨进程锁。
3. 大会话性能优化。
4. 上游 slash 参数补全、递归目录上传等产品增强。

---

## 9. 本次不采用的结论

- 不因为上游有新功能就整体照搬；AnnoVibe 的会话分页、自动化、认证和 subagent 控制面具有独立价值。
- 不把 pi-mono HEAD 等同于 npm 稳定版。
- 不将 `pi-durable` 作为现有 session 架构的直接替代品。
- 不通过降低审计门禁或增加无复审豁免来解决依赖问题。
- 不在未授权情况下执行构建、发版或推送。
