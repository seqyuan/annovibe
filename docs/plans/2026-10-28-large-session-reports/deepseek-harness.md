## 目标仓库与版本

- `@deepseek-ai/dsh-root` 0.2.1-rc.2，pnpm monorepo（`apps/ packages/ native/ benchmarks/`）。
- 真正的聊天前端：`packages/client/*`（`ui-chat`、`ui-conversation`、`store`、`ui-primitives`、`ui-tool`、`ui-trajectory`），由 `apps/web`（vite）打包成 `@deepseek-ai/dsh-web-frontend`；agent 起在 Host 侧（`apps/cli` 的 `dsh web`），不是 in-process 浏览器 agent。
- 会话存储：`packages/session/session-persistence-jsonl`（zstd 帧容器的 JSONL 生成文件），投影：`packages/session/session-projection(-cache)`，传输：`packages/api/session-controller` + `packages/api/gateway`（WebSocket mux）。

## 会话加载与传输

**磁盘读取是全量 `readFile`，不是流式**
- `generation.ts:262-282` `readStableSnapshot()`：`fs.stat` → `fs.readFile` → 再 `stat`，identity 变化才重试；没有 `createReadStream`。
- `storage.ts:118` `read(offset, length)` 语义上支持切片，但底层先 `readStoredLog(path)` 全量解析再 `events.slice(offset, offset+length)`（`storage.ts:161,178`）。
- **未发现任何单文件大小上限**（无 `MAX_BYTES`/size guard；只有 zstd 单帧输出超 `bufferConstants.MAX_LENGTH` 才报错 `zstd-private-decoder.ts:150`）。

**但有两层"减少重解析"的手段**
- 行扫描是增量的：`SessionLogScanner` 在原始 Buffer 上 `indexOf(0x0A)`，跨 chunk 只保留不完整的尾部片段（`format.ts:386-443`）；`scanLog()` 从 header 行 + 事件行解析（`format.ts:532`）。不过输入仍是"整块 buffer"，增量只针对 chunk 边界，不是磁盘流。
- zstd 帧容器：写入按批成帧，读取用 `scanZstdFrames` 只做结构扫描（不压缩解压）+ 逐帧解码，并且每 500ms `scheduler.yield()` 让出事件循环（`index.ts:1003-1030`，常量在 `index.ts:88`，`zstd.ts:48`）。
- 冷读 memo：按 `stat` revision 记住解析结果，最多 2 条（`index.ts:67`，`index.ts:799-809`，淘汰 `index.ts:873-880`）。

**传输层**
- WebSocket 上**每条 item 一个 JSON 文本帧，逐条 `await send`**（背压靠 send 回调），没有任何下行批处理/合并（`gateway/src/stream-server.ts:250-251,290-311`）。上行有字节预算（`stream-server.ts:356-362`），下行无预算。
- 历史分页是**消息对齐的反向分页**：`paginate()` 从尾往前数 `user/message|assistant/message`，默认 `DEFAULT_MAX_MESSAGES = 50`（`history.ts:45`，`history.ts:392-425`），并用 `turnWindow {minMessages,minTurns}` 把切口对齐到 `turn/start`（`history.ts:404-410`）。
- 客户端打开会话只拉最后一页：`HISTORY_PAGE_OPTIONS = { maxMessages: 500, turnWindow: { minMessages: 50, minTurns: 2 } }`（`client/sessions/session.ts:54`，`session.ts:631`），`loadOlder()`（`session.ts:406`）、`loadThrough(seq)` 越界回翻（`session.ts:429`）。
- **payload 裁剪的核心不是截断，而是"写入即压缩"**：流式 delta 在落库时被打包成紧凑 record（`dt` 时间差数组 + `texts` 数组），`llm/src/assistant-stream.ts:22-44` 类型、`assistant-stream.ts:108-175` 打包逻辑；重放时用 `assembleAssistantStream` 不展开成员（`assistant-stream.ts:412-455`）。基准里 416,756 条逻辑 item → 116 条 record（`packages/client/ui-conversation/tests/history-transport.perf.client.ts:30-33`）。
- 流式重连只传 compact baseline，客户端重建 transient（`client/sessions/assistant-stream.ts:59-70`；基准 `benchmarks/active-stream-reconnect/README.md`，13.83ms / 23.03MiB）。
- **未发现** HTTP 响应 gzip/brotli（perf 测试里出现 gzip/brotli 只是测量对比体积，产品路径无压缩）。
- **未发现重放缓冲上限**：`follow()` 用无界 `Deque` 缓冲事件与 assistant 帧（`history.ts:120-160`）——这是实测到的真实风险点，不是优点。

## 前端渲染

**主 transcript 没有虚拟滚动**
- `ChatFlow.tsx:32` 直接 `entries.map(...)` 生成全部行；官方文档也承认这一路线，靠"分页 + 折叠 + 订阅粒度"控制成本（`docs/defensive-patterns/client-components.md:9` 明确说全局大 state 会让"长会话在流式事件下掉帧"）。
- 虚拟滚动只用于两处：Trajectory 表 `TrajectoryTable.tsx:5`（`@tanstack/react-virtual`）、`TrajectoryTable.tsx:2207`（`overscan: VIRTUAL_OVERSCAN_ROWS = 12`，定义 `:50`，且有 `virtualizationEnabled = hasOlderRecords` 开关 `:2187`）；TurnNavigator 导轨 `TurnNavigator.tsx:6,110`。
- 替代手段：turn 对齐分页 + "Load earlier" 按钮（`ChatView.tsx:221`）、process group 折叠（`ChatGroupSeat.tsx:182` `capped`）、每行 `memo`（`ChatFlow.tsx:11`、`ChatNodeSeat.tsx:49`、`MessageItem.tsx:298+`）。
- 订阅粒度按节点：每个 node/bottom/process 各有一个 source，`publish()` 只对 dirty key 发通知（`chat-snapshot-builder.ts:107` 类定义，`:249-260` 只 publish dirty）。
- Turn 导轨能覆盖整个 session 而不用加载全部：`turnOutline` projection 为每个 turn 只存有界预览（`session-turn-outline/src/projection.ts:27-37` 预算 50/120 字符，`:50-57` 有明确性能注释"不能让单个多 MB block 被整串拼接"），未加载的 turn 点击时 `loadThrough` 补页（`turn-rail-items.ts:22-26`、`use-chat-navigation.ts:182`）。

**长工具输出 / 长 JSON**
- 终端/读取/搜索块默认 16 行 + 中间折叠：`TerminalBlock.tsx:12,182`、`ReadBlock.tsx:21,75`、`SearchBlock.tsx:12,178`；搜索卡片另有一条 `CHAT_SEARCH_MAX_LINES = 8`（`ui-tool/src/client/tool/models/search-card-model.ts:12`）。
- 上下文/详情面板有硬上限：`ContextBody.tsx:15` `MAX_CHARS = 20_000`、`ContextBody.tsx:18` `MAX_ENTRIES = 200`；`detail-model-shared.ts:102` `MAX_INSPECTION_ITEMS = 40`；`JsonTree.tsx:217` 数组 `entries.slice(0, limit)`。

**懒加载与滚动**
- 代码高亮只在进入视口后触发：`useViewportHighlighting.ts:6-45`（单例 IntersectionObserver，命中即 unobserve）。
- 图片：`ImagePreview.tsx:28` `loading="lazy" decoding="async"`；markdown 内图片同样 `markdown/render.tsx:655`。
- 滚动锚点：自研 `ScrollFollow` 意图 + 原生滚动 + 阅读位置补偿（`use-scroll-follow.ts:20-60`），几何操作集中在 800 行的 `ChatViewport`（`use-chat-viewport.ts:60+`，`:386-420` 二分查找行元素）。
- minimap = TurnNavigator 固定 10px pitch 导轨（`TurnNavigator.tsx:30` `TURN_SPACING_PX`）。

## 流式更新

- **三层节流**：① 写入层打包 compact record；② 传输层每 chunk 一帧（不合并）；③ 渲染层"跨三个 rAF 才 publish"（`client/ui-conversation/src/client/contract/conversation.ts:199-200`，`assembly.ts:143-153`，`assembler.ts:66-78` 的 `PUBLICATION_RANK`，live-chunk 明确返回 `'animation-frame'`：`ui-chat/src/client/conversation-nodes/assistant.ts:325`、`tool.ts:331`）。
- store 层 rAF 批处理：`client/store/src/index.ts:72-95`（无 rAF 时降级 microtask，"N 次改动 = 1 次通知"）。
- 单个 stream frame 会先变成一条 transient `assistant/live-chunk` 条目，settle 时被 retirement 替换为 durable settlement（`client/sessions/assistant-stream.ts:157,178-188`；`assembler.ts:286-320` `settleAssistant`）。
- markdown 增量渲染：只冻结前缀、重解析尾部 2 个 block，避免 O(n²)（`ui-primitives/src/markdown/incremental.ts:1-38`，`UNSTABLE_TAIL_BLOCKS = 2` 在 `:38`，缓存命中在 `:311`）。
- 高亮流式 session：按行缓存 token span、`tokenizeMaxLineLength = 1000` 防长行拖死（`highlight.ts:266-297`、`highlight.ts:478-510`）。
- 压力测试：10 万 chunk、每 16ms 128 个，主线程延迟预算 250ms（`apps/web/stress-tests/reasoning-chunks.stress.ts:18-24`）。

## 树/分支与上下文

- **没有 parentId entry 树**：session 是线性 `seq` 事件日志；"分支" = `fork` 物理复制前缀到新 session 文件 + `inheritedEventCount` 标记继承切口（`core/session/src/fork.ts:20-30`，`core/session/src/index.ts:542,674-683`；服务端入口 `api/session-controller/src/commands.ts:227-247`）。
- 因此**切换分支 = 打开另一个会话并重新读日志**，不存在"只重算局部"；局部性来自 projection checkpoint：`session-projection/src/index.ts:397` `checkpoint()`、`:496` `restore()`（缓存 state + 只 replay 尾部，`restoreFloor` 用"低一行"锚点检测崩溃截断 `:430-450`）。
- 冷启动成本 = 尾部 fold，而不是全量 refold；这一条有 benchmark（`benchmarks/conversation-fold/`，50 万 delta→1600 record，预算 16ms，`conversation-fold.bench.client.ts:33-48`）。

## 缓存与内存

- 冷读解析 memo（2 条，`stat` revision 校验）：`index.ts:67,799-809,873-880`。
- 持久 projection 缓存：节流 `writeEveryEvents` / `writeIntervalMs` + `turn/end`/创建/dispose 强制落盘（`session-projection-cache/src/index.ts:77-84,309-330`）；零 I/O 的 `cachedSnapshot` 供列表（`index.ts:161`）。
- 冷 observation LRU：容量 5，被 lease pin 的条目不被淘汰（`session-query/src/config.ts:12`，`observation.ts:88,231-241`）。
- 切会话释放：引用计数归零 → `retireScope` → `manager.drop` → 释放 session 与其流（`client/sessions/service.ts:558,586-596,191-198`）；UI 侧 binding 随之 drop（`ui-conversation/src/client/conversation/assembly.ts:230,257`）。
- 图片 URL 按 session scope 缓存，dispose 时统一 revoke（`ui-conversation/src/client/conversation/historical-images.ts:13-40`）。
- **未发现** TTL 缓存；**未发现** 主线程 Web Worker 参与会话解析/折叠（Worker 只用于 excel/pdf/文件上传：`ui-sidebar-documentpreview/src/client/excel/parse.ts:23`、`pdf/runtime.ts:76`、`file-upload/src/client/runtime.ts:249`）；benchmark 里的 worker 是测试基建。
- 已加载的历史页**不会在客户端被裁剪**（`assembler.prepend` 只增长，`assembler.ts:327`）。

## 上下文压缩

- 自动压缩按模型 contextWindow 换算预算：`thresholdRatio = 0.8`、`retainRatio = 0.16`（`compaction/compaction-basic/src/config.ts:20,23,142-210`）。
- 先剪工具输出再压缩：`thresholdChars 8192 / head 4096 / tail 1024`（`compaction-tool-result-pruner/src/config.ts:10-14`，`:83-116` 实现），只在"有压力"时生效，原文保留在日志里。
- 图片超预算替换占位（`compaction/compaction-image-offload`）；手动 `/compact`（`command-compact`）。
- 超大工具结果外置到会话私有文件并返回 head/tail + locator，需显式开 `maxInlineTokens`（`spill/spill-policy/src/index.ts:27,34,113`；`spill/spill-local/src/index.ts:158-159` 给出 `read offset/limit` 检索提示）。
- **未发现**"只保留最近 N 条消息"式硬裁剪。

## 工程化与基准

- CI 性能门禁：`vitest.bench.config.ts`（串行、单 worker、`benchmarks/support/scaling-report.ts` 生成 HTML 报表）；预算换算 `benchmarks/support/calibration.ts:6`（1.25× headroom）。
- 大 session 相关工作负载：
  - `benchmarks/session-open`：单个 127,400 事件 v0 session，测 open/read/restore/first-history/agent-resume（`session-open.bench.ts:33,101,422-455`）。
  - `benchmarks/long-session-browser`：Chromium 打开 240 turn、翻完所有旧页、进 Trajectory、流式回复中打字，预算 900/700/520ms（`long-session-browser/README.md`，`README.md` 内写明"初始 25 turn 窗口、9 次 Load earlier、3,262,577 字节 JSONL、17,064 DOM、~53MiB heap 只是诊断"）。
  - `benchmarks/conversation-fold`：200 回复 / 50 万 delta → 1600 record，`EXPECTED_LARGE_FOLD_MS = 16`、`EXPECTED_DELTA_SCALING = 2.5`（`conversation-fold.bench.client.ts:33-48`）。
  - `benchmarks/active-stream-reconnect`：10 万 delta 前缀的重连重建，13.83ms / 23.03MiB 参考值。
  - `benchmarks/session-corpus`、`benchmarks/agent-continuation`（`REQUEST_HISTORY_BUDGET_MS = 297`）。
  - 手工诊断：`apps/web/tests/complex-history.perf.ts`（1000 个侧栏 session + 500 turn 长会话）、`apps/web/stress-tests/reasoning-chunks.stress.ts`（10 万 chunk）。
- 设计文档：`.agents/notes/implemented/testing/2026-09-06-frontend-performance-budgets.md`（含失败路径/负控制、CI 实跑数字）、`2026-09-04-session-open-performance-gate.md`。
- 明确的性能注释：`session-turn-outline/src/projection.ts:50-53`、`format.ts:381-385`、`incremental.ts:1-27`、`highlight.ts:264-270`、`index.ts:64-71`。

## 关键代码证据

- `packages/session/session-persistence-jsonl/src/generation.ts:262` — 会话文件全量 `fs.readFile` + stat identity 校验，无流式读取。
- `packages/session/session-persistence-jsonl/src/storage.ts:118` — `read(offset,length)` 只是全量解析后的 `slice`。
- `packages/session/session-persistence-jsonl/src/format.ts:386` — `SessionLogScanner` 在 Buffer 上按 0x0A 增量切行、跨 chunk 拼 fragment。
- `packages/session/session-persistence-jsonl/src/index.ts:1003` — zstd 帧结构扫描后逐帧解码，每 500ms 让出事件循环。
- `packages/session/session-persistence-jsonl/src/index.ts:799` — 按 stat revision 复用解析结果（memo 上限 2，`:67`）。
- `packages/api/session-controller/src/history.ts:392` — 消息对齐反向分页，`DEFAULT_MAX_MESSAGES = 50`（`:45`）。
- `packages/api/session-controller/src/history.ts:120` — `follow()` 用无界 Deque 缓冲（缺上限）。
- `packages/api/gateway/src/stream-server.ts:250` — 每个 item 一条 JSON 帧，无下行合并。
- `packages/api/session-controller/src/client/sessions/session.ts:54` — 首屏 `maxMessages 500 / min 50 messages + 2 turns`。
- `packages/llm/llm/src/assistant-stream.ts:22` — 流式 delta 无损打包为 `dt/texts` 紧凑 record。
- `packages/client/ui-chat/src/client/chat/ChatFlow.tsx:32` — 主 transcript 全量 `map`，无虚拟滚动。
- `packages/client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts:257` — 只有 dirty key 的 node source 才 publish。
- `packages/client/ui-conversation/src/client/conversation/assembly.ts:143` — 跨 3 个 rAF 合并一次流式 snapshot 发布。
- `packages/client/ui-primitives/src/markdown/incremental.ts:38` — 冻结前缀、只重解析尾部 2 block。
- `packages/client/ui-primitives/src/markdown/highlight.ts:286` — 行级 token 缓存 + 1000 字符长行上限。
- `packages/client/ui-primitives/src/markdown/useViewportHighlighting.ts:6` — 进视口才高亮。
- `packages/client/ui-primitives/src/TerminalBlock.tsx:12` — 终端输出默认 16 行、中间折叠。
- `packages/client/ui-trajectory/src/client/TrajectoryTable.tsx:2207` — 唯一主列表虚拟化（tanstack virtual，overscan 12）。
- `packages/client/ui-chat/src/client/chat/TurnNavigator.tsx:110` — 导轨虚拟化 minimap。
- `packages/session/session-turn-outline/src/projection.ts:27` — 每 turn 预览预算 50/120 字符，供全量导轨。
- `packages/session/session-projection/src/index.ts:496` — checkpoint + 尾部 replay 的冷恢复。
- `packages/session/session-query/session-query/src/observation.ts:88` — 冷 observation LRU（5，pin 保护）。
- `packages/api/session-controller/src/client/sessions/service.ts:558` — 引用计数归零即释放会话。
- `packages/core/session/src/fork.ts:20` — 分支 = 前缀物理复制 + `inheritedEventCount`。
- `packages/compaction/compaction-basic/src/config.ts:20` — 压缩阈值 0.8 / 保留 0.16。
- `packages/compaction/compaction-tool-result-pruner/src/config.ts:10` — 8192/4096/1024 字符裁剪预算。
- `benchmarks/support/calibration.ts:6` — 统一 1.25× 预算 headroom。

## 与 annovibe（Next.js + pi SDK in-process agent）对比时可以借鉴的点

1. **写入即压缩流式 chunk**（`assistant-stream.ts:22`）：把 N 个 delta 合成一条 `dt[]+texts[]` record，是无损、可重放的"传输/存储双赢"，比"存原文再截断"高一个量级；annovibe 若逐 delta 落 jsonl，长会话体积会爆炸。
2. **消息对齐 + turn 对齐的双向分页 API**（`history.ts:392`，`turnWindow`）：服务端保证"每页 ≥50 条消息且落在 turn 边界"，前端只渲染窗口，配 `hasMore` 的"Load earlier"。比纯 offset 分页更稳（不会切碎工具调用对）。
3. **用 turnOutline projection 做全量 minimap**（`projection.ts:27`）：轨道/目录覆盖整个 session 只花每 turn 几十字节，不需要加载全部消息。
4. **3 帧 rAF 合并 + 每 node 独立 source 只通知 dirty key**（`assembly.ts:143`、`chat-snapshot-builder.ts:257`）：流式时重渲染只落在"当前正在长的那一个节点"。
5. **markdown 增量解析（冻结前缀）**（`incremental.ts`）：直接解决"整段 re-parse 是 O(n²)"；pi SDK 的流式输出很容易踩这个坑。
6. **持久化 projection checkpoint + 尾部 replay**（`session-projection`/`-cache`）：冷启动只 fold 未 checkpoint 的尾巴，且用"低一行锚点"检测日志被截断，方法论可直接搬。
7. **明确的预算常量 + CI 门禁 + 单个 opt-in 压力测试**（`vitest.bench.config.ts`、10 万 chunk stress）：把"大 session 不卡"变成可回归的断言，而不是手感。
8. **工具输出三级分层**：UI 16 行折叠 → 上下文 pruner 8K → spill 到文件 + `read offset/limit` 提示。这是比"一刀切 2000 字符"更好的产品形态。

## 不适用/不要照搬的点

- **主 transcript 无虚拟滚动**（`ChatFlow.tsx:32`）：这里靠 turn 分页 + 分组折叠 + 细粒度订阅撑到 240 turn / 17k DOM，但 docs 自己也承认长会话会掉帧，且 heap/DOM 在 benchmark 里只是"诊断不是预算"。annovibe 若已有 virtua/react-window，保留更稳；这是本仓库最明显的"未做"项，不要当成最佳实践照抄。
- **全量 `readFile` + 无单文件大小上限**（`generation.ts:270`，无 size guard）：几十 MB jsonl 会一次性进内存并解析成完整 events 数组。in-process 的 annovibe 没有"Host/Client 分进程"这道缓冲，更该加流式/分段读取或至少 size 上限 + 拒绝/降级提示。
- **`follow()` 无界缓冲**（`history.ts:120`）与**下行无预算/无合并**（`stream-server.ts:250`）：属于本仓库的薄弱面，不要照搬。
- **fork = 前缀物理复制**（`fork.ts:20`）：几千条消息的会话 fork 一次要重写整段日志。annovibe 若用 `parentId` 树 + 共享前缀，成本模型完全不同，不要为了"事件溯源纯粹"退回复制。
- **zstd 帧容器 + 私有 decoder**（`zstd.ts`、`zstd-private-decoder.ts`）：为多 GB 级 host 日志设计，工程成本高；几十 MB 级别用 gzip/普通 JSONL + 分页即可。
- **没有 TTL/内存级 LRU 于前端历史**：已加载页只增不减（`assembler.ts:327`），长会话浏览越久内存越高；annovibe 应显式做窗口回收。
- **没有把会话折叠放进 Web Worker**：这里 Worker 只做 excel/pdf/upload，benchmark 里的 worker 是测试专用。annovibe 反而可以借这一点，把 fold/解析放 worker（本仓库是把这段留在了主线程 + 靠 rAF 节流兜住）。
