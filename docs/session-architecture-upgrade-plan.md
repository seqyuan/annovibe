# 会话架构升级方案

> 对比对象:`/Volumes/process/tmp/agents/deepseek-harness`(DeepSeek Harness,基于 Cordis 的插件化 agent harness)
> 目标:旧 session 加载、消息推送、多 session 并行、上下文压缩 四个方面,外加三个现网问题的诊断与修复方案。

---

## 0. 一句话结论

AnnoVibe 是 pi(`@earendil-works/pi-coding-agent`)的「控制面板」,会话语义几乎全部委托给 pi;deepseek-harness 从零拥有完整的「事件日志 + surface 投影 + 持久化缓存」语义。差距集中在三点:

1. **冷加载只能全量 parse**(缺 seq 后缀读 + 持久化投影缓存);
2. **消息推送双通道、replay 依赖进程内内存**(进程重启/空闲销毁后无法从日志补漏);
3. **压缩缺事务式语义**(工具配对边界、无损剪枝、摘要变小校验、durable 锁)。

三个现网问题的根因分别见 §3。

---

## 实施状态(2026-08-17)

已落地 P0-1 / P0-2 / P0-3 / P1-1 / P1-3(部分);P1-2 / P2 未做。详见下表,实际实现与下文方案略有出入处已在表中注明。

| 项 | 状态 | 实际实现 |
|---|---|---|
| P0-1 流停滞自愈 | ✅ 已落地 | `hooks/useAgentSession.ts`:25s 停滞阈值 + `lastStreamActivityAtRef`/`streamIsStreamingRef`;放宽 `message_update`(活事件权威)与 `message_end`(幂等 append,不再按 running 守卫丢弃) |
| P0-2 结束顺序修复 | ✅ 已落地 | `lib/rpc-manager.ts`:`agent_end` 同样 `queueMicrotask` 延后,保证 `message_end → agent_end` 顺序(而非原方案的 flush,pi 无 flush 接口) |
| P0-3 折叠消息展开 | ✅ 已落地 | `buildSessionContext` 返回 `compactions`(entryId+shadowedCount);新增 `lib/session-shadowed.ts` 的 `buildShadowedGroups`;新端点 `/api/sessions/[id]/shadowed`;`MessageView` 展开块 |
| P1-1 持久化投影缓存 | 🟡 部分(仅 listing) | 新增 `lib/session-projection-cache.ts`,`listSessionsFast` 命中则跳过 5KB 头读。「打开会话尾部读」未做 —— pi 未暴露从第 N 个 entry 起读 |
| P1-2 日志补漏 | 🟡 部分(缓解已落地) | 事件重建未做 —— 现有 `replay_gap → agent_end → loadSession` 已能恢复。另落地两处冷启动/事件循环缓解:`loadAllSessionMeta` 内存缓存(`session-meta-store.ts`)、`resolveSessionPath` 从投影索引反查 id→path 免全扫(`session-projection-cache.ts` 的 `findProjectionPathById`) |
| P1-3 压缩事务化 | 🟡 部分 | 失败分类 `CompactionError` + token 反馈 `{tokensBefore,tokensAfter,reducedBy}` 已落地。工具配对边界 pi 已做(`findValidCutPoints` 排除 toolResult);无损剪枝不可行(pi 无 surface 概念);durable 锁对 pi 无意义(compact 原子写);溢出重试上限不适用 |
| P2-1 执行隔离 | ❌ 未做 | 需 pi 侧工具下沉 worker/子进程 |
| P2-2 SQLite + seq 寻址 | ❌ 未做 | 受 pi 存储格式约束 |

验证:`tsc --noEmit` 0 错误;`node --test lib/*.test.mjs` 15/15 通过(含新增 `session-shadowed.test.mjs` 3 条)。

---

## 1. 四维度对比

### 1.1 旧 session 加载

| 能力 | AnnoVibe | DeepSeek Harness |
|---|---|---|
| 列表 | `listSessionsFast()` 只读每文件头 5KB | `PersistenceBackend.list()` + 投影缓存零 I/O |
| 打开会话 | `SessionManager.open()` **全量 parse** + `createAgentSessionFromServices` | `readFrom(id, fromSeq)` **按 seq 只读后缀**;SQLite 按 seq 寻址 |
| 缓存 | 内存 LRU(path/context 各 16 条)、10s 列表 TTL | **持久化投影缓存**(`SessionProjectionCache`)写后写,冷读零全量日志 |
| 崩溃恢复 | 无(依赖 pi) | 尾部撕裂截断 + 合成 `turn/end` 关闭器 |
| 格式演进 | 无版本号(依赖 pi) | `SESSION_FORMAT_VERSION` + 遗留事件升迁 + 未知事件拒绝 |

**差距**:annovibe 每次 cache miss 都读每个文件头;打开会话必全量 parse。deepseek 的冷读是 O(尾部长度)。

### 1.2 消息推送

| 能力 | AnnoVibe | DeepSeek Harness |
|---|---|---|
| 通道 | `POST /api/agent/[id]`(命令)+ `GET .../events`(SSE)双通道 | 单一 JSON-RPC 2.0 双向传输 |
| 事件序 | `__eventId`(epoch:seq)+ 内存 replay buffer(200 条) | 事件全部先落盘(seq),通知是落盘事件的 fan-out |
| 断线补漏 | `Last-Event-ID` + replay;`replay_gap` 兜底 | 从日志 `readFrom` 后缀重建,天然支持冷启动 |
| 客户端 | `sse-reader.ts` 手动 SSE + 退避重连;`stream-session-manager.ts` 聚合 | `subscribe(filter)` 队列 + async iterator |

**差距**:annovibe 的 replay 依赖进程内 wrapper 存活;进程重启/空闲销毁后只能靠 `replay_gap → loadSession` 兜底,且命令与事件两条通道分离。

### 1.3 多 session 并行(输出不中断)—— 本次补充

**AnnoVibe 现状**:
- 每 session 独立 `AgentSessionWrapper` + 独立 SSE `ReadableStream` + 独立客户端 hook,事件隔离(每个 wrapper 有自己的 listener 数组)。
- 但**所有 session 跑在同一个 Next.js Node 进程、同一个事件循环**里。工具执行是进程内的(pi 的 `AgentSession` 直接跑 bash/读文件),一个重型工具(大文件读取、`listAllSessions` 扫描成千上万个文件、CPU 密集的同步命令)**会阻塞事件循环**,导致**其它 session 的 SSE 心跳/消息全部停顿**——这就是「多 session 并行输出会断」的根因。
- 额外的跨 session 耦合:进程级运行状态广播(`notifyRunningChange` + SharedWorker/5s 轮询)、每 tab 15s reconcile + 30s 空闲同步,tab 多时请求成倍放大。

**DeepSeek Harness 现状**:
- 每个 agent 独立 phase 状态机 + inbox + turn/step 循环,状态零共享。
- **重型工作全部下沉**:`workflow` 包有 **worker-thread provider**,shell/subprocess 在子进程跑,`native/landlock-run` 沙箱 —— 长任务不阻塞事件循环,其它 agent 照常流式输出。
- 事件总线 `ctx.on('session/event')` 无跨 session 阻塞。

**差距**:annovibe 的并行隔离做到了「状态隔离」,但做不到「执行隔离」—— 事件循环是共享瓶颈。

### 1.4 上下文压缩

| 能力 | AnnoVibe | DeepSeek Harness |
|---|---|---|
| 触发 | pi 自动压缩 + 手动 `inner.compact()` | `pressure`(token 计超阈值)+ `context-overflow`(模型报溢出码),有 `maxOverflowRetries` |
| 边界 | `findCutPoint`(pi) | `toolPairingBalancedBefore/After` 保证不拆 tool-call/result 对 |
| 剪枝 | 无 | **先无损剪枝**(裁超大 tool result)再摘要 |
| 锁 | `SessionBusyError` + `isBusy`(进程内) | **durable 锁**:`compaction/start` 落盘,防并发/重启后残留 |
| 校验 | 无 | **摘要必须变小**(`framedSummaryTokenCount < shadowedTokenCount`) |
| 事务 | 无 | `compaction/start → summary → user/message(replace) → end` 全落盘,失败分类(busy/cancelled/changed/summary/commit/persistence) |
| 替换 | pi 内部 | `surfaceOp:'replace'` + `replaceGeneration` 增量重算 |

**差距**:annovibe 缺工具配对边界、无损剪枝、摘要变小校验、durable 锁、溢出重试上限。

---

## 2. 三个现网问题的诊断

### 2.1 大 session 懒加载下「折叠的消息打不开」

**现象**:压缩后的历史消息只剩一条摘要,想展开看原文看不了。

**根因**(已核实 pi 源码 `dist/core/session-manager.js` 的 `buildSessionContext` 与 `appendCompaction`):
- pi 压缩时**不删除**旧 entry —— `appendCompaction()` 只是追加一条 `{type:"compaction", firstKeptEntryId, summary, ...}`,旧 entry 仍在 `.jsonl` 里。
- 但 `buildSessionContext` 只输出三段:①摘要、②`firstKeptEntryId` 到 compaction 之间保留的消息、③compaction 之后的消息。**`firstKeptEntryId` 之前被摘要覆盖的原文消息被永久跳过**。
- annovibe 的懒加载分页(`/api/sessions/[id]` 的 `limit/offset`)只是对**已经折叠好的 `context.messages` 切片**,所以「Load earlier messages」永远也翻不出被折叠的原文。

**结论**:需要改,但数据都在(旧 entry 仍保留在文件里),属于「有数据没入口」,不是「数据丢了」。

### 2.2 吐一半回复,要刷新才能看到后续

**现象**:assistant 回复流到一半停住,刷新后才显示完整内容。

**根因**(三条,按可能性排序):

1. **流式渲染依赖进程内 SSE 内存流,无「流停滞」自愈**。
   `useAgentSession.handleAgentEvent` 里 `message_update`/`message_end` 有守卫:
   ```ts
   case "message_start": case "message_update": {
     if (!agentRunningRef.current) break;   // agentRunning 一旦为 false,后续 delta 全被丢弃
     ...
   }
   case "message_end": {
     if (!agentRunningRef.current) break;   // 完整消息被丢弃
     ...
   }
   ```
   只要 `agentRunningRef` 中途短暂变 false(过期的 reconcile 响应、`prompt_done→reconcile` 竞态、另一个 session 的工具阻塞事件循环导致的迟滞),**流尾就被静默丢弃**,`streamState.streamingMessage` 停在半截。唯一的恢复路径是 `agent_end`(也会触发 `loadSession`)或手动刷新。

2. **`agent_end → loadSession` 与文件落盘的竞态**。
   `rpc-manager.ts` 已经把 `message_end` 延迟一个 microtask 转发(保证 entry id 存在),但 `agent_end` 处理器里 `loadSession(sid, false, false, true)`(bypassCache)仍可能读到**尚未 flush 到盘的最后一条消息**,显示截断内容。现有 500ms `completionSyncTimer` 只覆盖部分路径。

3. **SSE 重连的 replay 窗口只有 200 条**。长工具产出超过 200 个事件后,replay buffer 环绕,若 `replay_gap` 分支未命中(连接没断、只是事件被阻塞),中间的消息就靠 reconcile 兜底,而 reconcile 只在 `running` 翻转时刷新消息。

### 2.3 多 session 并行输出中断风险

见 §1.3 —— 状态隔离已做到,执行隔离没做到。一个 session 的重型工具会阻塞事件循环,连带拖慢其它 session 的 SSE。

---

## 3. 升级方案(按优先级)

### P0 —— 修现网 bug,改动小收益大

**P0-1 流停滞自愈(修复「吐一半」)**
- 位置:`hooks/useAgentSession.ts`
- 方案:在既有的 15s `reconcileAgentState` 定时器里,加一条「流停滞」检测 —— 若 `agentRunningRef.current && streamState.isStreaming` 且距最后一次 `message_update`/`message_end`/`tool_*` 事件超过一个阈值(如 15~20s),直接 `loadSession(sid, false, false, true)` 从文件追平,而不是只 `reconcileAgentState`。
- 辅助:放宽 `message_end` 的 `agentRunningRef` 守卫 —— 收到 `message_end` 即使 `agentRunningRef` 为 false 也要按 `__entryId` 幂等 append(现有 `alreadyPresent` 判断已能去重),避免丢尾部。

**P0-2 结束落盘先行(修复 `agent_end` 竞态)**
- 位置:`lib/rpc-manager.ts` + `hooks/useAgentSession.ts`
- 方案:在 `agent_end` 转发前,由 wrapper 显式 `flush` 会话持久化(若 pi 暴露 flush 接口),或在客户端 `agent_end` 的 `loadSession` 后保留现有的 500ms 二次同步并补一次「消息数不变才算稳」的确认。目标:结束刷新读到的必然是完整消息。

**P0-3 折叠消息可展开(修复「打不开」)**
- 位置:`lib/session-reader.ts` + `app/api/sessions/[id]/route.ts` + `components/MessageView.tsx` + `hooks/useAgentSession.ts`
- 方案:pi 的旧 entry 还在文件里,只需补「入口」:
  1. `buildSessionContext` 额外返回 `shadowedByCompaction: Array<{compactionEntryId, messages, entryIds}>`(即当前被跳过、`firstKeptEntryId` 之前的那段),或在压缩摘要消息上携带 `compactionEntryId`。
  2. 新增轻量接口 `GET /api/sessions/[id]/shadowed?before=<entryId>` 按需读被折叠段(走 `SessionManager.open` 的 entries,不重复全量)。
  3. `MessageView` 的压缩摘要上渲染「展开被折叠的 N 条消息」折叠块(details/summary),点击才拉取,保持大 session 首屏不炸。

### P1 —— 缩小与 deepseek 的架构差距

**P1-1 持久化投影缓存(冷加载零 I/O)**
- 目标:列表与打开会话不再全量 parse。
- 方案:仿 `SessionProjectionCache`,在 `~/.pi/agent/sessions/` 旁建一个 `projections.json`(或每 session 一个 sidecar),存 `{title, firstMessage, messageCount, mtime, seq}`;listing 直接读它,仅 mtime/seq 变化时用尾部重放(`readFrom` 语义)增量更新。打开会话时,先用缓存的 `messages + entryIds` 立即渲染,再后台增量 parse 尾部。
- 依赖:需确认 pi 是否暴露「从第 N 个 entry 起读」;若没有,先落地「内存缓存 + 后台预热」,把 parse 挪出首屏关键路径。

**P1-2 消息推送单通道化 + 日志补漏**
- 目标:进程重启/空闲销毁后,断线重连能从日志补漏,而不是只靠 `replay_gap`。
- 方案:SSE 重连携带 `Last-Event-ID`(已支持)时,若 wrapper 已销毁,`events` 路由在 `startRpcSession` 后不是发 `replay_gap`,而是**从日志尾部按 `__entryId`/seq 重建遗漏事件**再继续流(复用现有 `sse-replay.ts`/`planEventReplay`)。长期把 `POST 命令 + SSE` 收敛为单条双向通道。

**P1-3 压缩事务化(工具配对边界 + 无损剪枝 + 变小校验 + durable 锁)**
- 位置:`lib/rpc-manager.ts` 的 `compact` 命令分支。
- 方案(在 pi 之上补语义):
  1. **工具配对边界**:压缩前自检 toolCall/toolResult 配对,切点不能拆对(pi `findCutPoint` 未必覆盖)。
  2. **无损剪枝先行**:先裁超大 tool result(纯本地、不调模型),再决定摘要范围。
  3. **摘要变小校验**:摘要 token 数 < 被裁内容 token 数,否则拒绝。
  4. **durable 锁**:用一条 `custom_entry` 落盘 `compaction:start`,替代仅靠进程内 `isBusy` 的守卫,防重启后残留。
  5. 失败分类返回(对齐 deepseek 的 busy/summary/commit)。

### P2 —— 长期方向(改动大)

**P2-1 执行隔离(多 session 并行不中断的根本解)**
- 把重型工具(bash、大文件读)下沉到 worker thread / 子进程,释放事件循环给其它 session 的 SSE。
- 受 pi 约束:需评估 pi 是否支持自定义 tool runner 或子进程执行;若不支持,短期用「SSE 心跳 + 客户端本地推进」缓解观感,长期推动 pi 侧能力。
- 辅助:`resolveSessionPath` cache-miss 的全量扫描加边界/限流,避免热路径阻塞。

**P2-2 会话存储后端抽象(SQLite + seq 寻址)**
- 若会话量继续增长,把「每文件全读」迁到「seq 寻址 SQLite + 投影缓存」,这是 deepseek 冷读 O(尾部) 的根本来源,但受 pi 存储格式约束,建议作为远期方向。

---

## 4. 文件级改动清单(摘要)

> ✅ = 已改动,❌ = 未改动(对应项未实施)

| 文件 | 改动 | 状态 |
|---|---|---|
| `hooks/useAgentSession.ts` | P0-1 流停滞自愈 + 守卫放宽;P0-3 `loadShadowedMessages`;P1-3 `compactInfo` | ✅ |
| `lib/rpc-manager.ts` | P0-2 `agent_end` 延后;P1-3 `CompactionError` + token 反馈 | ✅ |
| `lib/session-reader.ts` | P0-3 `compactions` 元数据;P1-1 投影缓存接入;re-export `buildShadowedGroups` | ✅ |
| `lib/session-shadowed.ts`(新增) | P0-3 `buildShadowedGroups` 纯函数(可单测) | ✅ |
| `lib/session-projection-cache.ts`(新增) | P1-1 持久化投影缓存;P1-2 `findProjectionPathById` 反查 | ✅ |
| `lib/session-meta-store.ts` | P1-2 `loadAllSessionMeta` 内存缓存(写/删时失效) | ✅ |
| `lib/types.ts` | P0-3 `CompactionShadowMeta`/`ShadowedMessageGroup` + `SessionContext.compactions` | ✅ |
| `app/api/sessions/[id]/shadowed/route.ts`(新增) | P0-3 被折叠历史接口 | ✅ |
| `app/api/sessions/[id]/route.ts` | P1-1 删除时 `invalidateProjection` | ✅ |
| `components/MessageView.tsx` | P0-3 压缩摘要「展开」折叠块 | ✅ |
| `components/ChatWindow.tsx` | P0-3 `compactionShadowCounts` 映射 + 传参 | ✅ |
| `components/ChatInput.tsx` | P1-3 `compactInfo` 展示 | ✅ |
| `app/api/agent/[id]/events/route.ts` | P1-2 销毁后日志补漏 | ❌(P1-2 未做) |
| `lib/stream-session-manager.ts` | P0-1 流停滞信号(可选) | ❌(改用 ref 方案,无需改动) |
