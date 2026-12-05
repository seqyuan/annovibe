# 上下文自动压缩：annovibe / pi-web / dsh 三方对比 + 借鉴后的设计方案

- 日期：2026-12-05
- 基线：`0.8.229`（`main` @ `50ca9dc`）；`npm test` **1536** / `test:api` **137** / `smoke:ui` **104**（`--many 300` **107**）
- 对照对象：
  - `pi-web` `0.20.0`（`/Volumes/process/tmp/agents/pi-web`），pi SDK **1.7.0**
  - `dsh` / `deepseek-harness` `0.2.2-rc.3`（`/Volumes/process/tmp/agents/deepseek-harness`），自研 compaction 能力族
- 方法：读源码与各仓文档；**SDK 侧的事实全部以本仓已装的 `@earendil-works/pi-coding-agent@1.8.0` 为准**
  （pi-web 在 1.7.0，个别 SDK 细节可能差一个版本，文中凡涉及 SDK 行为的地方均标注了本仓 `dist/` 的文件与行号）。
  未做活体模型调用，因此本文件里的阈值/预算数字是**代码事实**，不是本机实测；凡属推断的地方显式标注「待测」。
- 状态：**对比与审核记录（证据 / 审计轨迹）**。可实施的权威设计已固化为
  **`docs/reviews/2026-12-05-compaction-design-v2.md`**（v2）——本文件保留三方对比、实测证据与 rev1→rev2 的审核修正过程；
  实施以 v2 为准。下文 rev2 标注与 v2 设计一致。
- **rev2 审核要点**（证据见各节）：
  1. P1 不能以 `isCompacting` 单独作为 hold/拒绝判据 —— 那会误伤**自动压缩**（run 内）的合法 steer；必须限定为「无 active prompt run 的独立手动压缩」。
  2. P1 的 flush 不能挂在 SSE `compaction_end` 上 —— 该事件在 wrapper 清掉 `busyOperations` **之前**发出，flush 会撞上 409；应挂在 compact POST 落定 / reconcile `running=false`。
  3. P2c「不收缩就拒绝」不成立：`appendCompaction` 在结果返回**前**已落盘，事后 throw 是把一次已成功的压缩谎报为失败；且 before/after 计量单位不一致（usage 锚定 vs chars/4 高估）。改为「报告不拒绝」，真正的 pre-append 收缩门只存在于 P4 的扩展路径。
  4. §3.4 路径 A/B 的「常态」标反了：`trackBusy("compact")` 立即 `notifyRunningChange()` ⇒ running-feed 推送 ⇒ reconcile ⇒ `agentRunning=true`，**B（静默 steer）才是稳态**，A 只是初始竞态窗口。

---

## 0. 一页结论

annovibe 与 pi-web **共用同一台压缩引擎**（pi SDK `dist/core/compaction/`），所以两者的差异全在「压缩期间产品怎么表现」；
dsh 是**自研**的能力族，差异在「压缩本身如何成为可回放、可恢复、可配的策略」。三者回答的是三个不同的问题：

| | 回答的问题 | 重心 |
|---|---|---|
| annovibe | 用户怎么**看见并控制**上下文压力 | 压力面（圆环 / 五段面板）+ 会话级预算 |
| pi-web | 压缩期间**输入与连接**怎么办 | 队列语义 + 传输语义 |
| dsh | 压缩**本身**如何成为可审计的事务 | 能力缝 + 日志锁 + 策略配置 |

annovibe 在「压力可视化」上是三者中最完整的，在「压缩期间的可交互性」「摘要调用的成本核算」「不花模型调用的先行裁剪」三处最弱。
下面 §1–§3 是证据，§4 是方案，§5 是明确不做的事。

---

## 1. 触发：一个公式 vs 一个公式 + 两个杠杆

### 1.1 引擎（annovibe / pi-web 共用）

```js
// dist/core/compaction/compaction.js:53-56, :173-176
DEFAULT_COMPACTION_SETTINGS = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 }
shouldCompact(tokens, window) => tokens > window - reserveTokens
```

两条进入路径（`dist/core/agent-session.js`）：

- `_compactBeforeNextAssistantResponse()` / `installAgentRequestProjection()` — **请求前**按**路由后**的模型判阈值
  （虚拟模型在 `prepareRequest` 里解析出 `route.model` 后再判一次，`:489-503`、`:552-555`）。
- `_checkCompaction(lastAssistant, false)` — **回复后**、`_prepareRun` 之前（`_prepareRun` 的注释写明这是
  "catches aborted responses"）。

### 1.2 annovibe 只多一个杠杆，但它比「开关」强得多

`lib/context-budget.ts` —— 会话级**上下文预算**：

- **只缩不扩**：`clampContextBudget()` 是 `min(requested, window)`；请求 ≥ 窗口一律归 `null`（= 跟随模型）。
- `MIN_CONTEXT_BUDGET = 32768`，档位 `[1, 0.5, 0.25]`。
- 注入点是**显式 `model` 克隆对象**，不是 `scopedModels`（后者在 `isContinuing` 时被 pi 直接忽略，见 tech-debt §52）。
- `MIN_CONTEXT_BUDGET` 是**活体测出来的**：4096 预算 + ~939 input ⇒ `max_tokens: 1`、`stopReason: "length"`，
  因为 pi-ai 的 `clampMaxTokensToContext()` 从同一个 `contextWindow` 推导**回复**预算。

它不是「第二个阈值配置」：缩小 `contextWindow` 会让 `shouldCompact` 与 `getContextUsage()` **同时前移**，
圆环读数和真正触发点是同一个数字。这一点是 annovibe 独有，pi-web 与 dsh 都没有等价物。

### 1.3 pi-web：有开关，无预算

- `hooks/useAgentSession.ts:2997` 的 `/auto-compact` 分支：**先 `get_state` 读活 wrapper** 再取反，
  因为 React 默认值 `true` 会和 `settings.json` 打架（注释原话： "so the toggle follows settings.json, not the React default of `true`"）。
- `grep contextBudget` 为空 —— 没有预算概念。

### 1.4 annovibe 有一个「有命令无入口」的洞

`lib/rpc-manager.ts:1299` 实现了 `set_auto_compaction`，`get_state` 也回 `autoCompactionEnabled`（`:1117`），
但**全仓（排除 `node_modules`）零调用者**：用户无法在 UI 里关掉自动压缩。
目前唯一能「提前压缩」的手段是会话预算，而它要**重建 wrapper**（不能走 `setModel()`：那条路会重置 thinking level）。

这不必是缺陷 —— 但应当是**写下来的产品决定**，而不是留一个死命令。

### 1.5 dsh：另一套量纲

```
threshold = floor(min(W × 0.8, W − O − headroomTokens))   # headroomTokens 默认 65536
retainRatio = 0.16                                        # 保留最近 16% 的 (W − O) 逐字
maxTokens   = headroomTokens（默认 65536）                 # 摘要输出上限
compactionRetries = 1 ; maxOverflowRetries = 1 ; auto = true
modelPolicies: [{ provider, model, thresholdRatio, headroomTokens, retainRatio | retainTokens, maxTokens }]
```
（`packages/compaction/compaction-basic/src/config.ts`、`README.md`）

实质差异：**pi 的 16384 是绝对预留**（对所有窗口一视同仁），dsh 把「输出预留」与「压力余量」分开算且支持按模型覆盖。
代价同样真实：dsh 自己的 README 写明默认 65536 headroom 在小窗口路由上直接**配置失败**并拒请求
（`MODEL_SWITCH_COMPACTION_FAILED`）。annovibe 的 32768 floor 是同一类教训的另一面 —— 两仓独立踩到，说明这是这类设计的固有风险。

---

## 2. 切点、保留、事务

### 2.1 SDK：一层

`findCutPoint` / `findProjectedCutPoint`（`compaction.js:337`、`:558`）按 `keepRecentTokens` 反向累加，
遇到 turn 起点就 `isSplitTurn` 对齐 —— 保证不把一轮从中间劈开。

**annovibe 在这之上补了 SDK 的一个洞**（`lib/rpc-manager.ts:1265-1283`）：

```ts
// pi's compact() does not guard against empty messagesToSummarize — use findCutPoint
// to pre-check and throw a clean error instead of generating a useless empty summary.
const cutPoint = findCutPoint(pathEntries, boundaryStart, pathEntries.length, keepRecentTokens);
const historyEnd = cutPoint.isSplitTurn ? cutPoint.turnStartIndex : cutPoint.firstKeptEntryIndex;
if (historyEnd <= boundaryStart) throw new CompactionError("too-short", "Conversation is too short to compact");
```

这省掉一次**白花的模型调用**。pi-web **没有**这层预检（`lib/rpc-manager.ts:1927` 直接调 `compact`），
依赖 SDK 抛错 + `compactError` 展示。

### 2.2 dsh：三层，SDK 一层都没有

1. **tool-result pruner**（`compaction-tool-result-pruner`）：确定性头/中/尾截断，**不花模型调用**；
   按 Unicode code point 而非 UTF-16 切（不能劈代理对，grapheme cluster 仍可能被劈，文档自己承认）；
   修剪后若已降到阈值以下 ⇒ **整个摘要跳过**。
2. **image offload**（`compaction-image-offload`）：图生能力已不可用的路由把超预算图片换成占位符，
   由 `agent/request-error` 触发，且「已记录的省略在摘要失败或取消后仍生效」。
3. **region 平衡**：`toolPairingBalancedBefore/After` 校验边界，允许压缩**一轮内部的早期已闭合 step** ——
   「保留整轮」不是它的粒度。

annovibe / pi-web 在工具结果上只有一处预算：**SSE 线上的图像预算**
（`MAX_INLINE_IMAGE_CHARS` 256 KiB / 帧 → `applyContextDeferral` → `/api/sessions/[id]/media` 懒取）。
那是**传输**预算，不是**上下文**预算，两者不可互相替代。

### 2.3 事务性：dsh 最强的一节，也是另两者没有概念的一节

annovibe / pi-web：单进程 `AgentSession`，`isCompacting` 门控，写完 `compaction` 条目
（`summary` + `firstKeptEntryId` + `tokensBefore` + `details` + `usage`）后 reload。没有持久锁。

dsh 的 bracket **就是**事务（`docs/subsystems/compaction.md`）：

```
compaction/start (turn: number | null)
  → summarization
  → compaction/summary + 替换 user/message (surfaceOp: replace, startSeq..endSeq)
compaction/end
```

四个「买了才明白」的设计点：

- **锁包住整个操作、最后才释放** ⇒ 崩在中间留下**孤儿 start**（可检出），而不是一个**谎称完成的 end**。
- **`shadowedRange` 是 surface 位置跨度，不是 seq 数字区间**：前一次 replace 会把新 seq 的摘要节点落在旧位置，
  `start` 可以**大于** `end`；权威集合是 `shadowedSeqs`（surface 顺序）。
- **两种稳定性校验**：自动路径要求 whole-surface 稳定，手动路径只要求**选中 span** 稳定 ——
  于是「摘要跑着时注入的上下文」被保留，而不是被无声吞掉。
- **摘要不收缩就拒绝**（`rejects a summary that does not shrink its source`）。SDK 无此检查。

这一节的结论对 annovibe 是：**不必抄**。单进程 + 内存门控在这个产品形态里够用；
但「摘要不收缩就拒绝」是一个**真实**的补强意图 —— 只是在 SDK 默认路径上它只能做成「报告」，真正的拒绝门在 P4（见 §4 P2c，rev2 已重设）。

---

## 3. 三处可以直接量化的差距

### 3.1 摘要请求不复用前缀缓存（成本量级差异）

```js
// dist/core/compaction/compaction.js:513-533
buildSummarizationContext(promptText) => {
  systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,          // "You are a context summarization assistant…"
  messages: [{ role: "user", text: `<conversation>${serializeConversation(llmMessages)}</conversation>` + basePrompt }]
}
```

整段被 shadow 的历史被**序列化成文本重新发一遍**，外加一个**独立的新 system prompt** ⇒ 前缀缓存全 miss，
压缩成本 ≈ 全量重读被压缩区间。

dsh 明确反其道：

> Replaying the system prompt held by the `system/message` at surface node 0, the last routed request's tools,
> and the shadowed-region messages **byte-for-byte** makes the auxiliary call a genuine prefix of the conversation,
> so only the trailing instruction and the summary output are uncached.

另外 SDK 的 `_reserveTokens` 参数已被标注 **"Unused. Kept for existing callers; summaries use the model's output limit (#9512)"**
（`compaction.js:497-499`）—— 摘要输出上限与预留无关。

### 3.2 压缩成本在 annovibe 完全不可见（会话消耗是**少算**的）

- `CompactionEntry.usage?: Usage` 存在于 SDK（`dist/core/session-manager.d.ts:46-59`），
  但 **annovibe 的类型里没有它**（`lib/types.ts:173-180`）。
- `hooks/useAgentSession.ts:574` 的 `sessionStats` 只累加 `role === "assistant"` 的消息：

```ts
for (const msg of messages) { if (msg.role !== "assistant") continue; … }
```

于是 `ContextBreakdown` 的「会话消耗」（输入 / 输出 / 缓存读 / 缓存写）**系统性少算每一次摘要调用** ——
而长会话里摘要往往是单次最贵的那一次调用。

**更严重的是它还会变小。**`messages` 是**compaction-aware 的投影列表**：一次压缩把被摘要的历史移出投影，
那些 assistant 消息就不再被累加 ⇒ 一次压缩之后「会话消耗」**回落**。用户看到的是「用了一上午的计数被清零」。
pi-web 的 `lib/session-stats.ts:116-138` 的注释把这条当作已解决的教训写在函数头上：

> Compaction only appends a summary entry — the summarized history stays in the file — so these totals grow
> monotonically for the life of the session. Totals computed over the active context alone (the compaction-aware
> message list) shrink whenever old history is summarized away, **which is what made the UI token/cost counters
> appear to be reset after compaction.**

它的修复方式正是「按**文件里所有 entry** 累加（含 compaction / branch_summary / usage entry），而不是按投影列表」。
annovibe 今天正好是后者。所以这不是「少算一点」，是**两个错误叠加**：漏掉摘要成本 + 压缩后回落。

这是「一个状态数字悄悄省略了真实成本」，与 `AGENTS.md` 反复强调的
「a status word pretending to be a fact」是同一类错误，只是方向相反（少说，而不是多说）。

### 3.3 摘要重试不可见

SDK 1.8 会发 `summarization_retry_scheduled` / `_attempt_start` / `_finished`
（`dist/core/agent-session.d.ts:93-106`、`agent-session.js:3199-3213`）。

- pi-web 因此能在**退避等待期间**显示「第 N 次、错误是什么」，并在 `compaction_end` / `auto_compaction_end` 一并清掉
  （防止流断掉漏了 `_finished` 时 banner 挂在不动的输入框上）。
- **annovibe 完全不处理这三个事件**（`grep summarization_retry` 为空）。退避期间用户只看到「压缩中」，
  原因要等最终 `compaction_end` 的 `compactError`。

### 3.4 压缩期间的输入：**不是 409，而是「误报 409」**

先纠正一个容易误判的点：annovibe **有** steer / follow-up（`components/ChatInput.tsx:1125-1135`、
`hooks/useAgentSession.ts:1808-1880`），`ChatWindow.tsx:532-533` 在 `agentRunning` 时把它们接上。
所以**流式期间**发送走的是 steer，不是 409；**自动压缩**发生在 run 内，因此也不受影响。

真正的窗口是**手动压缩**（`/compact`），而这里有一个
**两条路径并存**的问题 —— 走到哪一条取决于期间有没有一次 `reconcileAgentState` 落地。
**注意（rev2 更正）：B 才是稳态，A 只是初始竞态窗口** —— `trackBusy("compact")` 一进入就调
`notifyRunningChange()`（`lib/rpc-manager.ts:1741`），running-feed 立即推送 ⇒ `running_feed_start` reconcile
（`hooks/useAgentSession.ts:2127-2129`）⇒ `agentRunning=true`。所以手动压缩开始约一个 RTT 后就进入 B；
A 只存在于「点击 /compact 到 feed/reconcile 落地」之间（或 feed 传输不可用时）。两条都错，修法（P1）同时覆盖。

**路径 A（初始竞态窗口）：`agentRunning` 尚为 `false` ⇒ 普通 Send ⇒ 409**

1. `GET /api/agent/[id]` 回的 `running` 是 `session.isBusy()`（`app/api/agent/[id]/route.ts:185`），
   它**含** `inner.isCompacting`（`lib/rpc-manager.ts:435-437`）。
2. 但客户端的状态轮询在 `agentRunningRef.current === false` 时**不**调 `reconcileAgentState`
   （`hooks/useAgentSession.ts:2146-2150` 的 `else if` 只做文件 reload），而 reducer 对
   `compaction_start` 只 patch `isCompacting`（`lib/agent-event-model.ts:476-478`）。
   ⇒ 手动压缩期间 `agentRunning` **保持 false**，除非恰好有 mount / `foreground` / `running_feed` 触发一次 reconcile。
3. 于是 `ChatWindow.tsx:532-533` 不传 `onSteer` ⇒ 发送按钮是普通 Send ⇒ 发 `type: "prompt"`。
4. 服务端 `prompt` 分支先查 `activePromptRunId !== null || this.isBusy()`，`isBusy()` 含 `isCompacting`
   ⇒ 抛 `SessionBusyError` ⇒ **HTTP 409 `SESSION_BUSY`**。
5. 客户端把 409 一律解释成**另一个 tab 抢了 run**（`hooks/useAgentSession.ts:1541-1552`）：

```ts
setAgentError("This session is already running in another tab. Showing that active run instead.");
agentRunningRef.current = true; setAgentRunning(true); …
void connectEvents(failedSid, { replay: true });
```

也就是说：用户在自己这一 tab 点 `/compact`，然后在同一 tab 里发一句话，会被告知**另一个 tab 正在跑**，
同时 UI 进入 running 态。这句话是**假的**，而且它把「压缩中」这个正常状态伪装成了冲突。

**路径 B（稳态，reconcile 落地后）：发 `steer`，SDK 静默排队**

一旦 reconcile 把 `agentRunning` 翻成 true（`isBusy()` 为真），
`ChatWindow` 就接上 `onSteer` ⇒ 发送走 `type: "steer"` ⇒ 服务端 `trackBusy("steer", inner.steer(…))`。
而 SDK 的 `steer()` **没有压缩门**（`dist/core/agent-session.js:1875-1890` / `:1918-1929` 直接
`_steeringMessages.push` + `agent.steer()`），所以不报错。
后果是：这句话被排进**steering 队列**，而手动压缩并不会跑 agent 循环 ⇒ 它要等到用户**下一次**发 prompt 起的 run，
作为「第一轮之后的注入」被投递（steering 的语义就是 “after the current assistant turn”）。
用户看到的是一条已发出的消息，它在几分钟后变成一条插进别人回合中间的 steer。

**结论：同一个动作，两种错误**。把它们分开修的成本远高于让「发送」不再依赖 `agentRunning`（P1）。

对照 pi-web（`lib/rpc-manager.ts:922-990`）把 SDK 的拒绝
（`Cannot submit a prompt while compaction is in progress`）**变成队列**，细节密度说明是踩出来的：

- `parkedDuringCompaction` 在 `compaction_end` **无论成败** FIFO 释放（对齐 TUI 的 `compactionQueuedMessages`）；
- 一个 parked prompt 按 `steer` 投递：第一条起 run、其余 join，**不能一次性全投**
  （第一个 prompt 的 `input` handler 慢就会乱序）；
- 拒绝处理跑在微任务里，可能落在那次 compaction **已经 flush 之后** ⇒ 自己再 flush 一次（`!inner.isCompacting`）；
- 条目一直留到投递真的拿到 admission ⇒ Recall / Stop 还能收回文本；
- `get_state.queuedMessages` / `queue_update` **合并** pi 自己的队列与 parked 队列，`clear_queue` 两者都还（连 images）。

dsh：`compactNow()` 先**同步**占 idle admission，后续唤醒的 prompt 按 FIFO 等 idle task settle，
压缩中 `/compact` 报 unavailable —— 语义接近 annovibe，但**prompt 不丢**。

---

## 4. 借鉴后的设计方案

四项，按「性价比 × 风险」排序。每项给出：借鉴来源 / 现状 / 设计 / 不变量 / 验收断言 / 不做条件。

### P1 —— 压缩期间不再误报 409（客户端持有 + 服务端文案）

**借鉴来源**：pi-web 的 parked queue（语义），但**不搬它的实现**。

**为什么不搬服务端队列**：annovibe 的 admission 是 `activePromptRunId` + `busyOperations` + `assertPromptStillAdmitted()`
在每个 `await` 之后复检的**围栏**（`AGENTS.md`「Prompt admission and queue visibility」）。
在里面塞一个 parked 列表，就要在「park → 放弃 → 释放」的每个分支重新解释围栏语义，
还要处理 Recall 归还 images、`pendingPromptCount` 计数、`queue_update` 广播 —— 这是 pi-web 用 90 行注释换来的东西。
手动压缩是**用户自己发起、几十秒内结束**的动作，用客户端等待即可覆盖全部现实场景。

**设计（rev2）**

0. **先区分「独立手动压缩」与「run 内自动压缩」——这是 rev1 最大的缺陷。**
   自动压缩发生在一次 prompt run 内（`busyOperations` 含 `"prompt"`、`activePromptRunId !== null`），
   此时 steer 是**正确**行为：SDK 把它排进队列，run 恢复后在下次 LLM 调用前消费（pi-web 文档原话：
   “auto-compaction runs inside a run, where prompts queue as steer / follow-up anyway”）。
   **只有「无 active prompt run 的独立手动压缩」才需要 hold。**
   - 服务端判据：`busyOperations.has("compact") && activePromptRunId === null`（不能只看 `inner.isCompacting`，
     那会把 run 内自动压缩也算进去）。`get_state` 新增一个布尔 `standaloneCompaction` 暴露它。
   - 客户端判据：`isCompacting && !hasActiveRun`（`hasActiveRun` 来自 `get_state` / reconcile，不是 `agentRunning` ——
     `agentRunning` 在手动压缩时会被 feed 翻成 true，正是 §3.4 路径 B 的成因，不能拿它当判据）。
1. **hold**：当「独立手动压缩」且 `handleSend` 被调用时，**不发请求**，把提交（text + images + docs + skill）存进
   `heldUntilCompactionEnd`，optimistic 气泡换成一条「压缩结束后发送」队列行（复用 `queuedMessages.steering` 渲染 +
   `StreamingStatusBar.queuedCount`，加 `held` 标记）。这同时堵住 §3.4 两条路径（A 的假 409 与 B 的静默排队）。
   **run 内自动压缩不 hold** —— 那条路照旧走 steer。
2. **flush 触发点：compact POST 落定，不是 SSE `compaction_end`（rev2 关键修正）。**
   SDK 在 `inner.compact()` **内部**、返回之前就 `_emit(compaction_end)`（`agent-session.js:2456-2462`），
   而 wrapper 的 `trackBusy` finally（从 `busyOperations` 删 `"compact"`）要等 promise resolve 之后才跑
   （`lib/rpc-manager.ts:1744-1748`）。所以客户端收到 `compaction_end` 时服务端**可能仍 busy** ⇒ 此刻 flush 发 prompt 会撞 409。
   正确触发：
   - **本 tab 发起的压缩**：`handleCompact` 的 `await sendAgentCommand(...)` **resolve/reject 之后**（那时 `trackBusy` finally 已跑完）再 flush；
   - **别的 tab / 设备发起的压缩**：reconcile 报 `running === false` 时 flush。
   flush 走**正常** `handleSend`（leafId / model / thinkingLevel / toolNames 取 flush 时当前值），不引入第二套投递路径。
3. **abort 不另开 flush 口**：`abortCompaction()` 必然产生 `compaction_end(aborted:true)`（`agent-session.js:2466-2477` 的 catch），
   而本 tab 的 abort 会让原 compact POST reject ⇒ 同样落在第 2 条的「POST 落定」触发上。
   **一个幂等 flush 点**即可，不要「abort 立即 flush + compaction_end 再 flush」的双触发（会重复投递）。
4. 文本随 `lib/draft-store.ts` 落盘（`held` 也进 draft），刷新不丢；刷新后**只恢复成草稿**，不自动发送。
   注意 draft-store 按项目约定**只存文本、不存附件**（`AGENTS.md`「Composer drafts」）—— held 的 images/docs 刷新后会丢，
   这与现有发送失败恢复的行为一致，但要在 UI 上说清楚（恢复的草稿不带附件）。
5. 服务端 `SESSION_BUSY` 文案按真实原因分支（见下）；这是**兜底**，不是主路径。
6. **服务端只在「独立手动压缩」时拒 `steer` / `follow_up`**（`reason: "compacting"`），判据同第 0 条
   （`busyOperations.has("compact") && activePromptRunId === null`）。**绝不能**以 `inner.isCompacting` 单独拒绝 ——
   那会打断 run 内自动压缩的合法 steer，是本项要引入的回归。

**服务端文案**（`lib/rpc-manager.ts`
`prompt` 分支 + `app/api/agent/[id]/route.ts:101-104`）：`SessionBusyError` 增加 `reason: "compacting" | "running"`。
`compacting` 时消息为「正在压缩上下文，请稍候再发送」，路由仍回 **409 + `code: "SESSION_BUSY"`**（不改协议），
客户端**只对 `running` 走**「另一个 tab」那条分支。

**不变量**

- **不改 admission 围栏**：持有的提交只活在客户端（不引入服务端队列）。服务端 `prompt` 的准入逻辑一行不动
  （`assertPromptStillAdmitted()` 的复检点不新增、不减少）；新增的只是 `steer` / `follow_up` 在**独立手动压缩**时的提前拒绝，
  判据是 `busyOperations.has("compact") && activePromptRunId === null`，**不碰** `prompt` 那条围着 `activePromptRunId` 的围栏，
  也**不碰** run 内自动压缩的 steer。
- **不新增投递路径**：flush 必须调用 `handleSend` 本身，不是 `sendAgentCommand({type:"prompt"})` ——
  否则 skill 展开、`branchLeafPinRef`、`dropOptimisticUserEntry` 的回滚都会漏。
- **flush 必须在 wrapper 真正空闲后**：触发点是 compact POST 落定 / reconcile `running=false`，**不是** SSE `compaction_end`
  （后者早于 `trackBusy` finally，见设计第 2 条）。这是 rev1 会撞 409 的根因。
- **压缩中按下的发送，其「发送时刻」的参数按 flush 时的当前值取**：用户在压缩期间又切了模型，就该用新模型 ——
  这一点必须写进注释，否则以后有人会「修」成快照。
- **不做自动发送**：刷新 / 切 session / 切 cwd 时只恢复草稿（且不带附件，同 draft-store 约定）。
- **一个 hold 状态、一个幂等 flush 点**：`held` 不分「因压缩 hold」与「因 run hold」两套（run 期间走 steer，不 hold）；
  flush 只由「POST 落定 / running=false」触发一次，abort 不另开口。判据与触发各写在**一处**。

**验收断言**

- `lib/compact-held-send.test.mjs`（纯）：**独立手动压缩**期间 `hold` 一次 ⇒ 零次 `fetch`；compact POST 落定 ⇒ 恰好一次 flush，参数为 flush 时当前值。
- **两条路径都要盖住**：同一用例分别以 `agentRunning = false`（路径 A）和 `agentRunning = true`（路径 B）跑，都必须零请求。
- **自动压缩不得被误伤（rev2 新增，这是回归守卫）**：`isCompacting && hasActiveRun`（run 内自动压缩）时发送 ⇒ **走 steer、不 hold**；
  没有这条，第 0 条的判据收窄就没有被测到，很容易被人「简化」回 `isCompacting` 单独判据。
- **flush 时机（rev2 新增）**：模拟「SSE `compaction_end` 先到、compact POST 后落定」⇒ flush 只在 POST 落定后发一次，
  且在 `compaction_end` 到达的那一刻**零** prompt POST（否则就是 rev1 的 409 竞态）。
- `npm run smoke:ui` 新增一条：fixture 进入独立手动压缩，输入并 Enter ⇒ 「压缩结束后发送」行、**零个** `type:"prompt"` / `type:"steer"` POST；
  压缩落定后该行消失且出现**一个** `type:"prompt"` POST。
- `test:api` 新增 15aq：**独立手动压缩**期间发 `prompt` ⇒ 409 `SESSION_BUSY` `reason:"compacting"`；发 `steer` ⇒ 同样 409；
  **run 内自动压缩**期间发 `steer` ⇒ **200**（正常排队，不被拒）；非压缩的 run 冲突仍回 `reason:"running"`。

**不做条件**：如果将来出现「一个项目被多 tab 长期挂着、且压缩很频繁」的证据，再考虑服务端 parked queue。
在此之前不做 —— 不要为一个几十秒的窗口建一套队列。

---

### P2 —— 压缩的可观测性：重试、成本、不收缩提示

**借鉴来源**：pi-web 的 `summarization_retry_*` banner（`docs/agents/sessions.md` §「A compaction's or branch summary's summarizer retries on the same budget」）
+ `computeSessionStats()` 计入 compaction usage + dsh 的「摘要不收缩」意图（默认路径只能报告，见 P2c rev2）。

#### P2a 重试可见（小）

**可行性已核实（rev2）**：`projectClientEvent()` 对未知事件是 `return event` 透传（`lib/agent-event-wire.ts` 末尾），
所以 `summarization_retry_*` **已经到达客户端**，本项只需改客户端 reducer，**不需要**动服务端 wire 投影。
（不要顺手加一个「转发这三个事件」的服务端改动 —— 那是多余的。）

`lib/agent-event-model.ts` 的 `AgentEventState` 增加

```ts
compactRetry: { attempt: number; maxAttempts: number; errorMessage?: string; actionHint?: string } | null;
```

三个 case（名字与形状取自 `agent-session.d.ts:93-106`）：

| 事件 | patch | 说明 |
|---|---|---|
| `summarization_retry_scheduled` | `{ compactRetry: { attempt, maxAttempts, errorMessage } }` | 错误文案走**既有** `classifyProviderError()`（`lib/provider-error.ts`），绝不透传 provider 原文 |
| `summarization_retry_attempt_start` | `{ compactRetry: 保留，attempt 覆盖 }` | |
| `summarization_retry_finished` | `{ compactRetry: null }` | |
| `compaction_end` / `auto_compaction_end` | `{ compactRetry: null, … }` | **必须**清，pi-web 的同一条教训：流断掉时会漏掉 `_finished`，banner 会挂在不动的输入框上 |

展示位置：**`ContextBreakdown` 面板内**（该组件已有的 `compact.error` / `compact.info` 两处 props 旁边），
不回到 `/` 触发钮 —— `AGENTS.md`「The context ring is the one pressure surface」的单一入口规则。
压缩进行中的行文案从「压缩中…」变为「压缩中… · 第 N 次重试」。

#### P2b 压缩成本进「会话消耗」（小，且它修的是一个假数字）

**关键**：`sessionStats` 的统计基准要从「投影后的 `messages`」换成「**文件里所有 entry**」——
这是 pi-web 已经付过学费的那一步（见 §3.2 的引文），也是本项唯一一处会同时修掉「漏算」与「压缩后回落」两个症状的决定。
**还有第三个症状（rev2 补充）**：`messages` 是**分页加载的尾部窗口**（`limit=50`），所以今天的 `sessionStats`
连「未加载的更早历史」都不算 —— 点一次 “Load earlier” 总数就变。换成全量 entry 基准一并修掉这个。
annovibe 已经有现成的入口：`lib/session-reader.ts` 本来就读了全量 entry，`SessionContext` 里带 `compactions` 元数据；
需要的是把 compaction / branch_summary / `usage` 三类 entry 的 usage 一并累加，而不是再开一条读文件的路径。

1. `lib/types.ts:173` 的 `CompactionEntry` 补 `usage?: Usage`；`BranchSummaryEntry` 同理（SDK 两者都有，`session-manager.d.ts:53, :65`）。
2. 服务端在会话读取时把这三类 entry 的 usage 汇总成一个 `sessionUsage`（与 `compactions` 元数据同一路返回），
   **不要**把它塞进某条消息 —— 它不属于任何一条投影消息，`entryIds` 的对齐规则不该被它污染。
3. `hooks/useAgentSession.ts:574` 的 `sessionStats` 改为「assistant 消息的 usage + `sessionUsage`」，
   并把面板那一段加一行 `压缩` —— **说清楚它含什么，而不是让它自己解释**。
4. `compactInfo` 已有 `tokensBefore / tokensAfter / reducedBy`；把 `usage.cost` 一并给出（SDK 的 `Usage` 带 `cost`）。

#### P2c 摘要不收缩：**报告，不拒绝**（rev2 重设；借鉴 dsh 的意图，不搬它的时机）

**rev1 的「`after >= before` 就 throw `not-shrunk`」不成立，两个独立原因：**

1. **写盘发生在结果返回之前。**SDK 的 `AgentSession.compact()` 先 `appendCompaction(...)`（`agent-session.js:2432`），
   再算 `estimatedTokensAfter`（`:2435`），然后才 return。也就是说 wrapper 的 `compact` 分支拿到 `result` 时，
   compaction 条目**已经落盘**。此时 throw 是把一次**已成功**的压缩谎报为失败 —— 正是 `AGENTS.md` 反复禁止的
   「a status word pretending to be a fact」。它**无法撤销**那次写入。
2. **before / after 计量单位不一致。**`tokensBefore` 来自 `estimateProjectedContextTokens`（有有效 assistant usage 时
   **以 usage 为锚**，`compaction.js:110-135`）；`estimatedTokensAfter` 来自 `estimateMessagesTokens`（**纯 chars/4**，
   `agent-session.js:82-88`），而 `estimateTokens` 自己的注释写明它 **“conservative (overestimates tokens)”**（`compaction.js:198-200`）。
   于是「after（高估）≥ before（实测）」可以在**真实收缩**时成立 ⇒  naive 检查会误拒。

**修正后的设计：**

- **默认路径：只报告。**`compact` 分支照旧返回 `tokensBefore / tokensAfter / reducedBy`；当 `reducedBy === 0`
  （或 `after >= before`）时，`compactInfo` 追加一句**估算口径**的提示：「本次压缩未明显缩小上下文（估算），
  可能是保留尾部较大或摘要偏长」。这是**信息**，不是错误；不新增 `CompactionError.reason`，不改 HTTP 状态。
- **真正的 pre-append 收缩门只存在于 P4 的扩展路径。**`session_before_compact` 里我们**自己生成摘要**、
  在返回 `{ compaction }` 之前用**同一估算器**比较摘要与被 shadow 区间，不收缩就**不返回**（落回 SDK 默认）。
  那里才有「摘要已生成、尚未 append」的窗口，dsh 的 reject 语义才成立。默认路径没有这个窗口，不要假装它有。

**验收断言**

- `lib/agent-event-model.test.mjs`：三条重试事件 + 两条 `*_compaction_end` 的 state 序列（含「只来 scheduled、不来 finished」时被 `compaction_end` 清掉）。
- `lib/session-usage.test.mjs`（纯，抽成一个模块）+ `test:api` 15ar：含一条带 `usage` 的 compaction 条目的会话，
  `sessionStats` 必须比「只算 assistant」大且差额恰好等于该 usage；**且在压缩前后调用同一会话，总数单调不减**
  （这是 §3.2 那条回落缺陷的唯一直接断言）。
- `npm run smoke:ui`：面板在压缩重试中显示「第 2 次重试」，面板不关；`reducedBy === 0` 时显示估算提示而非错误。

**不做条件**：不要在默认路径加任何「拒绝」语义（理由见上）。若将来做了 P4，收缩门在那里以同一估算器实现。

---

### P3 —— 工具结果裁剪（dry-run 优先；**前置依赖 tech-debt §38**）

**借鉴来源**：dsh 的 `compaction-tool-result-pruner` 的**定位**（不花模型调用、可完全避免摘要），
不是它的实现（601 行 region 逻辑属于它自己的能力缝，不需要）。

**为什么它必须有前置依赖**：让裁剪真正降压力，就必须**写进会话**，SDK 的两条判据才会看到：

- `estimateProjectedContextTokens(projection, branch)`（`compaction.js:137-157`）对 `context_edit` **专门失效**了 usage 缓存
  （`:154`）。也就是说 `context_edit` 是 SDK 认可的「降低已测压力」的唯一手段。
- 只改请求（`context_with_system` 钩子返回 `{ messages }`）**不会**移动 `shouldCompact` 的阈值，只是让这一次请求更小 ——
  能省 provider 账单，不能省一次摘要调用。**这不是本项的目的，因此不做「纯请求侧」版本。**

写 `context_edit` 的合法通道：`turn_end` / `agent_before_settle` 的 `SessionBoundaryDraft` 里带 `ContextEditEntryDraft`
（`dist/core/extensions/types.d.ts:793-806`）。`ctx.sessionManager` 是 `ReadonlySessionManager`（`Pick<…>`，**没有** append 方法），
所以**不能**在任意钩子里直接 `appendContextEdit()`。
**写路径已核实可行（rev2）**：`_applyBoundaryDrafts` 明确处理 `context_edit` draft ⇒ `manager.appendContextEdit(draft.targetId, draft.replacement)`
（`dist/core/agent-session.js:661-662`），且 `appendContextEdit` 接受 `toolResult` 角色为目标（`session-manager.js:1019-1021`）。
也就是说「在 `turn_end` 边界写一条针对工具结果的 `context_edit`」是 SDK 支持的，不需要任何 hack。

**而这就撞上了 tech-debt §38**：显示路径目前**不应用** `context_edit`（`lib/types.ts` 的 union 也没有它）。
§38 的验收是「显示路径改用 `buildSessionProjection()`」—— 如果照那样做，被裁剪的工具结果会**显示裁剪后的文本**，
原文在 UI 里再也看不到。那与本项要的东西正好相反。

**因此本项的定义是（也是它必须先写下来的原因）**：

- 显示路径**永远显示原文**，并在该工具结果上打一枚徽章：「已裁剪 · 原文 N 字符 · 模型可见 M」；
  点开看的就是原始 entry（那份数据一直在文件里，裁剪只是另一个 entry）。
- 也就是说 §38 的落地必须区分两种 `context_edit`：
  - `replacement: null`（**省略**）⇒ 跟随投影，该条不进显示（§38 的原始诉求，针对失败恢复）；
  - `replacement: { content }`（**替换**）⇒ **仍显示原文 + 徽章**。
- 这条区分必须写进 `lib/types.ts` 的类型注释与 `session-tail.ts` 的投影函数，并且**只能有一处**判断
  （「一个决定一个地方」，参照 `lib/command-env.ts` / `lib/models-config-write.ts` 的写法）。

**设计（若 §38 先行落地且采用上述区分）**

1. 注册在 `turn_end` 边界：对**本轮**产生、且文本 > 阈值的工具结果写一个 `ContextEditEntryDraft`（头/尾保留 + 中间省略标记）。
   只有本轮的、只有文本块：图片块不动（图片有自己的传输预算，两套预算不互相掩盖）。
2. 门控沿用本项目已经验证过的形状（`subagent-ceiling-model.ts` 的模式）：
   `ANNOVIBE_TOOL_RESULT_PRUNER` = `off` | `dry-run`（**默认**） | `enforce`。
   dry-run **只记一行**、不写 entry，因此上线即不改变行为。
3. 阈值只有一个来源：一个纯模块导出 `planToolResultPrune(blocks, { maxChars })`，返回 `null` 或替换内容。
   门槛按**字符**判（与 dsh 的 code point 一致），不引入 tokenizer。
4. 记录一行审计（`~/.pi/agent/` 下，best-effort、封顶 1 MiB，形状照 `lib/subagent-audit.ts`）：
   `{ ts, sessionId, toolName, charsBefore, charsAfter }`。**不记内容。**

**不变量**

- **模型看不到被删的中段，就必须能拿回来**：裁剪文本里显式写「省略 N 字符，可用 read 重新读取该文件/或 rerun 该命令」，
  并带原始长度。裁剪不能造成「不可再生的信息丢失」—— 对 `bash` 输出尤其要谨慎（命令可能不可重跑，例如有副作用）。
  ⇒ **第一批只覆盖纯读工具**（`read` / `grep` / `find` / `ls`），`bash` 与 MCP 工具不在首批范围。
- **未达标不写**：`charsAfter >= charsBefore` 一律不写 entry（否则每次 turn 都往文件里加噪声）。
- **不在压缩路径上写**：只在 `turn_end`，绝不在 `session_before_compact` 里写 —— 那会在摘要选好区间之后再改区间。

**验收断言**

- `lib/tool-result-pruner.test.mjs`（纯）：阈值边界、代理对不被劈、图片块不动、`charsAfter >= charsBefore` 返回 `null`。
- `lib/tool-result-pruner-runtime.test.mjs`：`off` 不写、`dry-run` 不写且记一行、`enforce` 写一条 `context_edit` draft。
- `test:api` 15as：`enforce` 下跑一轮大文件 `read`，`GET /api/sessions/[id]` 的**显示**仍是原文 + 徽章字段，
  而 `get_state.contextUsage.tokens` 相比 `off` 同场景**下降**（这是「真的降了压力」的唯一证据）。
  这一点成立是因为 `getContextUsage()` 算的正是 `buildSessionProjection()` + `estimateProjectedContextTokens`
  （`dist/core/agent-session.js:3646-3660`），而后者对 `context_edit` 失效 usage 缓存 —— 也就是说这个数字
  **与 `shouldCompact` 看的是同一个投影**，不存在「降了请求、没降阈值」的假降。
  探针里要小心一个坑：`getContextUsage()` 在「最新一次 compaction 之后还没有助手回复」时返回 `tokens: null`
  （`:3644-3652`），探针必须在一个助手回复之后读，否则拿到的是 `null` 而不是一个变小的数字。
- `npm run smoke:ui`：徽章渲染 + 点开显示原文。

**不做条件**：先做**测量**——取 3 个真实长会话，统计「工具结果文本」占当前 context 的比例。
若占比 < 25%，本项收益不足，不做（那时 dsh 的做法在它自己的产品里成立，在这里不成立）。

---

### P4 —— 摘要复用 warm prefix（先测后做）

**借鉴来源**：dsh 的「replay 真 system prompt + 上次请求的 tools + shadowed 消息，逐字节」。

**唯一通道**：`session_before_compact` 钩子可以整体接管摘要内容
（`dist/core/agent-session.js:2387-2419`：handler 返回 `{ compaction: { summary, firstKeptEntryId, tokensBefore, usage, details } }` 即走扩展路径），
annovibe 目前**没有**注册这个钩子。

**为什么先测再做**：要复用前缀，就得在扩展里自己发一次模型调用。具体 API 已核实（rev2）：
`ctx.modelRegistry.complete(model, context, options)` / `streamSimple(...)`（`dist/core/model-registry.d.ts:37-40`）
带请求时鉴权，`ctx.model` 给当前模型 —— 所以「在扩展里发摘要请求」是**可行的**，不是假设。
难点不在能不能发，而在**与请求层一致的 tools 投影 + 逐字节 system prompt**：任何一处不一致都会让「prefix」不再是 prefix，
省不到缓存还多花一次调用。而收益上界取决于「压缩多久发生一次」：

**测量协议（先做这个，不做就无从判断）**

1. 取 5 个真实的、发生过 ≥1 次压缩的会话，从 `CompactionEntry.usage` 读出每次摘要的 input/cacheRead/cost
   （这需要先做 P2b —— 顺序上 P2b 是 P4 的前置）。
2. 计算「若 cacheRead 命中，理论上可省多少」，与「用户一天的总消耗」比。
3. 若摘要调用占总消耗 < 5%，**不做**，把这条结论写进本文件 §5。

**若要做**，形状是：一个内联扩展（`lib/compaction-warm-prefix-extension.ts`），
`session_before_compact` 里：
① 从 `preparation` 拿被 shadow 的 entries；② 用 `lib/system-prompt-extension.ts` 里**同一个**拼装函数取回当轮 system prompt
（不得复制一份）；③ 用当轮 `tools` 的**同一份**投影（`getActiveToolNames()` 对齐，`AGENTS.md` 已有一条同样的坑）；
④ 发请求取得摘要文本；⑤ 返回 `{ compaction: {...} }`；⑥ 失败时**不返回**（落回 SDK 默认路径），并记一行原因码。

**不变量**

- **失败必须落回默认路径**：任何异常都不能让压缩失败（SDK 默认摘要只是更贵，不是错的）。
- **不复制 prompt 拼装逻辑**：必须调用 `lib/system-prompt-extension.ts` 里的那个函数。复制一份 =
  改一处忘一处，而 prefix 一旦不一致，收益静默归零（没有任何断言会红 —— 这正是最危险的形状）。
- **`usage` 必须原样带回**，否则 P2b 的成本账又少一笔。

**验收断言**

- `test:api` 15at：一次压缩后，`CompactionEntry.fromHook === true` 且 `usage` 非空。
- `lib/compaction-warm-prefix-guards.test.mjs`（源码守卫）：扩展文件**不包含** `You are a context summarization assistant`，
  也不包含自拼 `systemPrompt:` 字面量 —— 这正是「复制了一份」的检测手段。

---

## 5. 明确不做（写下来，避免二次讨论）

1. **不做服务端 parked-prompt 队列**（P1 已说明理由：为几十秒的窗口建队列，代价是 admission 围栏的复杂度）。
2. **不做按模型覆盖的阈值策略表**（dsh 的 `modelPolicies`）。annovibe 的等价物是会话预算，它**只有一档、按会话设、只缩不扩**；
   引入按模型的 `thresholdRatio` 会让「圆环读数 = 真正触发点」这条不变量失效。
3. **不做 surface/seq 级别的压缩事务**（dsh 的 bracket）。单进程 + `isCompacting` 门控在本产品形态下够用；
   抄它需要重写会话存储层，收益是「崩溃可检出」，而这个进程崩了会话文件本来也由 SDK 自己保证可读。
4. **不做 `headroomTokens` 这类绝对预留旋钮**。annovibe 已经从活体踩出 `MIN_CONTEXT_BUDGET = 32768` 这一条下限，
   再开一个旋钮就是给用户一个「设成 4096 然后回复被截成一个 token」的机会。
5. **不把纯请求侧裁剪当成裁剪**（见 P3）：能省账单，不能省摘要调用，而后者才是这项能力的目标。

---

## 6. 与既有文档/不变量的关系

| 本文件的项 | 相关既有约束 |
|---|---|
| P1 | `AGENTS.md`「Prompt admission and queue visibility」的围栏**保持不变**；新增的只是客户端持有 |
| P1（rev2） | hold/拒绝只限「独立手动压缩」（`busyOperations.has("compact") && activePromptRunId === null`）；**run 内自动压缩的 steer 不受影响** |
| P1（rev2） | flush 挂在 compact POST 落定 / reconcile `running=false`，**不**挂 SSE `compaction_end`（后者早于 `trackBusy` finally） |
| P1 文案 | `AGENTS.md`「API error responses」：`SessionBusyError` 的 `code` 是 HTTP 契约的一部分，只加 `reason`，不改 `code` |
| P2a | `AGENTS.md`「The context ring is the one pressure surface」：重试信息进面板，不回 `/` 触发钮 |
| P2a | `lib/provider-error.ts` 的既有分类：禁止透传 provider 原文 |
| P2b | `AGENTS.md` 的 `:extra:` / `realEntryId()` 映射规则；`session-tail.ts` 的投影对齐 |
| P2b | 「a status word pretending to be a fact」—— 少算也是失真，标题要写明含什么 |
| P2c（rev2） | 同上：默认路径「不收缩」只报告不拒绝（`appendCompaction` 先落盘）；拒绝门只在 P4 |
| P3 | **每一条都依赖 `docs/tech-debt.md` §38** 的落地与「省略 / 替换」区分 |
| P3 | `lib/subagent-ceiling-model.ts` 的 off / dry-run / enforce 形状（含「闭集状态 + 只报计数」的 wire 投影） |
| P4 | `AGENTS.md`「System prompt composition」：`selectedTools` 必须从 `getActiveToolNames()` 对齐 |

---

## 附录 A：可直接粘贴进 `docs/tech-debt.md` 的条目

> 当前最后一条是 §60，因此下面从 **§61** 起编；每条按现有的 现状 / 触发条件 / 验收 / 出处 四段。

### §61. 手动压缩期间的发送有两种互不一致的错误行为

**现状**：`/compact` 执行中「发送一条消息」有**两种互不一致**的行为，取决于期间有没有一次 `reconcileAgentState` 落地
（**稳态是②**：`trackBusy("compact")` 立即 `notifyRunningChange()` ⇒ running-feed 推送 ⇒ reconcile ⇒ `agentRunning=true`；
①只是初始竞态窗口）：
① `agentRunning` 尚为 false：发送走普通 `type:"prompt"` ⇒ 服务端 `isBusy()`（含 `isCompacting`）抛
`SessionBusyError` ⇒ 409 ⇒ 客户端一律解释成**另一个 tab 抢了 run**，弹「This session is already running in another tab」
并把自己切进 running 态（`hooks/useAgentSession.ts:1541-1552`）—— 用户在同一 tab 里既没开第二个 tab、也没在跑任何东西；
② reconcile 落地后 `agentRunning=true`，`ChatWindow` 接上 `onSteer`，发送改走 `steer`，
而 SDK 的 `steer()` **没有压缩门**（`agent-session.js:1875-1890`）⇒ 静默排进 steering 队列，
等用户**下一次**发 prompt 起的 run 才作为「第一轮之后的注入」投递。
另：`set_auto_compaction` 已实现（`lib/rpc-manager.ts:1299`）但**零调用者**，自动压缩无法从 UI 关闭。

**触发条件**：独立手动压缩期间发一条消息（两条路径任一），或有人去找「关掉自动压缩」的入口。

**验收**：**独立手动压缩**（`busyOperations.has("compact") && activePromptRunId === null`）期间的提交被客户端持有，
并在 **compact POST 落定 / reconcile `running=false`** 后经**正常** `handleSend` 投递（零 `type:"prompt"` / `type:"steer"` POST
直到压缩落定；`agentRunning` 两种取值下都成立；**不得**挂在 SSE `compaction_end` 上 —— 它早于 `trackBusy` finally，会撞 409）；
**run 内自动压缩的 steer 不被误伤**（仍 200 正常排队）；`SessionBusyError` 带 `reason: "compacting" | "running"`，
只有 `running` 走「另一个 tab」分支，且独立手动压缩中的 `steer` / `follow_up` 也回 409 `compacting`；
「关掉自动压缩」这件事要么有 UI，要么在本文件写成产品决定。方案见
`docs/reviews/2026-12-05-compaction-comparison.md` §4 P1（rev2）。

**出处**：2026-12-05 三方压缩对比。

### §62. 压缩的可观测性缺三块：重试、成本、不收缩

**现状**：① SDK 1.8 会发 `summarization_retry_scheduled` / `_attempt_start` / `_finished`
（`dist/core/agent-session.d.ts:93-106`），annovibe **一个都不处理**（`grep summarization_retry` 为空），
退避期间只显示「压缩中」；② `hooks/useAgentSession.ts:574` 的 `sessionStats` 只累加 assistant 消息的 usage，
`CompactionEntry.usage`（SDK 有，`session-manager.d.ts:53`）在本仓 `lib/types.ts:173-180` 里连字段都没有
⇒ 面板「会话消耗」**系统性少算每一次摘要调用**；更糟的是它按**投影后的** `messages` 累加，
于是一次压缩之后被摘要的历史移出投影 ⇒ **计数回落**，用户看到「用了一上午的计数被清零」
（pi-web 的 `lib/session-stats.ts:116-138` 注释记着同一条教训）；③ 摘要比原文更大时没有任何检查（SDK 也不查）。

**触发条件**：压缩遇到 provider 退避；有人用「会话消耗」算成本；一次摘要没有真正缩小上下文。

**验收**：三条事件进 `lib/agent-event-model.ts` 的 reducer（wire 已透传，无需改服务端），并在 `compaction_end` 一并清空；
重试信息显示在 `ContextBreakdown` 面板内；`sessionStats` 的统计基准改为**全量 entry**（含 compaction / branch_summary / usage），
且压缩前后总数**单调不减**、不随分页窗口变化（用例断言）；「不收缩」在默认路径**只报告不拒绝**
（`appendCompaction` 先于结果返回落盘，事后 throw 是谎报失败；且 before/after 计量单位不一致），
真正的 pre-append 收缩门只在 P4 扩展路径实现。
方案见 `docs/reviews/2026-12-05-compaction-comparison.md` §4 P2（rev2）。

**出处**：2026-12-05 三方压缩对比。

### §63. 没有「不花模型调用」的先行裁剪

**现状**：工具结果文本只能靠摘要消化。annovibe 唯一的预算是 SSE 帧上的内联图像上限（`MAX_INLINE_IMAGE_CHARS` 256 KiB），
那是**传输**预算，不影响 `shouldCompact`。dsh 有一层确定性裁剪（`compaction-tool-result-pruner`）：
先裁，若因此降到阈值以下就**完全跳过摘要**。
本项的**前置依赖是 §38**：写 `context_edit` 是 SDK 认可的降压力手段
（`compaction.js:154` 对它失效 usage 缓存），而显示路径目前不应用 `context_edit`；
§38 若照原验收落地，会连带把被裁剪内容的原文从 UI 里藏掉。因此 §38 落地时必须区分
`replacement: null`（省略，跟随投影）与 `replacement: {content}`（替换，仍显示原文 + 徽章）。

**触发条件**：长会话里工具结果占 context 的比例被测量出来 ≥ 25%（先测，见对比文件 §4 P3 的「不做条件」）。

**验收**：`planToolResultPrune()` 纯模块 + `ANNOVIBE_TOOL_RESULT_PRUNER`（`off` / `dry-run` 默认 / `enforce`）；
首批只覆盖纯读工具（`read` / `grep` / `find` / `ls`）；dry-run 不写 entry；
`enforce` 下 `get_state.contextUsage.tokens` 相比 `off` 同场景下降，且显示仍是原文 + 「已裁剪」徽章。

**出处**：2026-12-05 三方压缩对比。

---

## 附录 B：对照用的代码位置速查

| 事实 | 位置 |
|---|---|
| 阈值公式与默认值 | `pi-coding-agent/dist/core/compaction/compaction.js:53-56, :173-176` |
| 两条触发路径 | `dist/core/agent-session.js:489-503, :552-555, :1571, :1645` |
| 切点 | `compaction.js:337`（`findCutPoint`）、`:558`（`findProjectedCutPoint`） |
| 摘要请求构造（无 warm prefix） | `compaction.js:509-533` |
| `_reserveTokens` 已弃用 | `compaction.js:497-499` |
| `context_edit` 失效 usage 缓存 | `compaction.js:154` |
| `session_before_compact` 接管摘要 | `dist/core/agent-session.js:2387-2419`；`extensions/types.d.ts:627-636` |
| `ContextEditEntryDraft` / boundary draft | `extensions/types.d.ts:793-806` |
| `appendContextEdit`（非 Readonly） | `core/session-manager.d.ts:304`、`.js:1020-1045` |
| annovibe 空摘要预检 | `lib/rpc-manager.ts:1265-1283` |
| annovibe 失败分类 | `lib/compaction-error.ts` |
| annovibe admission 围栏 | `lib/rpc-manager.ts:915-1000`、`lib/prompt-admission.ts` |
| annovibe 预算 | `lib/context-budget.ts`、tech-debt §52 |
| annovibe 圆环阈值 | `lib/context-ring.ts`（70 / 90） |
| annovibe 五段拆分 | `lib/prompt-sections.ts`、`lib/context-breakdown.ts` |
| pi-web parked prompts | `pi-web/lib/rpc-manager.ts:922-990`、`pi-web/docs/agents/sessions.md` §「Prompts parked while compaction runs」 |
| pi-web `/auto-compact` | `pi-web/hooks/useAgentSession.ts:2997` |
| pi-web 成本计入 | `pi-web/lib/session-stats.ts`、`docs/agents/sessions.md` §「usage entries」 |
| dsh 阈值/保留/重试配置 | `deepseek-harness/packages/compaction/compaction-basic/src/config.ts`、`README.md` |
| dsh 事务与事件 | `deepseek-harness/docs/subsystems/compaction.md` |
| dsh 裁剪 | `packages/compaction/compaction-tool-result-pruner/` |
| dsh 图片卸载 | `packages/compaction/compaction-image-offload/` |
