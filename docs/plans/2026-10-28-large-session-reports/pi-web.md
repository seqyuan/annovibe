## 目标仓库与版本

- 仓库：`/Volumes/process/tmp/agents/pi-web`，`@agegr/pi-web` v0.8.9（`package.json:3`），git HEAD `2a6e537`。
- 运行时依赖 `@earendil-works/pi-coding-agent@0.84.2`，Node ≥22.19，Next 16.3.1，React 19.2。
- 前端**没有**任何虚拟滚动库（`package.json` 依赖中无 react-window / virtua / tanstack-virtual）。

## 会话加载与传输

- **读盘是全量的**：`getSessionEntries()` 走 `SessionManager.open(filePath).getEntries()`，一次性把整个 jsonl 解析进内存数组；无流式、无 tail、无 mtime/size 缓存（`lib/session-reader.ts:224`）。之后 `buildSessionContext()` 再全量遍历建 `byId` 索引并调用 SDK 的 `buildContextEntries`（`lib/session-reader.ts:229`、`lib/session-reader.ts:240`）。
- **唯一的局部读**是 header：`readSessionHeader()` 用 `openSync`+`readSync` 分 4KB 块读首行，硬上限 64KB（`lib/session-reader.ts:191`、`:195`、`:199`）。用途仅限删除时读 `parentSession`（`app/api/sessions/[id]/route.ts:114`）。
- **API 无分页/limit/offset**：`GET /api/sessions/[id]` 一次返回 `info + leafId + tree + context(全量 messages+entryIds) + totalActiveMs`（`app/api/sessions/[id]/route.ts:32`、`:64`）。`GET /api/sessions/[id]/context` 同（`app/api/sessions/[id]/context/route.ts:25`）。会话列表 `/api/sessions` 也无分页（`app/api/sessions/route.ts:18`）。
- **payload 裁剪（这是 pi-web 对大 session 的主要手段）**：
  - `deferThinking`：历史 assistant 消息的 thinking 块正文被清空并打 `deferred: true`（`lib/session-reader.ts:334`、`:339`），前端首次加载固定带 `deferThinking=1&deferMedia=1`（`hooks/useAgentSession.ts:467`、`:528`）。
  - `deferMedia`：tool result 里的 base64 图片被剔除，替换成一句文字统计（`lib/session-reader.ts:294`、`:308`）。注意只剔除 base64，URL 图片保留（`lib/session-reader.test.mjs:246`）。
  - 展开单条 thinking 时按 entryId+blockIndex 单独请求；但该接口内部**又要全量解析整个 jsonl** 才能找到 entry（`app/api/sessions/[id]/entries/[entryId]/thinking/route.ts:24`、`:25`），大文件下展开 thinking 很贵。
- **树裁剪**：返回前用 `projectTreeForResponse` 把单链收缩，只保留 root/分叉/叶子，深度上限 200，分支预览截 40 字符（`lib/project-tree.ts:4`、`:76`、`:19`）。
- **流式事件是 delta-only**：`toClientAgentEvent` 把 `assistantMessageEvent.partial` 整个丢掉，只发 delta（`lib/agent-event-wire.ts:79`），并丢弃 `turn_start/turn_end`（`lib/agent-event-wire.ts:37`）。toolcall delta 只补 id/toolName 元数据（`lib/agent-event-wire.ts:48`）。
- **重放缓冲无上限但很短**：SSE 启动到首个 snapshot 之间的事件进 `bufferedEvents` 数组（`lib/agent-event-stream.ts:73`），之后靠 `isEventIncludedInSnapshot` 去掉与 snapshot 重复的（`lib/agent-event-stream.ts:59`、`lib/agent-event-wire.ts:102`）。**没有 Last-Event-ID / 事件重放缓冲**，断线重连只做重连+轮询对账（`lib/agent-event-connection.ts:170`、`hooks/useAgentSession.ts:1008`）。
- **每回合结束后整包重拉**：`agent_settled` / `prompt_done` 都调用完整 `loadSession(sid)`（`hooks/useAgentSession.ts:1074`、`:1092`），即整条 session context 再序列化一次（只是 thinking/图片仍是 deferred 的）。
- 工具输出内联上限 5MB，超限返回 413 并给下载链接，下载走流式 `createReadStream`（`lib/bash-output.ts:5`、`app/api/agent/[id]/bash-output/route.ts:46`、`:59`）。

## 前端渲染

- **不是虚拟滚动，是"尾部窗口 + 上翻分页"**：`VISIBLE_PAGE_SIZE = 50`（`lib/chat-lazy-load.ts:1`），`getVisibleRenderWindow` 只保留最后 N 个 render item（`lib/chat-lazy-load.ts:5`）；ChatWindow 顶部放 sentinel + `IntersectionObserver` 触发放大 `visibleCount`（`components/ChatWindow.tsx:315`、`:325`、`:330`），并用 scrollHeight 差值恢复视口（`lib/chat-lazy-load.ts:24`、`components/ChatWindow.tsx:343`）。渲染点 `rendered.slice(startIndex)`（`components/ChatWindow.tsx:886`）。**注意**：`messages` 状态数组本身从不裁剪，`loadEarlier` 之外的历史消息仍全部在内存里参与每轮 O(n) 映射。
- **每条消息自定义 memo 比较器**：`MessageView` 是 `memo`，比较器只对 toolResults 做按 toolCallId 的浅比较（`components/MessageView.tsx:249`、`:235`、`:273`）。
- **稳定引用防穿透**：`toolResultsMap` 用 `useMemo([messages])` 并注释说明"inline new Map 会击穿 memo"（`components/ChatWindow.tsx:395`、`:398`）。
- **超长消息降级**：`MAX_MARKDOWN_CHARS = 100_000`，超过则**完全不跑 markdown 管线**，渲染成一个"点击展开"的纯文本 `<pre>`（`components/MessageView.tsx:86`、`:98`、`:102`、`:112`）。注释明确写了 HAR/日志粘贴会冻住主线程（`components/MessageView.tsx:83`）。
- **工具结果默认不挂载**：`ToolCallBlock` 的 result 面板 gates 在 `expanded && result`（`components/MessageView.tsx:1029`），默认折叠，所以超长 tool output 不进 DOM。
- **中间过程分组折叠**：每个 user turn 的中间 assistant/tool 消息包成 `ProcessDetailsGroup`，默认展开态取决于有无最终答案（`components/ChatWindow.tsx:210`、`:244`、`:830`），行内是 `{expanded && children}`，未展开时不 mount。
- **流式中关掉高亮**：`CodeBlock` 在 `isStreaming` 时只渲染 `<pre>`，注释直言重新 tokenize 是流式渲染最贵的部分（`components/MermaidBlock.tsx:233`、`:266`）。`CodeBlock` 本身 `memo`（`components/MermaidBlock.tsx:240`）。
- **图片/lazy**：markdown 里的 img 统一 `loading="lazy"`（`components/MarkdownBody.tsx:80`）；mermaid 运行时动态 `import("mermaid")`（`components/MermaidBlock.tsx:42`）。
- **user 气泡高度上限 300px**，内部滚动（`components/MessageView.tsx:147`、`:385`）。
- **滚动策略**：`isScrollAtTail` / `getLiveFollowAttached` 实现"贴底才自动跟随，用户上滑即脱离，回到底部容差 96px 内重新吸附"（`lib/chat-lazy-load.ts:39`、`:47`、`hooks/useAgentSession.ts:1758`）。发送后把 user 消息钉到视口顶部靠一个自适应高度 spacer + `ResizeObserver` + rAF 合并测量（`components/ChatWindow.tsx:434`、`:492`、`lib/chat-lazy-load.ts:55`）。
- **minimap**：右侧 36px 轨道，每轮一个节点（`components/ChatMinimap.tsx:202`、`:657`），测量 150ms 节流（`components/ChatMinimap.tsx:321`、`:388`）。**没有节点降采样**：hover 时 `allNodes.map` 渲染所有 turn，每个 turn 各跑一次 react-markdown 抽大纲（`components/ChatMinimap.tsx:657`、`:718`）；千轮 session 是明显的性能短板。移动端直接禁用 minimap（`components/ChatWindow.tsx:937`）。

## 流式更新

- **delta 逐个 dispatch，没有 rAF/时间片节流**：`message_update` → `dispatch({type:"delta"})`（`hooks/useAgentSession.ts:1129`），reducer 直接字符串拼接（`lib/streaming-message.ts:53`、`:62`）。React 19 只做了单事件内批处理，同一 tick 多个 SSE 事件不会合并。
- **rAF 只用于滚动**：贴底时用 `requestAnimationFrame` 合并 `scrollToBottom`（`hooks/useAgentSession.ts:1137`、`:1140`）。
- **token 估算做了增量缓存**：`estimateUpdatedTokens` 只对新增后缀计数，并处理 surrogate pair 边界（`components/MessageView.tsx:60`、`:44`）；tps 用 300ms `setInterval` 采样而非每 chunk 计算（`components/MessageView.tsx:710`）。
- **流式期间避免整表重渲染**：流式消息放在独立 `streamState`（`useReducer`），不进 `messages`，因此 memo 的历史 MessageView 不重渲染（`hooks/useAgentSession.ts:278`、`components/ChatWindow.tsx:889`）。
- 每收到一个 streaming 更新会同步跑一次 spacer 重测（`components/ChatWindow.tsx:522`），但内部 rAF 去重。

## 树/分支与上下文

- 树由 SDK `sm.getTree()` 提供后收缩投影（`app/api/sessions/[id]/route.ts:35`、`lib/project-tree.ts:76`），`compressedEntryIds` 让前端仍能识别被压缩链上的 active leaf（`lib/project-tree.ts:10`、`components/BranchNavigator.tsx:36`）。
- 前端 `buildActivePath` 和 `TreeNodeView` 都是**递归**遍历，深度靠服务端 200 上限兜底（`lib/project-tree.ts:4` 注释、`components/BranchNavigator.tsx:30`、`:121`）。
- **分支切换是全量重算，不是局部**：`navigate_tree` 之后直接 `loadContext(sid, entryId)` 重新拉整条 context（`hooks/useAgentSession.ts:1445`、`:526`）；服务端每次重建 `byId` Map 再跑一遍 `buildContextEntries`（`lib/session-reader.ts:233`、`:240`）。没有 per-leaf 缓存、没有 diff。
- fork 交给 SDK 命令，前端只切新 sessionId（`hooks/useAgentSession.ts:1424`）。

## 缓存与内存

- 服务端会话列表：`globalThis` 上的 30s TTL 缓存 + in-flight promise 合并 + generation 失效（`lib/session-reader.ts:113`、`:118`、`:79`、`:130`）。路径正/反向索引也挂在 `globalThis`（`lib/session-reader.ts:143`）。
- 模型列表缓存 TTL 60s / 最多 32 条（`lib/models-cache.ts:26`、`:27`）；file-index 缓存 TTL 10s / 20 条（`app/api/file-index/route.ts:34`、`:35`）。file-index 有 `MAX_FILES = 5000` 客户端索引上限 + 20 万/5 万硬上限 + `truncated` 标记（`app/api/file-index/route.ts:26`、`:28`、`:29`、`:164`）。
- 前端 thinking 正文 LRU 100 条（`components/MessageView.tsx:80`、`:171`）。
- **AgentSession 垃圾回收靠 idle 超时**：10 分钟无活动自动 `shutdown()`（`lib/rpc-manager.ts:356`、`:365`），wrapper 销毁时从 registry 摘除（`lib/rpc-manager.ts:1690`）。切会话不主动释放（`destroyRpcSessionsForCwd` 只在删目录场景用，`lib/rpc-manager.ts:1490`）。
- **未发现 Web Worker**（全仓无 `new Worker`）。**未发现 built context 的服务端缓存**：每次 GET 都重新从磁盘解析 + 重建；`isBashOutputPathReferencedBySession` 每次请求也全量解析 session（`lib/session-file-references.ts:15`）。
- 客户端 `messages` 数组无上限、无淘汰（`hooks/useAgentSession.ts` 内无任何 trim/slice 逻辑）。

## 上下文压缩

- 压缩能力全部转交给 pi SDK，pi-web 只做 UI：`compact` / `abort_compaction` 命令（`lib/rpc-manager.ts:606`、`:719`），`compaction_start/end`、`auto_compaction_start/end` 事件（`hooks/useAgentSession.ts:1229`、`:1235`、`lib/rpc-manager.ts:98`）。
- 压缩结果的展示：`compaction` entry 被转成 `custom/compaction` 消息（`lib/session-reader.ts:343`），前端解析 summary 里的 `<read-files>/<modified-files>` 段（`lib/compaction-summary.ts:11`、`:17`）；压缩摘要本身被当作新的轮次锚点，否则压缩后的消息无法归组折叠（`components/ChatWindow.tsx:189`、`:195`）。
- token 预算：只展示 `contextUsage.percent/contextWindow/tokens`（`components/AppShell.tsx:1375`、`:1394`）。**pi-web 自身没有阈值、没有历史裁剪策略**（未发现）。

## 工程化与基准

- **未发现 benchmark / 压力测试脚本**：`package.json` scripts 只有 dev/build/start/lint/test/release；全仓 markdown 无 perf/bench 文档。
- 有针对性单测：懒加载窗口与滚动恢复（`lib/chat-lazy-load.test.mjs:9`、`:24`、`:34`）、defer thinking / defer base64（`lib/session-reader.test.mjs:155`、`:204`）、bounded header 读取（`lib/session-reader.test.mjs:301`）。
- 明文性能注释（可作为设计意图证据）：`components/MessageView.tsx:83`（大 payload 冻结主线程）、`components/MermaidBlock.tsx:233`（流式高亮最贵）、`components/ChatWindow.tsx:395`（inline Map 击穿 memo）、`lib/session-reader.ts:111`（避免每次页面加载重扫会话文件与 git 进程）、`lib/project-tree.ts:3`（保持响应树浅）。

## 关键代码证据（每条一行）

- `lib/session-reader.ts:224` — 会话读取完全依赖 SDK `SessionManager.open().getEntries()`，全量解析无流式。
- `lib/session-reader.ts:191` — `readSessionHeader` 是唯一增量/有界读取路径，64KB 上限 + 4KB 分块。
- `app/api/sessions/[id]/route.ts:32` — 单次 GET 返回 entries+tree+context 全量，无 limit/offset。
- `lib/session-reader.ts:294` — tool result base64 图片在历史 payload 中被替换为文字占位。
- `lib/session-reader.ts:334` — 历史 thinking 正文被清空并标记 `deferred`。
- `hooks/useAgentSession.ts:467` — 前端首次加载强制 `deferThinking=1&deferMedia=1`。
- `app/api/sessions/[id]/entries/[entryId]/thinking/route.ts:25` — 懒加载单条 thinking，但需全量重解析 jsonl 定位 entry。
- `lib/agent-event-wire.ts:79` — SSE 只下发 delta，剥离 `partial` 全量快照。
- `lib/agent-event-stream.ts:73` — 启动期事件缓冲数组（无上限），靠 snapshot 去重。
- `lib/chat-lazy-load.ts:1` — 自研"尾部 50 条窗口"，非虚拟滚动。
- `components/ChatWindow.tsx:325` — 顶部 sentinel + IntersectionObserver 分页加载更早消息。
- `components/MessageView.tsx:86` — `MAX_MARKDOWN_CHARS=100_000` 超限跳过 markdown 渲染。
- `components/MessageView.tsx:1029` — tool result 面板默认不挂载，长输出不进 DOM。
- `components/MermaidBlock.tsx:266` — 流式中代码块降级为纯 `<pre>`，避免重复 tokenize。
- `components/ChatWindow.tsx:398` — toolResultsMap 用 useMemo 稳定引用以保住 memo。
- `components/ChatWindow.tsx:244` — 中间过程分组默认折叠。
- `components/ChatMinimap.tsx:718` — minimap hover 预览对每个 turn 渲染 markdown 大纲，无降采样。
- `components/ChatWindow.tsx:434` — prompt anchor spacer + ResizeObserver + rAF 合并布局测量。
- `hooks/useAgentSession.ts:1137` — rAF 合并流式自动滚底。
- `lib/streaming-message.ts:62` — delta 用字符串 `+` 拼接（O(n²) 隐患，未做分块）。
- `hooks/useAgentSession.ts:1074` — 每次 agent_settled 整包重拉 session。
- `hooks/useAgentSession.ts:1445` — 分支切换 = 全量 context 重算。
- `lib/project-tree.ts:4` — 树投影深度上限 200 + 预览 40 字符。
- `lib/rpc-manager.ts:356` — 10 分钟 idle 自动 shutdown，释放会话内存。
- `lib/session-file-references.ts:15` — 每次 bash-output 授权都全量解析 session 文件（无缓存）。
- `lib/bash-output.ts:5` — 内联输出上限 5MB，超出走 413 + 流式下载。
- `components/AppShell.tsx:1375` — 仅展示 contextUsage 百分比，无阈值动作。

## 与 annovibe（Next.js + pi SDK in-process agent）对比时可以借鉴的点

1. **`deferThinking` + `deferMedia` 的服务端裁剪**：历史 thinking 正文和 base64 图片不进首屏 payload，展开时按需单条拉取。对几十 MB 的 jsonl 这是最直接的收益，且实现只需一个 options 开关（`lib/session-reader.ts:229`）。annovibe 若复用同源 `buildSessionContext`，可原样照搬。
2. **超长消息的 markdown 熔断**（`MAX_MARKDOWN_CHARS`）：超过 100k 字符直接不跑 react-markdown/KaTeX/Prism，改点击展开纯文本。成本极低、收益极高，建议优先移植。
3. **流式中关闭语法高亮**（`components/MermaidBlock.tsx:233`）——注释已指出这是流式渲染最贵的一环。
4. **tool result 默认不挂载**（`components/MessageView.tsx:1029`）：比"截断文本"更彻底，长输出完全不进 DOM。
5. **中间过程分组折叠**（`ProcessDetailsGroup`）：把每轮 N 条 assistant/tool 消息折叠成一行，直接减少长会话的 mount 数。
6. **自研窗口分页 + scrollHeight 差值恢复**（`lib/chat-lazy-load.ts`）：无依赖、纯函数可单测，可与 annovibe 现有虚拟滚动互补（首屏 50 条 + 上翻分页），也适合作为虚拟滚动失效时的降级。
7. **稳定引用防 memo 击穿**（`components/ChatWindow.tsx:395`）：`toolResultsMap`/`inputHistory` 的 useMemo 及自定义比较器 `haveSameRelevantToolResults`。
8. **token 估算增量缓存 + 300ms 采样**（`components/MessageView.tsx:60`、`:710`）：流式 UI 数字类指标不要每 chunk 全量算。
9. **服务端列表 TTL 缓存 + in-flight 合并 + generation 失效**（`lib/session-reader.ts:113`）：避免每次页面加载重扫所有会话文件与 git 进程。
10. **prompt anchor spacer + rAF 合并测量**（`components/ChatWindow.tsx:434`）：发送后把用户消息钉顶且不抖动，流式高频更新下比 scrollIntoView 稳。
11. **SSE delta-only 投影**（`lib/agent-event-wire.ts:79`）：断线后靠轮询对账而非事件重放，实现简单，避免维护 ring buffer。
12. **idle 10 分钟自动 shutdown**（`lib/rpc-manager.ts:356`）：in-process agent 的内存兜底。

## 不适用/不要照搬的点

1. **全量 `getEntries()` + 每次请求全量重解析**（`lib/session-reader.ts:224`、`lib/session-file-references.ts:15`、thinking 路由 `:25`）：pi-web 在这里没有任何 mtime/size 缓存或 entry 级索引，是它自身最大的短板。annovibe 应做"按文件 mtime+size 缓存的 entries/context"甚至按行偏移的 entry 索引，不要照抄。
2. **每回合 `agent_settled` 整包重拉**（`hooks/useAgentSession.ts:1074`）：大 session 下意味着每轮都重新序列化全部历史。annovibe 可以用增量 append（已有 `message_end` 路径）+ 只在必要时全量对账。
3. **delta 逐事件 dispatch + 字符串拼接无节流**（`hooks/useAgentSession.ts:1129`、`lib/streaming-message.ts:62`）：高吞吐 provider 下会产生大量重渲染与 O(n²) 字符串拷贝；annovibe 应用 rAF/16–32ms 时间片合并 delta。
4. **minimap 无降采样**（`components/ChatMinimap.tsx:657`、`:718`）：千轮 session hover 会一次性解析上千段 markdown。若要 minimap，需按高度采样或虚拟化。
5. **树/分支全量重算**（`hooks/useAgentSession.ts:1445`、`lib/session-reader.ts:233`）：没有 per-leaf 缓存与局部 diff，切换分支等于重载一次大文件。annovibe 可缓存 `leafId → context` 结果或按公共前缀复用。
6. **依赖 SDK `SessionManager.listAll()` 出会话列表**（`lib/session-reader.ts:60`）：30s 缓存只能缓解，不能避免冷启动全目录扫描；建议自建轻量索引（header-only 读，pi-web 的 `readSessionHeader` 已有可复用实现）。
7. **SSE 启动缓冲无上限**（`lib/agent-event-stream.ts:73`）：慢启动 + 高速输出时理论上可无限增长，属于已知隐患，不建议复刻（加个 cap 或复用 snapshot 语义即可）。
8. **客户端 messages 数组永不裁剪**：窗口只是渲染层过滤，内存仍持有全量。若 annovibe 目标是"几千条消息"，服务端窗口 + 客户端淘汰（保留 tail N + 分页拉取）更稳妥。
9. 相对 annovibe 无 Web Worker、无 benchmark 基础设施（`package.json` scripts 仅有 dev/build/test/lint），这块不能作为借鉴来源。
