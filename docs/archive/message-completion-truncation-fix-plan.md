# 消息完成时「闪半截 / 回复不全」修复方案

> 关联文档:`session-architecture-upgrade-plan.md`(总览)。本文是其 §2.2「吐一半回复」在
> **结束时刻**这一具体表现的精化设计 —— 与 P0-1(流中途停滞)、P0-2(结束落盘竞态)同根,
> 但根因定位更细:问题不在「丢流尾」,而在「文件兜底刷新把完整内存消息覆盖成半截」。
>
> 对比对象:`/Volumes/process/tmp/agents/deepseek-harness`(dsh)。

---

## 0. 一句话结论

AI 回复完成后,`agent_end` 触发的文件兜底刷新(`loadSession` 直读 `.jsonl`)可能在 pi
尚未把最后一条 assistant 消息完整落盘时就读到了半截内容,随后 `reuseMatchingMessages`
判定「文件版 ≠ 内存版」,用半截文件版覆盖掉 SSE `message_end` 已交付的完整内存消息。
现有防御只保护「文件里**没有**这个 entry」,没保护「文件里**有**这个 entry 但内容是半截」,
而且该保护还依赖 `__entryId`,而 `__entryId` 恰恰在文件半截时查不到 —— 双重失效。

修复原则对齐 dsh 的 whole-value 语义:**SSE 已交付的完整消息在一个宽限窗口内是权威的,
文件兜底刷新不得用「更短/更不完整」的版本覆盖它**。改动收敛在
`lib/rpc-manager.ts` + `hooks/useAgentSession.ts`,不触碰 pi、不动存储格式。

---

## 1. 现象与触发条件

- **现象 A(闪半截)**:回复结束后,界面先闪一下只显示一半,几百毫秒内又恢复(或恢复不彻底)。
- **现象 B(半截残留)**:回复结束后一直停在半截,直到点击侧栏 session(触发一次全新
  `loadSession`)才刷出完整内容。

**触发条件**:上下文较大、磁盘落盘慢、或结束时刻与文件读取撞在同一事件循环 tick。

---

## 2. 根因诊断

### 2.1 双源真值:SSE 流 vs `.jsonl` 文件

annovibe 的消息有两个来源:

| 源 | 写入方 | 读取方 | 权威性 |
|---|---|---|---|
| SSE 流(`streamingMessage` + `message_end` append) | `AgentSession.subscribe` | `handleAgentEvent` | 内存「活」源 |
| `.jsonl` 文件 | pi 异步落盘 | `loadSession` → `/api/sessions/[id]`(session-reader 直读) | 持久「兜底」源 |

结束时刻的时序(`lib/rpc-manager.ts` `start()` 202-214 行):

```
pi notify(message_end, 内容完整)
  → queueMicrotask → withLatestEntryId(event)   // 用文件反查 entryId
pi notify(agent_end)
  → queueMicrotask → forwardEvent(event)        // 保证 message_end 先于 agent_end
客户端 agent_end 处理器:
  dispatch({type:"end"})                        // 清空 streamingMessage 气泡
  loadSession(sid, false, false, true)          // 直读文件,bypassCache
  + 500ms completionSyncTimer 二次同步
```

### 2.2 竞态本体:半截文件版覆盖完整内存版

`hooks/useAgentSession.ts` `loadSession` 合并处(约 543-620 行):

```ts
const finalMessages = ...fileMessages...;
// 只有「文件里缺这个 entry」才会保留内存版(missingLiveEntry)
setMessages((current) => reuseMatchingMessages(current, finalMessages));
```

`reuseMatchingMessages`(193-208 行)对逐条 `messagesMatch`(比较完整 JSON);
不相等就取**文件版**。当文件里最后一条 assistant 消息**已写入但内容是半截**(pi 的落盘是
异步的,或消息按块增量写)时:

1. `fileEntryIds` 包含该 entry → `missingLiveEntry === false` → 现有防御不触发;
2. `messagesMatch(完整内存, 半截文件)` === false → 取半截文件版;
3. `setMessages` 用半截版覆盖完整版 → **闪半截**。

500ms 二次同步本应修复,但可能:①落盘慢于 500ms;②`sessionLoadRef` 被后续请求 abort;
③`sessionIdRef.current !== sid` 提前 return。于是出现「半截残留直到手点 session」。

### 2.3 防御为何双重失效:依赖了 `__entryId`

现有 `liveCompletedEntryIdsRef`(300 行,`sessionId → Map<entryId, observedAt>`)在
`message_end` 里用 `event.__entryId` 记录刚完成的 entry。但 `__entryId` 由
`withLatestEntryId`(rpc-manager 235-252 行)通过 **`JSON.stringify(entry.message) ===
JSON.stringify(message)`** 从文件反查得到。

- 单次 `queueMicrotask` 未必等得到 pi 的异步落盘(await fs.write 在宏任务恢复);
- 更致命的是:**当文件里是半截消息时,`JSON.stringify` 永远匹配不上**,`__entryId`
  必然为空 —— 恰好在最需要保护的时刻,保护开关是关闭的。

即:保护键(`__entryId`)与失败条件(文件半截)互斥。

---

## 3. 修复方案

### 设计原则

1. **SSE 交付即权威**:`message_end` 的消息是完整态,文件只是兜底。
2. **不依赖 `__entryId` 与落盘时机**:用 `role + message.timestamp` 作为稳定关联键
   (半截文件版与完整内存版同属一条消息,时间戳相同)。
3. **宽限窗口 + 自清除**:完成后的短窗口内,文件版不得用「更不完整」版本覆盖内存版;
   一旦文件追平(与内存版一致)即清除,窗口过期也清除 —— 对齐 dsh 的 whole-value
   「last-wins」语义。

### 3.1 P0-1:完成消息覆盖层(核心修复)

**位置**:`hooks/useAgentSession.ts`

**新增 ref**:`recentCompletedRef`,存 `Map<string, { observedAt: number; message: AgentMessage }>`,
键为 `assistantCompletionKey(msg) = `${msg.role}:${(msg as any).timestamp}``。

**`message_end` 处理器**(约 918-950 行):append 后,无论 `__entryId` 是否命中,都写入覆盖层:

```ts
const key = assistantCompletionKey(normalized);
recentCompletedRef.current.set(key, { observedAt: Date.now(), message: normalized });
```

**`loadSession` 合并处**:在 `setMessages((current) => ...)` 里,用覆盖层对合并结果做一次后处理:

```ts
setMessages((current) => applyCompletionOverlay(
  reuseMatchingMessages(current, finalMessages),
  finalMessages,
  finalEntryIds,
  recentCompletedRef.current,
  Date.now(),
));
```

`applyCompletionOverlay` 规则(纯函数,可单测):

- 对 `finalMessages` 逐条按 `role:timestamp` 查覆盖层;
- 命中且未过期(默认 **5s**,常量 `COMPLETION_OVERLAY_GRACE_MS`)时:
  - 若 `messagesMatch(overlay.message, fileMessage)` → 文件已追平,清除该覆盖层条目,用文件版;
  - 否则 → **用覆盖层完整版替换文件版**(半截不回退);
- 过期条目直接删除。

**入口同步**:`reconcileAgentState`、`completionSyncTimer`、手动刷新都走 `loadSession`,
覆盖层天然生效,无需额外改动。

### 3.2 P0-2:`__entryId` 反查兜底(次要加固)

**位置**:`lib/rpc-manager.ts`

保留 `queueMicrotask` 保证 `message_end → agent_end` 顺序不变,但把 `withLatestEntryId`
改成**内容指纹 + 时间戳兜底**:

- 文件反查命中 → 用真实 entryId(现状);
- 未命中 → 生成稳定合成 id `synth:<role>:<timestamp>:<hash(content)>`,仍写入
  `__entryId`。

目的:即使 pi 落盘慢于 microtask,`message_end` 仍有稳定 id 可做幂等去重与
`liveCompletedEntryIds` 记账,不把防护全押在文件反查上。合成 id 与文件真实 id 不一致
无妨 —— P0-1 的覆盖层已不依赖 id 匹配,此 id 只用于「同一次交付内部去重」。

### 3.3 P1:对齐 dsh 的方向(不做本轮,仅记录)

dsh(`packages/session/session-projection`)的根治方式:

1. **唯一源 = 已提交事件日志**,事件带单调 `seq`;
2. **whole-value 事件规则**:状态类事件携带完整后态,禁止 bare delta → 消费者 last-wins,
   不存在「半截重建」;
3. **投影快照**:`apply/init/view` 纯函数折叠日志,消费者只读 `snapshot()`(带 `asOfSeq`
   一致切面);React 层用 `HostObservable { getSnapshot, subscribe }`(`useSyncExternalStore`)
   订阅,渲染永远从一个稳定快照派生。

annovibe 现状的 `reuseMatchingMessages` / `missingLiveEntry` / `liveCompletedEntryIds` /
`completionSyncTimer` 本质上是在给「双源 + 覆盖式 setState」打补丁。P0-1 覆盖层是补丁里
最贴近「whole-value」的一块(完成消息作为 whole-value 记账、宽限期内 last-wins)。
中期若要把消息列表收敛为「事件日志 + 投影」单源,SSE 只负责投递事件,UI 只读快照,
则本类竞态与 `session-architecture-upgrade-plan.md` §1.2 的「日志补漏」可一并消除。

---

## 4. 文件级改动清单

| 文件 | 改动 | 优先级 |
|---|---|---|
| `hooks/useAgentSession.ts` | 新增 `recentCompletedRef` + `assistantCompletionKey` + `applyCompletionOverlay` 纯函数 + `COMPLETION_OVERLAY_GRACE_MS` 常量;`message_end` 写覆盖层;`loadSession` 合并后处理 | P0-1 |
| `lib/rpc-manager.ts` | `withLatestEntryId` 加合成 id 兜底(`synth:...`) | P0-2 |
| `lib/*.test.mjs`(新增/扩展) | `applyCompletionOverlay` 单测:追平清除、半截不回退、过期删除、非 assistant 不影响 | 测试 |
| `docs/session-architecture-upgrade-plan.md` | 在 §2.2 / 实施状态表登记 P0-1/P0-2 落地结果 | 记录 |

不触碰:`lib/session-reader.ts`、`app/api/sessions/[id]`、pi 源码、存储格式。

---

## 5. 验证方案

### 5.1 单元测试

`applyCompletionOverlay(current, fileMessages, fileEntryIds, overlay, now)`:

1. 覆盖层命中且 `messagesMatch` → 返回文件版,且 overlay 条目被清除;
2. 覆盖层命中且文件版是半截(更短文本)→ 返回覆盖层完整版;
3. 覆盖层过期(`now - observedAt > GRACE_MS`)→ 返回文件版,条目删除;
4. 覆盖层命中的是非 assistant / 非末条 → 不影响其他消息;
5. 覆盖层为空 → 结果与 `reuseMatchingMessages` 一致(向后兼容)。

### 5.2 手动验证

- 大上下文会话(>180k tokens)连续提问,观察回复结束瞬间是否仍闪半截;
- 用慢盘 / 高负载场景(并发 session + 大文件工具)复现原竞态,确认覆盖层兜住;
- 结束后 5s 内切走再切回 session,确认不出现半截残留;
- 回归:`fork`、`navigate_tree`、`compact`、多 tab 并行、SSE 断线重连均正常(覆盖层不干扰
  entryIds / fork 语义)。

### 5.3 门禁

- `node_modules/.bin/tsc --noEmit` 0 错误;
- `npm run lint` 通过;
- `node --test lib/*.test.mjs` 全绿(含新增用例)。

---

## 6. 权衡与未覆盖项

- **5s 宽限窗口内,若 pi 在 `message_end` 后 5s 内又合法改写了同一条消息(罕见,如即时
  compaction)**,覆盖层会短暂压住改写,过期后文件版恢复。可接受;若担心,可在 compaction
  完成回调里主动清除对应 key。
- **合成 `__entryId`** 只用于单次交付内部去重,不参与 `fork`/`navigate`(那两个走文件
  `entryIds` 兜底,`loadSession` 会校正),不引入跨源 id 污染。
- **tool 块半截**(非纯文本)未做逐块前缀比对,靠「同 key 即用完整版」整体替换覆盖 ——
  覆盖层消息是完整态,整体替换已满足「不回退到半截」目标。
- 根治(单源事件日志 + 投影)依赖 pi 存储/事件语义,超出本轮范围,见 §3.3 与
  `session-architecture-upgrade-plan.md` §P1-2/P2-2。
