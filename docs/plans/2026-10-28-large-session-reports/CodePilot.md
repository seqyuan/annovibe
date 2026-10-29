## 目标仓库与版本

- 仓库：`/Volumes/process/tmp/agents/CodePilot`，`package.json` version `0.67.17`（BUSL-1.1，Electron + Next.js 16 App Router + better-sqlite3）
- 架构定位：`ARCHITECTURE.md:3` — Electron 外壳 + Next API 层 + SQLite 持久化 + Claude Agent SDK
- **关键前提**：CodePilot 的会话**不是 jsonl 文件**，而是 SQLite 行（`messages` 表）。jsonl 只在两个场景出现：①导入 Claude Code CLI 历史（`src/lib/claude-session-parser.ts`）；②读 Codex home 的 session_meta（`src/lib/codex/home-isolation.ts:386`）。因此「超大 session」的压力点在**SQLite 分页 + React 虚拟化**，不是 JSONL 流式解析。

---

## 会话加载与传输

### 后端读取（主路径：SQLite）

- 分页是**游标式**，非 `LIMIT/OFFSET`：`src/lib/db.ts:3744-3772` `getMessages(sessionId, {limit, beforeRowId})`，`WHERE session_id=? AND rowid < ? ORDER BY rowid DESC LIMIT limit+1`，用多取 1 行判 `hasMore`，最后 reverse 成 ASC。默认 `limit=100`（`db.ts:3747`）。
- API 端点有硬性上限钳制：`src/app/api/chat/sessions/[id]/messages/route.ts:36` — `limit` 默认 30，`Math.min(Math.max(...,1),500)`。
- 传输层**只裁剪 base64**，不裁剪 tool_result/thinking：`messages/route.ts:6-19` `stripFileData()` 只去掉 `<!--files:...-->` 注释里的 `data` 字段（CodePilot 私有格式），其余 `content` 原样返回。tool_result 全量以 JSON 字符串存进 `messages.content`（`src/lib/chat-collect-stream-response.ts:44-58` `serializeAssistantBlocks`），无长度上限。
- 有 N+1 防护：`task_run_id` 批量 join 成 `taskRuns` map 一次性下发（`messages/route.ts:58-66`）。
- 首屏加载：`src/app/chat/[id]/page.tsx:169` `?limit=30`；上游翻页 `src/components/chat/ChatView.tsx:1179` `?limit=100&before=${earliestRowId}`。
- **索引**：`db.ts:498` `idx_messages_session_id`、`:499` `idx_messages_created_at`（无复合 `(session_id, rowid)`，靠 rowid 天然有序）。

### JSONL 读取（仅导入/元数据路径，反面教材）

- 全量同步读：`src/lib/claude-session-parser.ts:217-226` `readJsonlLines()` → `fs.readFileSync(filePath,'utf-8')` + `content.split('\n')`（**不是流式、不是 readline**）。
- 单文件大小上限 50 MB：`claude-session-parser.ts:25` `MAX_FILE_SIZE = 50*1024*1024`，超限 `console.warn` 后返回 `null`（`:219-221`）。
- 列表接口**每个文件全量解析**只为拿元数据，且无 mtime/size 缓存：`claude-session-parser.ts:164` `listClaudeSessions()` 遍历 `~/.claude/projects/**/*.jsonl` 逐个 `extractSessionInfo()`（`:231`）→ 每次读全文。API 直接暴露：`src/app/api/claude-sessions/route.ts:4-6`。
- 导入：`src/app/api/claude-sessions/import/route.ts:82-91` 逐条 `addMessage()`（每条一次 INSERT，无批量事务）。
- 唯一「头部局部读」的范例：`src/lib/codex/home-isolation.ts:386-397` `openSync`+`readSync(0..256KB)` 只读第一行（`MAX_SESSION_META_BYTES = 256*1024`，`:18`）。
- 会话列表**无分页**：`src/lib/db.ts:2131-2141` `getAllSessions()` `SELECT * ... ORDER BY updated_at DESC` 全量。

---

## 前端渲染

- **虚拟化：`@tanstack/react-virtual`**（自研纯逻辑 + 官方 virtualizer）。`src/components/chat/MessageList.tsx:412-421`：
  - `count: messages.length`、`estimateSize: () => MESSAGE_ROW_ESTIMATE`（220，`message-list-virtual.ts:22`）、`overscan: 6`（`:28`）
  - `getItemKey: (index) => messages[index]?.id ?? index`（`MessageList.tsx:417`）→ 流式更新不整表重挂
  - `ref={virtualizer.measureElement}` 动态测高（`:528`），`scrollMargin` 修正列表顶部偏移（`:424-437`）
- **每行 memo**：`src/components/chat/MessageItem.tsx:668` `memo(MessageItem)`（默认浅比较，靠 message 对象引用稳定）；`:1102` `AssistantContent` 再包一层 memo + `useMemo` 包整段 JSX → 跳过 `parseBatchPlan`/`parseImageGenResult` 等重型正则。
- **O(n²) 已修**：`MessageList.tsx:407-410` `userMessages = useMemo(filter role==='user')`（旧实现在 map 回调里重算）；`StreamingMessage.tsx:323` `toolResultsById` Map 索引。
- **长文本折叠**：user 消息超 300px 高度折叠（`MessageItem.tsx:666` `COLLAPSE_HEIGHT=300`，`:715` 用 `scrollHeight` 判溢出）。
- **长 tool 输出折叠/截断**（关键降级手段）：`src/components/ai-elements/tool-actions-group.tsx:100` 运行中只显最后 5 行；`:105` 完成后只显前 20 行 + `… +N lines`；`:117` 容器 `max-h-[140px] overflow-auto`。
- **代码块折叠**：`code-block.tsx:46-47` `COLLAPSE_THRESHOLD=20` / `VISIBLE_LINES=10`；`:498-503` 超 20 行截到 10 行；`max-height` 过渡展开（`:568-575`）。
- **thinking 折叠**：`tool-actions-group.tsx:384-385` 默认 `expanded = !!isStreaming`（历史里收起）；`ai-elements/reasoning.tsx:60,82-84` `defaultOpen ?? isStreaming` + `AUTO_CLOSE_DELAY=1000` 自动关闭。
- **高亮懒渲染 + Web Worker**：`code-block.tsx:168-175` 主线程只保留 fallback engine，热路径在 `shiki.worker.ts` 里跑；先渲染 raw tokens 再异步替换（`:505-514`）。token LRU 200（`:154-155`），高亮器 LRU（`shiki-highlight-core.ts:75`），共享 plugin 防多份 cache（`code-block.tsx:219-231` + `message.tsx:331-337`）。
- **图片懒加载**：`MediaPreview.tsx:48` `loading="lazy"`；`GalleryGrid.tsx:288,320`。
- **滚动锚点/自动置底**：`use-stick-to-bottom`，`conversation.tsx:24-25` `initial="instant" resize="instant"`；`MessageList.tsx:36-79` `ScrollOnStream` 只在「尾部 append」时置底；`message-list-virtual.ts:120-136` `shouldAutoScrollOnGrowth` 用「首条 id 未变」区分 append/prepend；prepend 后用 `scrollToIndex(align:'start')` 重锚（`MessageList.tsx:444-455`）。
- **minimap：未发现**。

---

## 流式更新

- **delta 合并 + 100ms 节流**（客户端单例，不在 React 里）：`src/lib/stream-session-manager.ts:460-485` `TEXT_THROTTLE_MS=100` + `textDirty` 合并，`throttledTextEmit` 被 text/thinking/tool_output/tool_progress 四条高频路径共用（`:568,585,645,650`）；`flushTextThrottle()` 在 tool_use / 终态前强制 flush（`:823`）。
- **快照整体替换**：`stream-session-manager.ts:309-312` `buildSnapshot()` 每次生成新 snapshot 对象，`emit` 广播（`:313-322`）。无 replay 缓冲数组，只有一个 latest snapshot → 天然有界。
- **环上有界点**：`MAX_REVIEW_NOTICES=20`（`:133`，`:767` slice(-20)）；实时 tool 输出滚动尾部 2000 字符并按行边界对齐（`:635-643`）。
- **未发现**：rAF 时间片、`useDeferredValue`/`startTransition`、批量 setState、`accumulatedText` 上限（该字段随单轮长度无限增长，`stream-session-manager.ts:56` 附近）。
- **持久化节流（服务端）**：`src/lib/chat-collect-stream-response.ts:35` `ASSISTANT_CHECKPOINT_INTERVAL_MS=120` → 每 120ms UPDATE 同一行 checkpoint（`:135-160`）。
- **重连/重放**：snapshot 常驻 + 5 分钟 GC（`stream-session-manager.ts:131,326-338`），`clearSnapshot` 只清 `finalMessageContent` 保留其余（`:1261-1280`）。
- 静默超时双档预算：`stream-session-manager.ts:128-130`（首 token 前 10min / 之后 5.5min）。

---

## 树/分支与上下文

- **没有 entry 树（无 parentId 索引）**。`messages` 表是扁平行：`db.ts:288-297`（`id, session_id, role, content, created_at, token_usage, stream_status`）。全仓 grep `parentUuid/parent_id` 只命中 `claude-session-parser.ts` 的类型声明（该文件**不使用** parentUuid 建树，只按行序 push，见 `:155` 注释与 `:376-402` 循环）。
- 分支能力外包给 Runtime：`src/app/api/chat/rewind/route.ts:9-30` 调用 SDK `conversation.rewindFiles(userMessageId,{dryRun})`（文件级回退 + SDK 侧会话）；前端 `MessageList.tsx:81-166` `RewindButton` 二次确认。
- 单写者 + 会话锁（并发正确性而非性能）：`src/app/api/chat/route.ts` `acquireSessionLock/isLockOwner` 贯穿所有 assistant 落库（`chat-collect-stream-response.ts:78-87`）。
- Codex Runtime 的上下文重建用**游标分页**而非一次性全量：`src/lib/codex/continuation-context.ts:40` `getMessages({limit:200, beforeRowId: cursor})` 循环取页。
- 上下文窗口按模型解析（含 1M）：`src/lib/model-context.ts:18-35,121`。

---

## 缓存与内存

- **切会话释放**：`src/app/chat/[id]/page.tsx:171-176` 切换时 `setMessages([])`、`setHasMore(false)`；`ChatView.tsx:169` `tailTrimmedRef` 复位。
- **流状态 GC**：`stream-session-manager.ts:131` `GC_DELAY_MS=5*60*1000`，终态后 5 分钟从 globalThis Map 删除（`:326-338`）。
- **全局注册表**：`src/lib/conversation-registry.ts:16-25` globalThis Map（抗 HMR，非 LRU）。
- **LRU 实现**：`src/lib/lru-map.ts:1-40`；用于 shiki tokens（200）与 highlighter（`shiki-highlight-core.ts:75`）。
- **TTL 缓存**（与聊天无关但同套模式）：`mcp-loader.ts:25` 30s、`platform.ts:255-260` 60s binary probe、`codex/models.ts:21` 30s、`plugin-discovery.ts:68-76` 60s。
- **Web Worker**：仅 `src/components/ai-elements/shiki.worker.ts` + `shiki-worker-client.ts`（+`render-worker` 类文件未发现）。
- **内存窗口硬上限**：`ChatView.tsx:125` `MAX_MESSAGES_IN_MEMORY = 300`；append 路径裁头（`:250-256`），prepend 路径裁尾并置 `tailTrimmedRef`（`:1186-1191`），随后 append 触发 `reconcileWithDb()` 从 DB 重取基准（`:185-209`）。
- 会话级压缩摘要落库：`db.ts` `commitSessionCompaction`（路由 `chat/route.ts:749-760` 调用），含 `auxiliaryProviderId/ModelId` 便于审计。

---

## 上下文压缩

三层，层次分明：

1. **历史预算裁剪（兜底上下文）**：`src/lib/fallback-context.ts:11-53` `buildFallbackContext({tokenBudget})`，从最新往回累加直到超预算，下限 `Math.max(tokenBudget, 10000)`（`:40`）；预算由路由算出 = `contextWindow*0.7 - system - summary - userMessage`（`chat/route.ts:695-699`）。
2. **microcompaction（按年龄分层截断）**：`src/lib/message-normalizer.ts:14-18` `RECENT_CONTENT_LIMIT=5000` / `OLD_CONTENT_LIMIT=1000` / `OLD_MESSAGE_THRESHOLD=30`；`:99-107` `microCompactMessage(role, content, ageFromEnd)`（head+tail 截断）。
3. **LLM summarization compaction**：
   - 阈值 80% 上下文窗口：`src/lib/context-compressor.ts:262` `COMPRESSION_THRESHOLD=0.8`、`:267-275` `needsCompression()`。
   - 熔断：`context-compressor.ts:240-256` `MAX_CONSECUTIVE_FAILURES=3`。
   - 保留策略：`chat/route.ts:713-727` 从尾部累加 keep 预算 `contextWindow*0.5`。
   - 边界用 **rowid 而非时间戳**：`chat/route.ts:735-745`（注释解释了同秒冲突为何 rowid 才能正确切分）。
   - 压缩后强制新 SDK session + 只喂 `messagesToKeep`：`chat/route.ts:652-660`，`context-compressor.ts:110` `planStreamHandoffAfterCompaction`。
   - 摘要内每条消息再截 800 字符：`context-compressor.ts:327`。
   - 边界过滤：`context-compressor.ts:168` `filterHistoryByCompactBoundary`。
- **按 Runtime 差异化策略**：`src/lib/runtime/compaction-policy.ts:12-40` — `claude_code`/`codepilot_runtime` = `proactive` + 自建摘要 + 需重建底层会话，`codex_runtime` = `reactive_only` + `runtime_managed`。
- **工具结果剪枝（存在但刻意未接线）**：`src/lib/context-pruner.ts:26` `RECENT_TURNS_TO_KEEP=16`、`:40-84` `pruneOldToolResults()`（旧结果换 200 字符摘录）；`:117` `DEFAULT_TOKEN_BUDGET=100_000` + `:140` `pruneOldToolResultsByBudget()` 明确标注「intentionally module-only」（`:128-138`），只有 `agent-loop.ts:618` 用旧版固定窗口。

---

## 工程化与基准

- **基准/压测脚本：未发现**。`scripts/` 34 个文件全是构建/签名/lint/verify/smoke（`assert-next-build-safe.mjs`、`lint-hooks.mjs`、`verify-packaged-server.mjs` …），无 bench/perf harness；`package.json` 无 `bench` 脚本。
- **有单测钉住虚拟化接线**（源码断言式，非性能测试）：`src/__tests__/unit/message-list-virtual.test.ts:1-40` 行为测 + 「源码钉」（读 `MessageList.tsx` 文本断言用了 react-virtual / stable key / measureElement）+ 依赖门（禁止 virtua/react-window）。
- **有 e2e 覆盖 300 行窗口跨越**：`src/__tests__/e2e/chat-save-warning.spec.ts:79-87` 「30 initial + 3*100 older rows crosses the real 300-row window cap」。
- **性能审计 + 竞品调研文档**（明确 TODO/参数依据）：
  - `docs/research/stability-fluency-runtime-audit-2026-07-04.md:146-151` 「消息列表无虚拟化（高）…作者反馈实际使用中聊天界面非常吃性能」+ 选型理由 + 四个必须处理交互 + 验收标准「长会话(300+ 条、大量代码块)滚动 trace 对比」。
  - `docs/exec-plans/active/codebase-health-audit-2026-06.md:36,45` 「MessageList 单帧渲染耗时下降且无整列表 O(n²) 重算」验收项，A2 已标记完成。
  - `docs/research/competitor-chat-scroll-perf-2026-07-04.md`（全文）— OpenCode/Codex/CraftAgent 对照，含 24ms pace、Worker shiki、`anchorTo:"end"`、`takeSnapshot` 上限 16、512KB/1万行高亮护栏等可迁移参数。
- 容量常量集中地：`context-pruner.ts:117`、`message-normalizer.ts:14-18`、`claude-session-parser.ts:25`、`home-isolation.ts:18`、`db.ts:2851` `SUBAGENT_RUN_CHECKPOINT_MAX_CHARS = 64*1024`、`db.ts:3050` `SUBAGENT_RUN_EVENT_LIMIT_PER_ATTEMPT = 200`、`tool-actions-group.tsx:105,117`。

---

## 关键代码证据

- `src/lib/claude-session-parser.ts:25` — JSONL 单文件 50MB 上限，唯一的大小护栏。
- `src/lib/claude-session-parser.ts:217-226` — `readFileSync` + `split('\n')` 全量读，非流式、无分页/offset。
- `src/lib/claude-session-parser.ts:164` — `listClaudeSessions()` 每文件全量解析取元数据，无 mtime/size 缓存。
- `src/lib/codex/home-isolation.ts:386-397` — 唯一正确姿势：`openSync`+`readSync` 只读前 256KB 首行。
- `src/lib/db.ts:3744-3772` — `getMessages` rowid 游标分页（`limit+1` 判 hasMore，无 OFFSET）。
- `src/lib/db.ts:498-500` — `messages(session_id)` / `(created_at)` 索引。
- `src/app/api/chat/sessions/[id]/messages/route.ts:36` — limit 默认 30、上限 500。
- `src/app/api/chat/sessions/[id]/messages/route.ts:6-19,43` — 传输层只剥 base64，tool_result 全文照发。
- `src/app/chat/[id]/page.tsx:169` / `:171-176` — 首屏 30 条；切会话清空 messages。
- `src/components/chat/ChatView.tsx:125` — `MAX_MESSAGES_IN_MEMORY = 300` React 侧硬顶。
- `src/components/chat/ChatView.tsx:1179,1186-1191` — 上游翻页 100 条 + 裁尾 + `tailTrimmedRef`。
- `src/components/chat/ChatView.tsx:185-209` — `reconcileWithDb` 用 `limit=50` 重建基准（裁尾后的滑动窗口恢复）。
- `src/components/chat/MessageList.tsx:412-421` — `useVirtualizer` 配置（220 估值 / overscan 6 / id 作 key / scrollMargin）。
- `src/components/chat/MessageList.tsx:528` — `measureElement` 动态测高。
- `src/components/chat/MessageList.tsx:444-455` — prepend 后 `scrollToIndex(align:'start')` 锚定。
- `src/components/chat/message-list-virtual.ts:120-136` — 用首条 id 是否变化区分 append/prepend（决定是否置底）。
- `src/components/chat/MessageList.tsx:407-410` — `userMessages` useMemo，修 O(n²)。
- `src/components/chat/MessageItem.tsx:666,715` — 长 user 消息 300px 折叠。
- `src/components/ai-elements/tool-actions-group.tsx:100,105,117` — tool 输出运行中 5 行 / 完成 20 行 / 容器 140px。
- `src/components/ai-elements/code-block.tsx:46-47,498-503` — 代码块 >20 行折叠到 10 行。
- `src/components/ai-elements/code-block.tsx:154-175` — token LRU 200 + Worker 为热路径、主线程仅 fallback。
- `src/components/ai-elements/code-block.tsx:219-231` — 共享 Shiki plugin，避免 streamdown 自带无界 Map。
- `src/components/ai-elements/reasoning.tsx:60,82-84` — thinking 默认随 isStreaming 折叠 + 1s 自动关闭。
- `src/components/ai-elements/conversation.tsx:24-25` — `initial="instant" resize="instant"`（进历史会话不播动画）。
- `src/lib/stream-session-manager.ts:460-485` — 100ms emit 合并 + `flushTextThrottle`。
- `src/lib/stream-session-manager.ts:635-643` — 实时 tool 输出滚动尾 2000 字符（唯一有界的流缓冲）。
- `src/lib/stream-session-manager.ts:131,326-338` — 终态 5 分钟 GC 释放会话快照。
- `src/lib/chat-collect-stream-response.ts:35,135-160` — 120ms 落库 checkpoint（UPDATE 同行，不追加新行）。
- `src/lib/chat-collect-stream-response.ts:44-58` — assistant 内容以 JSON blocks 全量持久化（tool_result 不截断）。
- `src/lib/context-compressor.ts:262,267-275` — 80% 窗口触发压缩；`:240-256` 连续失败 3 次熔断。
- `src/lib/context-compressor.ts:327` — 摘要输入每条截 800 字符。
- `src/app/api/chat/route.ts:695-699` — 历史预算 = 窗口 70% 减去 system/summary/user。
- `src/app/api/chat/route.ts:713-727` — 保留尾部 50% 窗口预算。
- `src/app/api/chat/route.ts:735-745` — 压缩边界用 rowid（注释给出同秒冲突理由）。
- `src/lib/runtime/compaction-policy.ts:12-40` — 按 Runtime 分 proactive / reactive_only。
- `src/lib/fallback-context.ts:40-53` — 从新到旧的 token 预算选择，下限 10K。
- `src/lib/message-normalizer.ts:14-18,99-107` — 分层 microcompaction（5000/1000 字符，>30 轮）。
- `src/lib/context-pruner.ts:26,128-138,140` — 预算剪枝器存在但「intentionally module-only」未接入。
- `src/lib/model-context.ts:18-35,121` — 1M 窗口模型表 + `context1m` 开关。
- `src/__tests__/unit/message-list-virtual.test.ts:1-40` — 虚拟化逻辑行为测 + 源码钉 + 依赖门。
- `src/__tests__/e2e/chat-save-warning.spec.ts:79-87` — e2e 真实跨 300 行窗口。
- `docs/research/stability-fluency-runtime-audit-2026-07-04.md:146-151` — 「无虚拟化，靠 300 硬顶 + memo」→ 作者实测推翻、提级为高优先，给出验收标准。
- `docs/research/competitor-chat-scroll-perf-2026-07-04.md`（全文）— 三竞品滚动/流式参数基线，含 24ms pace、Worker shiki、512KB/1万行降级护栏。

---

## 与 annovibe（Next.js + pi SDK in-process agent）对比时可以借鉴的点

1. **「React 侧行窗口硬顶 + 后端游标分页」组合**：300 行 cap（`ChatView.tsx:125`）+ `rowid < cursor` 分页（`db.ts:3755`）+ 虚拟化。annovibe 若直接用 pi 的 jsonl entry 树，可等价改成「entry index 窗口 + 按 entry 序分页」，只需保证每页首条 id 稳定即可复用 `shouldAutoScrollOnGrowth` 的 append/prepend 判别。
2. **纯逻辑抽出 + 源码钉单测**：`message-list-virtual.ts` + `message-list-virtual.test.ts`。这是唯一能在 headless 下验证虚拟化语义的方式，annovibe 抄这套测试结构收益很高。
3. **流式 emit 合并而不是逐 delta setState**：100ms 定时器 + `dirty` 标志 + 终态强制 flush（`stream-session-manager.ts:460-485`）。比 rAF 更简单，且天然跨过 React 18 批处理边界；对 pi SDK 的 delta 事件流同样适用。
4. **传输层只剥重负载（base64），渲染层做截断**：`stripFileData` 思路 + `tool-actions-group.tsx:100-117` 的「运行中 5 行 / 完成 20 行 / 140px 容器」。annovibe 若工具输出会进 payload，建议把这一步**前移到 API**（CodePilot 做在渲染层，payload 仍然巨大——这是它没做好的地方）。
5. **代码高亮 Worker + LRU 200 + 共享 plugin 防重复 cache**（`code-block.tsx:154-231`）。annovibe 同栈（Next + React + shiki）可直接照搬，注意 `@streamdown/code` 默认 plugin 自带无界 Map 的教训（`:219-231` 注释）。
6. **thinking / reasoning 默认折叠 + 流式结束 1s 自动收起**（`reasoning.tsx:82-84`），以及 tool 组「流式默认展开、历史默认收起」（`tool-actions-group.tsx:384-385`）。
7. **压缩边界用单调 rowid/序号，别用时间戳**（`chat/route.ts:735-745` 的注释是血泪证据）。pi 的 jsonl entry 有天然序号/uuid，做 compaction boundary 更简单。
8. **压缩三件套分层**：预算裁剪（兜底）→ 分层 microcompact（按距末尾的轮数分档 5000/1000 字符）→ LLM 摘要（80% 阈值 + 0.5 窗口 keep + 3 次失败熔断）。annovibe 的 pi SDK in-process 场景更该用「预算 + microcompact」，LLM 摘要可作为可选。
9. **回退锚点 `scrollToIndex(index,{align:'start'})` + 记录旧首条 id**（`MessageList.tsx:444-455`），比 `scrollHeight` 差值法更适应虚拟化的动态行高。
10. **首屏 `initial="instant"`**（`conversation.tsx:24-25`）：进历史长会话别播滚动动画，一行改动、体验差别巨大。

---

## 不适用/不要照搬的点

1. **`claude-session-parser.ts` 的 `readFileSync` + `split('\n')` 绝对不能照搬**。它是「一次性 CLI 导入」路径，50MB 上限 + 峰值 2× 内存（原文 + lines + 每行 JSON.parse）。annovibe 若以 jsonl 为**主存储**，必须 `readline`/`createReadStream` 逐行、只取尾部 N 条、并按 mtime+size 缓存解析结果。
2. **`listClaudeSessions()` 的「每个文件全量解析只为拿 title/preview」**（`:164,231`）是明确的性能反模式（无缓存、无 stat 短路、无并发上限）。annovibe 若要做会话列表，请用「stat → 缓存键 → 只读头尾各几行」。
3. **`MAX_FILE_SIZE = 50MB` 的静默跳过**（`:219-221` 仅 warn 后返回 `null`，UI 上表现为会话「消失」）。降级要有用户可见提示，不能 silent skip。
4. **300 行硬顶 + 裁尾带来的状态机复杂度不划算**：`tailTrimmedRef` + `reconcileWithDb` + `cappedSetMessages` + `isStreaming` 门控（`ChatView.tsx:169-256,1186-1191,845-847`）互相纠缠，是该设计的最大技术债（`docs/research/stability-fluency-runtime-audit-2026-07-04.md:97` 已点名 `reconcileWithDb` 与注释不符、会抹掉 `temp-*` 乐观消息）。annovibe 若一开始就做**双向分页 + 虚拟化**（不裁窗口），可整块跳过这套状态机。
5. **rewind / 分支依赖 SDK 与文件快照**（`chat/rewind/route.ts:9-30`）：`conversation.rewindFiles()` + `sdk_session_id` resume 是 Claude Agent SDK 的专属能力，pi SDK in-process 没有等价物；annovibe 需要自己在 entry 树上实现分支切换（这恰好是 pi jsonl 的强项，CodePilot 完全没有）。
6. **会话锁 `acquireSessionLock/isLockOwner` + 「单写者」模型**（`db.ts` / `chat-collect-stream-response.ts:78-87`）是为「多客户端 + 后台 turn + IM Bridge 并发」设计的。in-process、单用户的 annovibe 不需要这一层，照搬只会增加失败路径（CodePilot 为此付了 stop/watchdog/续租上限 `AUTO_TRIGGER_MAX_RENEWALS=30` 的复杂度）。
7. **`<!--files:-->` HTML 注释里塞 base64 再在 API 侧 strip 的格式**（`messages/route.ts:6-19`）是历史包袱，新项目不该有 base64 进消息正文的路径。
8. **`getAllSessions()` 无分页**（`db.ts:2131-2141`）：annovibe 会话数上量后会成为新瓶颈，别复制。
9. **`pruneOldToolResultsByBudget` 那种「写了但没接线」的模块**（`context-pruner.ts:128-138`）：同一能力两套实现 + 一份永不执行的代码，是纯粹的理解成本。要么接线要么删。
10. **`@tanstack/react-virtual` + `use-stick-to-bottom` + `scrollMargin` 的耦合**（`MessageList.tsx:424-437` 用 `offsetTop` 手工算 scrollMargin，并把 load-more 按钮/streaming 气泡放在虚拟列表外当兄弟节点）：这套 workaround 依赖 `use-stick-to-bottom` 的 DOM 结构。annovibe 若无该库，用 virtualizer 原生 `scrollPaddingStart`/`anchorTo:'end'`（见 `docs/research/competitor-chat-scroll-perf-2026-07-04.md` 中 OpenCode 的做法）更干净。
11. **`MESSAGE_ROW_ESTIMATE=220` 静态估值 + `overscan: 6`**：Chat 行高方差极大（一行文字 vs 数百行代码块），annovibe 若一开始就不裁窗口，应配 `takeSnapshot`/`initialMeasurementsCache`（CodePilot 未实现，见竞品文档）来避免长会话二次进入时的抖动。
