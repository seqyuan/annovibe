# 上下文压缩改进设计 v2

- 日期：2026-12-05
- 基线：`0.8.229`（`main` @ `50ca9dc`）；`npm test` **1536** / `test:api` **137** / `smoke:ui` **104**（`--many 300` **107**）
- 状态：**v2 · 可实施设计稿**。本文件是权威设计；证据与三方对比、审核审计轨迹见
  `docs/reviews/2026-12-05-compaction-comparison.md`（下称「对比稿」）。
- SDK 事实一律以本仓已装 `@earendil-works/pi-coding-agent@1.8.0` 的 `dist/` 为准，文中给出文件与行号。
  阈值 / 预算数字是**代码事实**；凡需活体模型调用才能确认的收益，标注「先测」。

> **评审修正（2026-12-05 实施时落地，P1+P2 一批）**：
> 1. **P2b 公式**：原稿「服务端汇总 compaction/branch_summary/usage 三类 + 客户端 assistant 窗口求和」
>    修不掉症状③（assistant 窗口外历史仍漏算）。已改为**服务端汇总全部 entry（含 assistant message）**，
>    客户端以 `sessionUsage` 为唯一基准（老服务端回退窗口求和）。tail 路径用 `readSessionUsage` 的
>    (mtime,size) 缓存扫描（只对含 `"usage"` 的行 JSON.parse），full 路径直接 `sumSessionUsage(entries)`，
>    共用同一求和定义。语义变化：计入其他分支与已压缩历史；面板标题写明。
> 2. **P2a 事实**：`summarization_retry_attempt_start` **没有 attempt 字段**（只带 source/reason），
>    reducer 保留 scheduled 的 attempt 不覆盖；`scheduled`/`finished` 不带 source，branchSummary 重试
>    共用事件类型 ⇒ **仅 `state.isCompacting` 时记 compactRetry**。
> 3. **P1 边界**：持有提交**多条排队**（`enqueueHeldSubmission` 追加，绝不覆盖）；409 `reason:"compacting"`
>    客户端转入持有（flush 挂 reconcile running=false）；客户端判据**直接消费服务端 `standaloneCompaction`**
>    （不再另造 `hasActiveRun`）；flush 第一条后若 run 已起，后续走 steer。
> 4. **draft-store 更正**：`lib/draft-store.ts` 是**内存 Map，不落盘**。持有文本与普通草稿同层——
>    切 session 经卸载 cleanup 并入草稿（不自动发送），**刷新会丢**（与原稿「刷新不丢」相反，据实更正）。
> 5. **P3 限制**：`_compactBeforeNextAssistantResponse` 在每次助手回复前查阈值，本轮巨大工具结果会在
>    **本轮内**触发压缩，早于 turn_end 裁剪 ⇒「完全跳过摘要」只对跨轮累积成立。`context_edit` 失效 usage
>    锚定后估算回退全投影 chars/4 高估，裁剪落盘到下次回复之间圆环可能先跳升。
> 6. **P4 风险**：split-turn 默认是**两次** LLM 调用（history + turn-prefix，合并 usage），扩展返回单
>    summary 须复刻；扩展路径**绕过 `_summarizationRetryCallbacks`**（无重试 + P2a 可见性熄灭）；须消费
>    `event.signal`；SDK 序列化对话是为「防止模型续写」，warm prefix 重放真实消息 reintroduce 该风险，
>    测量协议须加摘要质量/行为门。

---

## 0. 目标与范围

annovibe 与 pi-web 共用 pi SDK 的压缩引擎，dsh 是自研能力族（对比稿 §1–§3）。annovibe 的**压力可视化**
（圆环 + 五段面板 + 会话预算）已是三者中最完整的；本设计只补三处最弱的地方，不动引擎、不动压力面：

1. **压缩期间的可交互性**：手动压缩时发消息会得到一个**假冲突**或一条**静默排错队**的消息（P1）。
2. **压缩的成本与过程可见性**：摘要重试不可见、摘要成本被漏算且压缩后计数回落（P2）。
3. **不花模型调用的先行裁剪**：工具结果文本只能靠摘要消化（P3，有前置依赖）。

另有一项**先测后做**的成本优化（P4，摘要复用 warm prefix）。

**总原则**：每一项都遵守 `AGENTS.md` 的既有不变量；任何「状态词」必须与事实一致——
少算成本、把成功谎报为失败、把正常状态伪装成冲突，都是同一类错误。

---

## 1. 设计必须遵守的既有约束

| 约束 | 出处 | 对本设计的含义 |
|---|---|---|
| prompt admission 围栏 | `AGENTS.md`「Prompt admission and queue visibility」；`lib/prompt-admission.ts` | P1 不引入服务端队列，不改 `assertPromptStillAdmitted()` 的复检点 |
| 单一压力面 | `AGENTS.md`「The context ring is the one pressure surface」 | 重试 / 成本 / 提示都进 `ContextBreakdown` 面板，不回 `/` 触发钮 |
| API 错误契约 | `AGENTS.md`「API error responses」；`lib/api-error.ts` | `SessionBusyError.code` 是 HTTP 契约，只加 `reason`，不改 `code` |
| provider 原文不透传 | `lib/provider-error.ts` | 重试错误文案走既有 `classifyProviderError()` |
| entryIds 对齐 | `AGENTS.md`「entryIds must include every context-visible entry」；`realEntryId()` | 成本汇总不塞进投影消息，不污染 `:extra:` 映射 |
| 预算只缩不扩 | `lib/context-budget.ts`；tech-debt §52 | 不新增任何「绝对预留」旋钮 |
| off / dry-run / enforce | `lib/subagent-ceiling-model.ts` 的形状 | P3 门控沿用：默认 dry-run，上线即不改变行为 |

---

## 2. 工作项

### P1 —— 手动压缩期间持有发送，落定后投递

**目标**：用户在独立手动压缩期间发出的消息，不再得到假 409、也不再静默排进一个当下不会跑的队列；
压缩落定后按正常路径投递。run 内自动压缩的 steer **不受影响**。

#### 2.1.1 关键事实（设计的理由）

- **手动压缩有两种错误行为，稳态是「静默 steer」。**
  `trackBusy("compact")` 一进入就 `notifyRunningChange()`（`lib/rpc-manager.ts:1741`），running-feed 立即推送
  ⇒ `running_feed_start` reconcile（`hooks/useAgentSession.ts:2127-2129`）⇒ `agentRunning=true`
  ⇒ `ChatWindow` 接上 `onSteer`（`components/ChatWindow.tsx:532-533`，`isStreaming={agentRunning}` `:541`）
  ⇒ 发送走 `steer`。而 SDK 的 `steer()` **没有压缩门**（`dist/core/agent-session.js:1875-1890` / `:1918-1929`），
  消息被排进 steering 队列，等用户**下一次** prompt 起的 run 才作为「第一轮之后的注入」投递。
  在 feed 落地之前的初始竞态窗口里，`agentRunning` 尚为 false，发送走普通 `prompt` ⇒ `isBusy()`（含 `isCompacting`，
  `rpc-manager.ts:435-437`）抛 `SessionBusyError` ⇒ 409 ⇒ 客户端一律解释成「另一个 tab 抢了 run」
  （`hooks/useAgentSession.ts:1541-1552`）——一句假话。
- **自动压缩发生在 run 内，steer 是正确行为。**`activePromptRunId !== null` 时压缩是 run 的一部分，
  SDK 把 steer 排队、run 恢复后消费（pi-web 文档："auto-compaction runs inside a run, where prompts queue as
  steer / follow-up anyway"）。因此 hold / 拒绝**只能**针对「无 active prompt run 的独立手动压缩」。
- **`compaction_end` 早于 wrapper 清 busy。**SDK 在 `inner.compact()` 内部、返回之前就 `_emit(compaction_end)`
  （`agent-session.js:2456-2462`）；wrapper 的 `trackBusy` finally（删 `busyOperations` 的 `"compact"`）要等 promise
  resolve 之后才跑（`rpc-manager.ts:1744-1748`）。所以收到 `compaction_end` 时服务端可能仍 busy。
- **abort 必然产生 `compaction_end(aborted)`**（`agent-session.js:2466-2477` 的 catch），且本 tab 的 abort 会让原
  compact POST reject。

#### 2.1.2 设计

**判据（一处定义）**：独立手动压缩 = `busyOperations.has("compact") && activePromptRunId === null`。
- 服务端：`get_state` 新增布尔 `standaloneCompaction` 暴露它。
- 客户端：`isCompacting && !hasActiveRun`（`hasActiveRun` 来自 `get_state` / reconcile，**不是** `agentRunning`——
  后者在手动压缩时会被 feed 翻成 true，正是上面静默 steer 的成因）。

**客户端持有**：独立手动压缩期间 `handleSend` 被调用时**不发请求**，把提交（text + images + docs + skill）存进
`heldUntilCompactionEnd`，optimistic 气泡换成一条「压缩结束后发送」队列行（复用 `queuedMessages.steering` 渲染 +
`StreamingStatusBar.queuedCount`，加 `held` 标记）。run 内自动压缩**不 hold**，照旧 steer。

**flush 触发点（一处定义，幂等）**：
- 本 tab 发起的压缩：`handleCompact` 的 `await sendAgentCommand(...)` **resolve / reject 之后**（那时 `trackBusy`
  finally 已跑完）再 flush。
- 别的 tab / 设备发起的压缩：reconcile 报 `running === false` 时 flush。
- **不挂 SSE `compaction_end`**（理由见 2.1.1）；abort 不另开 flush 口（它落在「POST 落定」上）。

flush 走**正常** `handleSend`（leafId / model / thinkingLevel / toolNames 取 flush 时当前值），不引入第二套投递路径。

**草稿与附件**：held 文本随 `lib/draft-store.ts` 落盘，刷新不丢；刷新后**只恢复成草稿、不自动发送**。
draft-store 按约定只存文本不存附件（`AGENTS.md`「Composer drafts」），故 held 的 images / docs 刷新后会丢——
与现有发送失败恢复一致，但 UI 要说清楚「恢复的草稿不带附件」。

**服务端兜底文案**：`SessionBusyError` 增加 `reason: "compacting" | "running"`。
- `prompt` 分支：独立手动压缩时 `reason: "compacting"`，消息「正在压缩上下文，请稍候再发送」；路由仍回
  **409 + `code: "SESSION_BUSY"`**（不改协议）。客户端**只对 `running`** 走「另一个 tab」分支。
- `steer` / `follow_up` 分支：**仅当独立手动压缩**时拒（`reason: "compacting"`）。判据同上，
  **绝不以 `inner.isCompacting` 单独拒绝**——那会打断 run 内自动压缩的合法 steer。

#### 2.1.3 不变量

- 不改 admission 围栏；持有的提交只活在客户端。
- flush 必须在 wrapper 真正空闲后（POST 落定 / `running=false`），一个幂等触发点。
- hold / 拒绝只限独立手动压缩；run 内自动压缩的 steer 不受影响。
- flush 参数取 flush 时当前值（写进注释，防止被「修」成快照）。
- 刷新 / 切 session / 切 cwd 只恢复草稿，不自动发送。

#### 2.1.4 验收

- `lib/compact-held-send.test.mjs`（纯）：独立手动压缩期间 hold ⇒ 零 `fetch`；POST 落定 ⇒ 恰好一次 flush，参数为当前值。
- **两条路径**：`agentRunning=false`（初始窗口）与 `agentRunning=true`（稳态）都零请求。
- **回归守卫①**：`isCompacting && hasActiveRun`（run 内自动压缩）发送 ⇒ 走 steer、不 hold。
- **回归守卫②**：模拟「SSE `compaction_end` 先到、POST 后落定」⇒ `compaction_end` 那一刻零 prompt POST，flush 只在 POST 落定后一次。
- `npm run smoke:ui`：独立手动压缩中输入 Enter ⇒ 「压缩结束后发送」行、零 `prompt`/`steer` POST；落定后该行消失 + 一个 `prompt` POST。
- `test:api` **15aq**：独立手动压缩发 `prompt`/`steer` ⇒ 409 `reason:"compacting"`；run 内自动压缩发 `steer` ⇒ **200**；非压缩 run 冲突 ⇒ `reason:"running"`。

**不做**：服务端 parked-prompt 队列。手动压缩是用户自发、几十秒内结束的动作，客户端等待覆盖全部现实场景；
为它建服务端队列要重新解释 admission 围栏的每个分支（pi-web 用 90 行注释换来的复杂度），不值。

---

### P2 —— 压缩的过程与成本可见

**目标**：摘要重试可见；摘要成本计入「会话消耗」且总数单调不减；「不收缩」如实报告。

#### P2a 重试可见

**事实**：SDK 1.8 发 `summarization_retry_scheduled` / `_attempt_start` / `_finished`
（`agent-session.d.ts:93-106`、`agent-session.js:3199-3213`）；annovibe 一个都不处理。
`projectClientEvent()` 对未知事件 `return event` 透传（`lib/agent-event-wire.ts`），所以这三个事件**已到达客户端**——
本项只改客户端 reducer，**不动服务端 wire**。

**设计**：`lib/agent-event-model.ts` 的 `AgentEventState` 增加
`compactRetry: { attempt; maxAttempts; errorMessage?; actionHint? } | null`：

| 事件 | patch |
|---|---|
| `summarization_retry_scheduled` | `{ compactRetry: { attempt, maxAttempts, errorMessage } }`，文案走 `classifyProviderError()` |
| `summarization_retry_attempt_start` | 保留 `compactRetry`，覆盖 `attempt` |
| `summarization_retry_finished` | `{ compactRetry: null }` |
| `compaction_end` / `auto_compaction_end` | `{ compactRetry: null }`（**必须**清：流断掉会漏 `_finished`，banner 会挂在不动的输入框上） |

展示在 `ContextBreakdown` 面板内（`compact.error` / `compact.info` 旁），行文案「压缩中… · 第 N 次重试」。

#### P2b 成本进「会话消耗」

**事实**：`hooks/useAgentSession.ts:574-586` 的 `sessionStats` 只累加 `role==="assistant"` 的 usage，且遍历的是
**投影后、分页加载的** `messages`。三个症状叠加：
1. 漏算每一次摘要调用（`CompactionEntry.usage` 在 SDK 有，`session-manager.d.ts:53`；本仓 `lib/types.ts:173-180` 连字段都没有）；
2. 压缩把被摘要历史移出投影 ⇒ 计数**回落**（pi-web `lib/session-stats.ts:116-138` 注释记着同一条教训）；
3. 分页窗口外的更早历史不算 ⇒ 点 Load earlier 总数就变。

**设计**：统计基准换成**文件里所有 entry**。
1. `lib/types.ts` 的 `CompactionEntry` / `BranchSummaryEntry` 补 `usage?: Usage`（SDK 两者都有，`session-manager.d.ts:53, :65`；`Usage.cost` 见 pi-ai `types.d.ts:323-330`）。
2. 服务端会话读取时把 compaction / branch_summary / `usage` 三类 entry 的 usage 汇总成 `sessionUsage`，
   与 `compactions` 元数据同一路返回。**不塞进任何投影消息**（不污染 `entryIds` / `:extra:` 对齐）。
   入口现成：`lib/session-reader.ts` 本就读全量 entry。
3. `sessionStats` = assistant 消息 usage + `sessionUsage`；面板加一行「压缩」，标题写明含什么。
4. `compactInfo` 在既有 `tokensBefore / tokensAfter / reducedBy` 外给出 `usage.cost`。

#### P2c 「不收缩」只报告，不拒绝

**事实（为什么不能拒绝）**：
- `AgentSession.compact()` 先 `appendCompaction(...)`（`agent-session.js:2432`）再算 `estimatedTokensAfter`（`:2435`）才 return。
  wrapper 拿到 `result` 时条目**已落盘**，事后 throw 是把一次已成功的压缩谎报为失败，且无法撤销。
- 计量单位不一致：`tokensBefore` 以 usage 为锚（`estimateProjectedContextTokens`，`compaction.js:110-135`），
  `estimatedTokensAfter` 是纯 chars/4（`estimateMessagesTokens`，`agent-session.js:82-88`），而 `estimateTokens`
  自注 **overestimates**（`compaction.js:198-200`）。「after ≥ before」可在真实收缩时成立。

**设计**：默认路径 `reducedBy === 0`（或 `after >= before`）时，`compactInfo` 追加一句**估算口径**提示：
「本次压缩未明显缩小上下文（估算），可能是保留尾部较大或摘要偏长」。这是信息不是错误，不新增 `CompactionError.reason`、不改 HTTP 状态。
真正的 pre-append 收缩门只在 P4 扩展路径实现（那里才有「摘要已生成、尚未 append」的窗口，用同一估算器比较）。

#### P2 验收

- `lib/agent-event-model.test.mjs`：三条重试事件 + 两条 `*_compaction_end` 的 state 序列（含「只来 scheduled 不来 finished」被 `compaction_end` 清掉）。
- `lib/session-usage.test.mjs`（纯）+ `test:api` **15ar**：含带 usage 的 compaction 条目的会话，`sessionStats` 比「只算 assistant」大且差额恰等于该 usage；
  **压缩前后总数单调不减**、**不随分页窗口变化**。
- `npm run smoke:ui`：重试中面板显示「第 2 次重试」、面板不关；`reducedBy===0` 显示估算提示而非错误。

---

### P3 —— 工具结果先行裁剪（dry-run 优先；前置依赖 tech-debt §38）

**目标**：在摘要之前，用一次**不花模型调用**的确定性裁剪降低工具结果文本占用；若因此降到阈值以下，完全跳过摘要。
借鉴 dsh `compaction-tool-result-pruner` 的**定位**，不搬它的 region 实现。

#### 2.3.1 关键事实

- **必须写进会话才真降压力。**`estimateProjectedContextTokens` 对 `context_edit` 专门失效 usage 缓存
  （`compaction.js:152-157`）；`getContextUsage()` 算的正是 `buildSessionProjection()` + 该估算
  （`agent-session.js:3635-3668`），与 `shouldCompact` 看同一投影。只改请求（`context_with_system` 返回 `{messages}`）
  不移动阈值——能省账单不能省摘要调用，**不是本项目的**，故不做纯请求侧版本。
- **写路径可行。**`turn_end` / `agent_before_settle` 的 `SessionBoundaryDraft` 带 `ContextEditEntryDraft`
  （`extensions/types.d.ts:793-806`）；`_applyBoundaryDrafts` 处理 `context_edit` ⇒ `appendContextEdit`
  （`agent-session.js:661-662`），后者接受 `toolResult` 目标（`session-manager.js:1019-1021`）。
  `ctx.sessionManager` 是 `ReadonlySessionManager`（无 append），所以**只能**走 boundary draft，不能在任意钩子直接 append。
- **前置依赖 tech-debt §38。**显示路径目前不应用 `context_edit`。§38 落地时必须区分：
  `replacement: null`（省略）⇒ 跟随投影、不进显示；`replacement: {content}`（替换）⇒ **仍显示原文 + 徽章**。
  否则被裁剪内容的原文会从 UI 彻底消失，与本项相反。这条区分只能有一处判断。

#### 2.3.2 设计

1. 注册在 `turn_end` 边界：对**本轮**产生、文本 > 阈值的工具结果写一个 `ContextEditEntryDraft`（头/尾保留 + 中间省略标记）。
   只本轮、只文本块；图片块不动（图片有自己的传输预算，两套预算不互相掩盖）。
2. 门控 `ANNOVIBE_TOOL_RESULT_PRUNER` = `off` | `dry-run`（**默认**） | `enforce`。dry-run 只记一行、不写 entry。
3. 阈值单一来源：纯模块 `planToolResultPrune(blocks, { maxChars })` 返回 `null` 或替换内容；按**字符**（code point）判，不引入 tokenizer。
4. 审计一行（`~/.pi/agent/`，best-effort、封顶 1 MiB，形状照 `lib/subagent-audit.ts`）：
   `{ ts, sessionId, toolName, charsBefore, charsAfter }`，**不记内容**。
5. 显示：原文 + 徽章「已裁剪 · 原文 N 字符 · 模型可见 M」，点开看原始 entry。

#### 2.3.3 不变量

- **被删的中段必须可再生**：裁剪文本写明「省略 N 字符，可用 read 重读该文件」并带原始长度。
  ⇒ **首批只覆盖纯读工具**（`read` / `grep` / `find` / `ls`）；`bash`（可能有副作用、不可重跑）与 MCP 工具不在首批。
- `charsAfter >= charsBefore` 一律不写 entry。
- 只在 `turn_end` 写，绝不在 `session_before_compact` 写（那会在摘要选好区间后再改区间）。

#### 2.3.4 验收

- `lib/tool-result-pruner.test.mjs`（纯）：阈值边界、代理对不被劈、图片块不动、`charsAfter >= charsBefore` 返回 `null`。
- `lib/tool-result-pruner-runtime.test.mjs`：`off` 不写、`dry-run` 不写且记一行、`enforce` 写一条 `context_edit` draft。
- `test:api` **15as**：`enforce` 下跑一轮大文件 `read`，显示仍是原文 + 徽章，`get_state.contextUsage.tokens` 相比 `off` 同场景**下降**。
  探针须在**一个助手回复之后**读——`getContextUsage()` 在「最新 compaction 之后尚无助手回复」时返回 `tokens:null`（`agent-session.js:3644-3652`）。
- `npm run smoke:ui`：徽章渲染 + 点开显示原文。

**不做条件（先测）**：取 3 个真实长会话，统计工具结果文本占当前 context 的比例；< 25% 则收益不足，不做。

---

### P4 —— 摘要复用 warm prefix（先测后做）

**目标**：让摘要调用复用对话前缀缓存，把成本从「全量重读被压缩区间」降到「只有尾部指令 + 输出」。
借鉴 dsh 的逐字节 prefix replay。

#### 2.4.1 关键事实

- **SDK 默认摘要不复用前缀。**`buildSummarizationContext` 用独立 system prompt（`SUMMARIZATION_SYSTEM_PROMPT`，
  `compaction.js:509-533`、`utils.js:146`）+ 把被 shadow 历史 `serializeConversation` 成文本重发 ⇒ 前缀缓存全 miss。
- **唯一通道是 `session_before_compact`。**handler 返回 `{ compaction: { summary, firstKeptEntryId, tokensBefore, usage, details } }`
  即走扩展路径（`agent-session.js:2387-2419`；`extensions/types.d.ts:627-636`）；annovibe 目前未注册。
- **扩展里发请求可行。**`ctx.modelRegistry.complete(model, context, options)` / `streamSimple(...)`
  （`model-registry.d.ts:37-40`）带请求时鉴权，`ctx.model` 给当前模型。难点不在能不能发，而在**逐字节一致的
  system prompt + tools 投影**：任何不一致都让 prefix 不再是 prefix，省不到缓存还多花一次调用。

#### 2.4.2 测量协议（前置，先做）

1. 取 5 个发生过 ≥1 次压缩的真实会话，从 `CompactionEntry.usage` 读每次摘要的 input / cacheRead / cost（**需先做 P2b**）。
2. 算「若 cacheRead 命中理论可省多少」，与用户一天总消耗比。
3. 摘要调用占总消耗 < 5% ⇒ **不做**，把结论写回对比稿 §5。

#### 2.4.3 设计（若测得值得做）

内联扩展 `lib/compaction-warm-prefix-extension.ts`，`session_before_compact` 里：
① 从 `preparation` 取被 shadow 的 entries；② 用 `lib/system-prompt-extension.ts` 里**同一个**拼装函数取当轮 system prompt（不得复制）；
③ 用当轮 tools 的**同一份**投影（`getActiveToolNames()` 对齐）；④ `modelRegistry.complete(...)` 取摘要；
⑤ 用同一估算器比较摘要与被 shadow 区间，**不收缩就不返回**（落回 SDK 默认）——这是 P2c 真正的拒绝门所在；
⑥ 返回 `{ compaction: {...} }`，`usage` 原样带回；⑦ 任何异常**不返回**（落回默认）并记一行原因码。

#### 2.4.4 不变量

- 失败必须落回默认路径（SDK 默认摘要只是更贵，不是错的）。
- 不复制 prompt 拼装逻辑（复制 = 改一处忘一处，prefix 不一致时收益静默归零，没有任何断言会红）。
- `usage` 原样带回（否则 P2b 成本账又少一笔）。

#### 2.4.5 验收

- `test:api` **15at**：一次压缩后 `CompactionEntry.fromHook === true` 且 `usage` 非空。
- `lib/compaction-warm-prefix-guards.test.mjs`（源码守卫）：扩展文件不含 `You are a context summarization assistant`、
  不含自拼 `systemPrompt:` 字面量——这是「复制了一份」的检测手段。

---

## 3. 排期与依赖

```
P1（独立）          ── 可立即排期
P2a / P2b（独立）   ── 可立即排期；P2b 是 P4 测量的前置
P2c                 ── 随 P2 一起（默认路径只报告）
P3                  ── 前置：tech-debt §38 落地 + 「省略/替换」区分；且先测占比 ≥ 25%
P4                  ── 前置：P2b；先测摘要成本占比 ≥ 5%；真正的收缩门在此实现
```

建议顺序：**P1 + P2a + P2b + P2c**（一批，纯客户端 + 一处服务端文案 + 一处统计基准）→ 测量 → 视结果决定 P3 / P4。

---

## 4. 明确不做

1. **服务端 parked-prompt 队列**（P1 已说明：为几十秒窗口建队列，代价是 admission 围栏复杂度）。
2. **按模型覆盖的阈值策略表**（dsh `modelPolicies`）。annovibe 等价物是会话预算（一档、按会话、只缩不扩）；
   引入按模型 `thresholdRatio` 会破坏「圆环读数 = 真正触发点」。
3. **surface/seq 级压缩事务**（dsh bracket）。单进程 + `isCompacting` 门控够用；抄它需重写会话存储层。
4. **`headroomTokens` 这类绝对预留旋钮**。已有活体踩出的 `MIN_CONTEXT_BUDGET = 32768` 下限，再开旋钮就是给用户
   「设 4096 然后回复被截成一个 token」的机会。
5. **纯请求侧裁剪当成裁剪**（P3）：能省账单不能省摘要调用，后者才是目标。
6. **默认路径的「不收缩就拒绝」**（P2c）：`appendCompaction` 先落盘，事后拒绝是谎报失败。

---

## 5. 可粘贴进 `docs/tech-debt.md` 的条目

> 当前最后一条是 §60，下面从 **§61** 起编；每条按 现状 / 触发条件 / 验收 / 出处 四段。

### §61. 手动压缩期间的发送有两种互不一致的错误行为

**现状**：独立手动压缩（`/compact`）期间发消息有两种错误行为，稳态是②（`trackBusy("compact")` 立即
`notifyRunningChange()` ⇒ running-feed ⇒ reconcile ⇒ `agentRunning=true`；①只是初始竞态窗口）：
① `agentRunning` 尚 false：走普通 `prompt` ⇒ `isBusy()`（含 `isCompacting`）抛 `SessionBusyError` ⇒ 409 ⇒
客户端一律解释成「另一个 tab 抢了 run」（`hooks/useAgentSession.ts:1541-1552`）——假话；
② `agentRunning=true` 后走 `steer`，SDK `steer()` 无压缩门（`agent-session.js:1875-1890`）⇒ 静默排进 steering 队列，
等下一次 prompt 起的 run 才作为「第一轮之后的注入」投递。
另：`set_auto_compaction` 已实现（`lib/rpc-manager.ts:1299`）但零调用者，自动压缩无法从 UI 关闭。

**触发条件**：独立手动压缩期间发一条消息（任一路径），或有人找「关掉自动压缩」的入口。

**验收**：独立手动压缩（`busyOperations.has("compact") && activePromptRunId === null`）期间的提交被客户端持有，
在 **compact POST 落定 / reconcile `running=false`** 后经正常 `handleSend` 投递（零 `prompt`/`steer` POST 直到落定；
`agentRunning` 两种取值下都成立；**不挂 SSE `compaction_end`**——它早于 `trackBusy` finally，会撞 409）；
**run 内自动压缩的 steer 不被误伤**（仍 200）；`SessionBusyError` 带 `reason:"compacting"|"running"`，只有 `running`
走「另一个 tab」分支，独立手动压缩中的 `steer`/`follow_up` 也回 409 `compacting`；「关掉自动压缩」要么有 UI 要么写成产品决定。
方案见 `docs/reviews/2026-12-05-compaction-design-v2.md` §2 P1。

**出处**：2026-12-05 三方压缩对比 + v2 设计审核。

### §62. 压缩的可观测性缺三块：重试、成本、不收缩

**现状**：① SDK 1.8 发 `summarization_retry_scheduled`/`_attempt_start`/`_finished`（`agent-session.d.ts:93-106`），
annovibe 一个都不处理（wire 已透传，纯客户端缺口），退避期间只显示「压缩中」；
② `hooks/useAgentSession.ts:574-586` 的 `sessionStats` 只累加 assistant usage、且按**投影后分页窗口**的 `messages`：
漏算摘要调用（`CompactionEntry.usage` 本仓 `lib/types.ts:173-180` 无字段）+ 压缩后计数回落 + 分页窗口外不算
（pi-web `lib/session-stats.ts:116-138` 记着同一条教训）；③ 摘要不收缩时无任何提示。

**触发条件**：压缩遇 provider 退避；有人用「会话消耗」算成本；一次摘要没有真正缩小上下文。

**验收**：三条事件进 `lib/agent-event-model.ts` reducer（无需改服务端 wire），`compaction_end` 一并清空；重试信息进
`ContextBreakdown` 面板；`sessionStats` 基准改为**全量 entry**（含 compaction/branch_summary/usage），压缩前后总数
**单调不减**、不随分页窗口变化；「不收缩」默认路径**只报告不拒绝**（`appendCompaction` 先落盘 + before/after 单位不一致），
真正的 pre-append 收缩门只在 P4 扩展路径。方案见 `docs/reviews/2026-12-05-compaction-design-v2.md` §2 P2。

**出处**：2026-12-05 三方压缩对比 + v2 设计审核。

### §63. 没有「不花模型调用」的先行裁剪

**现状**：工具结果文本只能靠摘要消化。annovibe 唯一预算是 SSE 帧内联图像上限（`MAX_INLINE_IMAGE_CHARS` 256 KiB），
那是**传输**预算，不影响 `shouldCompact`。dsh 有确定性裁剪（`compaction-tool-result-pruner`）：先裁，降到阈值以下就跳过摘要。
本项前置依赖 §38：写 `context_edit` 是 SDK 认可的降压力手段（`compaction.js:152-157` 对它失效 usage 缓存），
而显示路径目前不应用 `context_edit`；§38 落地必须区分 `replacement:null`（省略，跟随投影）与 `replacement:{content}`
（替换，仍显示原文 + 徽章）。写路径已核实可行：`_applyBoundaryDrafts` 处理 `context_edit`（`agent-session.js:661-662`）。

**触发条件**：长会话里工具结果占 context 比例被测得 ≥ 25%（先测）。

**验收**：`planToolResultPrune()` 纯模块 + `ANNOVIBE_TOOL_RESULT_PRUNER`（`off`/`dry-run` 默认/`enforce`）；
首批只覆盖纯读工具（`read`/`grep`/`find`/`ls`）；dry-run 不写 entry；`enforce` 下 `get_state.contextUsage.tokens`
相比 `off` 同场景下降（探针在助手回复后读），显示仍是原文 + 「已裁剪」徽章。
方案见 `docs/reviews/2026-12-05-compaction-design-v2.md` §2 P3。

**出处**：2026-12-05 三方压缩对比 + v2 设计审核。

---

## 附录：代码位置速查

| 事实 | 位置 |
|---|---|
| 阈值公式 / 默认值 | `pi-coding-agent/dist/core/compaction/compaction.js:53-56, :173-176` |
| 触发路径 | `dist/core/agent-session.js:489-503, :552-555, :1571, :1645` |
| 切点 | `compaction.js:337`（`findCutPoint`）、`:558`（`findProjectedCutPoint`） |
| annovibe 空摘要预检 | `lib/rpc-manager.ts:1265-1283` |
| 摘要请求构造（无 warm prefix） | `compaction.js:509-533`；`SUMMARIZATION_SYSTEM_PROMPT` `utils.js:146` |
| `_reserveTokens` 已弃用 | `compaction.js:497-499` |
| usage 锚定估算 / chars/4 高估 | `compaction.js:110-135` / `:198-215`；`estimateMessagesTokens` `agent-session.js:82-88` |
| appendCompaction 先于结果 / compaction_end 时机 | `agent-session.js:2432, :2435, :2456-2462, :2466-2477` |
| trackBusy / notifyRunningChange / isBusy | `lib/rpc-manager.ts:1737-1750, :2253-2261, :435-437` |
| running-feed reconcile / 状态轮询 | `hooks/useAgentSession.ts:2127-2129, :2146-2150` |
| handleCompact / sessionStats / 409 误报 | `hooks/useAgentSession.ts:1774-1791, :574-586, :1541-1552` |
| steer 接线 / isStreaming=agentRunning | `components/ChatWindow.tsx:532-533, :541`；`ChatInput.tsx:1206-1207` |
| steer 无压缩门 / prompt 压缩门 | `agent-session.js:1875-1890, :1918-1929` / `:1735` |
| wire 透传未知事件 | `lib/agent-event-wire.ts:68`（末尾 `return event`） |
| summarization_retry 事件 | `agent-session.d.ts:93-106`、`agent-session.js:3199-3213` |
| context_edit 失效 usage 缓存 / getContextUsage | `compaction.js:152-157`；`agent-session.js:3635-3668`（null 窗口 `:3644-3652`） |
| boundary draft 写 context_edit / toolResult 可编辑 | `agent-session.js:661-662`；`session-manager.js:1019-1021` |
| ContextEditEntryDraft / ReadonlySessionManager | `extensions/types.d.ts:793-806`；`session-manager.d.ts:178` |
| session_before_compact 接管摘要 | `agent-session.js:2387-2419`；`extensions/types.d.ts:627-636` |
| modelRegistry.complete / streamSimple | `model-registry.d.ts:37-40` |
| CompactionEntry.usage / Usage.cost | `session-manager.d.ts:46-59`；pi-ai `types.d.ts:323-330` |
| annovibe 预算 / 圆环阈值 | `lib/context-budget.ts`（MIN 32768）；`lib/context-ring.ts`（70/90） |
| pi-web 成本计入 / parked / auto-compact | `pi-web/lib/session-stats.ts:116-138`；`pi-web/lib/rpc-manager.ts:922-990`；`pi-web/hooks/useAgentSession.ts:2997` |
| dsh 阈值配置 / 事务 / 裁剪 | `compaction-basic/src/config.ts`；`docs/subsystems/compaction.md`；`compaction-tool-result-pruner/` |
