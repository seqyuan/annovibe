## 目标仓库与版本

**仓库**：`/Volumes/process/tmp/agents/ygncode-pi-web` — `@ygncode/pi-web` **0.0.1-beta.38**（`package.json:5`），git tag `v0.0.1-beta.38`，HEAD `4a77ea5`。

**技术栈与 annovibe 完全不同**：Go HTTP 服务端（`internal/`）+ **Svelte 5 (runes)** SPA 前端（`web/`），Vite 构建。不是 Next.js，也没有 in-process pi SDK——会话内容由 `pi --mode rpc` 子进程（`internal/rpc/worker.go`）写入 JSONL，pi-web 只读文件。

**与上游 agegr/pi-web 的关系**：仓库内**未发现任何** `agegr` 字样或上游 merge 记录；`git shortlog` 仅 7 位作者（`setkyar` 482 commits 等），所有 merge 均指向 `github.com/ygncode/pi-web`。因此无法离线确认"哪些与上游一致"；下文将大 session 相关提交按本仓库历史标注（PR #52/#54 等），并对可验证的**本地新增**部分（`a91fae6 perf:`、`c69e5e4` 分页、`7b020ca` 流式扫描、`90d9106` context 指示器）单独标明。

---

## 会话加载与传输

**磁盘读取：流式逐行，不全量 readFileSync**
- 全部 5 处解析入口统一用 `bufio.Scanner` + `scanner.Buffer(64KB, 256MB)`（`internal/sessions/session.go:18-22`, `:219`, `:369`, `:495`, `:751`, `:913`）。
- 注释明确意图：单行可能是超大 tool result / 粘贴块，起始 64KB 增长到 256MB 上限；cap 用于防御病理长行（`session.go:17-22`）。
- `ParseSummary` 只累加索引所需字段，逐行丢弃、不保留会话体（`session.go:201-204` 注释）。`ParseFile` 单遍同时产出 summary + entries，避免"ParseSummary 后再 ReadFile"的二次读（`session.go:476-479`）。
- `loadEntriesFromFile` 曾经是 `os.ReadFile + strings.Split`，已改为同款 bounded scanner（commit `7b020ca`，"stream loadEntriesFromFile via bounded scanner"）→ `session.go:360-380`。
- 回归测试覆盖 >4MB 单行 tool result（`internal/sessions/session_test.go:544-545`；commit `0154d3d` PR #54）。

**索引层缓存：mtime 命中**
- `Cache.LoadAll`：`os.ReadDir` 两段遍历 → 收集 modTime → 锁内判定需要重解析的文件 → 锁外并发解析（上限 32 goroutine）→ 锁内写回（`internal/sessions/cache.go:53-183`，并发上限见 `:128`）。消失的文件从 `entries`/`pathIndex` 驱逐（`cache.go:105-111`）。
- `Cache.Resolve` 按 `os.Stat` modTime 命中整会话缓存（`cache.go:231-247`）；`pathIndex` 提供 O(1) 文件名查找（`cache.go:186-192`）。

**无单文件大小上限、无服务端 offset/limit 的自动分页**
- 全仓库**未发现** session 文件字节大小上限（`MaxBytes` 只用于 chat 请求体：`internal/chat/request.go:11-12`，32MB 请求 / 10MB 图片）。
- `/api/session` **默认仍然返回全量 entries**；只有显式带 `from`+`count` 或 `paginate=1` 才窗口化（`internal/server/handlers.go:247-269`）。
- 会话**列表**（不是会话内容）有分页：`/api/sessions?offset&limit`（`handlers.go:190`, `:217-234`）；`/api/projects` 20 条一页（`internal/server/projects.go:278`）。

**大会话尾部窗口（本仓库新增，PR #52）**
- 阈值 `LargeSessionThreshold = 1500` entries，尾部保留 `LargeSessionTailEntries = 1000`，均可由环境变量覆盖（`internal/ui/session_page.go:33-47`）。
- 首次渲染只嵌入尾部窗口 + `{total, from, truncated}`（`internal/ui/session_page.go:74-100`；`internal/server/handlers.go:277-287` 同一逻辑，供 `?paginate=1` 与 SPA bootstrap 使用）。
- 提交说明的背景：7000+ 消息 / 40+MB 会话会生成 60+MB HTML（`c69e5e4` commit message），因此分页而非压缩。
- 首屏 payload 走 base64 内嵌 `<script id="pi-session-bootstrap">`，避免首屏再打一次 `/api/session`（`internal/ui/spa_page.go:33-42`；`web/src/routes/session-page-data.js:132-141`）。
- 前端"Load earlier"每次往回取 500 条并 prepend（`web/src/components/session/LoadEarlier.svelte:4`, `:26-41`），仅 live 挂载（`web/src/components/session/SessionShell.svelte:218`）。

**压缩**
- 仅静态 JS/资源在启动时预 gzip（`internal/frontend/assets.go:96-168`）；**HTML 文档与 session JSON 响应未发现 gzip/压缩**——这正是必须靠"截断"而非"压缩"解决 60MB 页面的原因。
- 未发现 SSE delta-only 投影：`chat-preview` 每次推送**全量累计文本**（`internal/rpc/stream.go:22-27`, `:41`；`StreamPreview{Content: a.content}`）。

---

## 前端渲染

**无虚拟滚动**
- `grep` react-window / virtua / tanstack-virtual / 自研 windowing：**未发现**。
- 消息列表是朴素 keyed `{#each}`：`{#each model.activePath as entry (entry.id)}<SessionEntry .../>{/each}`（`web/src/components/session/SessionContent.svelte:25-27`）。仅渲染 root→leaf 的 active path，长度受分支深度限制，不随全量 entry 数线性增长（`web/src/session/data/session-data.svelte.js:82-84`）。
- 侧边树 `{#each model.filteredNodes}` 全量渲染，同样无虚拟滚动（`web/src/components/session/SessionTreeNodes.svelte:6-7`）。

**逐条 memo**
- 未发现显式 memo/`$derived` 包裹的单条消息；依赖 Svelte 5 组件级细粒度更新（每个 entry 一个 `SessionEntry` 组件实例）。
- **markdown 无缓存**：`safeMarkedParse(text, { marked }) { return marked.parse(text); }`（`web/src/session/render/markdown.js:96-98`），每条消息每次渲染重新 parse。

**长 tool 输出：折叠 + 但全量进 DOM**
- 默认只显示 `maxLines`（bash 5 / read 10 / 默认 10 / 20）预览（`web/src/components/session/ToolCall.svelte:60`, `:84`, `:104`, `:143`, `:161`, `:165`），点击 `.tool-output.expandable` 切换 expanded（`web/src/components/session/ToolOutput.svelte:6-10`）。
- **但**：`splitOutputLines` 对**整个** text 做 `replaceTabs + split('\n')`（`web/src/session/render/entry-format.js:70-74`），且 `.output-full` 把**所有行**都渲染进 DOM（逐行 `<div>` 或整段 `<code>`），靠 CSS 隐藏（`ToolOutput.svelte:22-56`）。几十 MB tool result 会同时产生完整数组 + 完整 DOM 节点。这是本仓库未解决的最大渲染热点。

**代码高亮懒加载（本仓库 perf 提交 `a91fae6`）**
- 首屏输出 `<code class="hljs" data-highlight-pending>` 纯文本，渲染后 `import('highlight.js')` 再批量上色（`web/src/session/lazy-highlight.js:6-21`；`markdown.js:74-84`）。
- Vite 把 hljs 拆成独立 chunk（`web/vite.config.js:21-22`），并明确注释**不要**把 `@pierre/diffs`/shiki 强行合块（否则 ~10MB blob 卡住 diff 弹窗，`vite.config.js:23-28`）。
- `afterRender` 每次重渲染都对**整个** `#messages` 容器重跑 `querySelectorAll` 式的 toggle 状态回填 + 全量 lazy highlight（`web/src/session/session-content-runtime.js:107-112`；`web/src/session/ui/toggle-state.js:88-109`）。P 级 DOM 查询随消息数线性增长。

**图片**
- 内联 base64 `data:` URL 直接 `<img>`（`web/src/components/session/SessionEntry.svelte:62-68`，`ToolCall.svelte:73-79`）。**未发现** `loading="lazy"` 或图片懒加载。

**滚动锚点 / 自动滚底**
- `isAtBottom` 阈值 80px，区分 window scroll 与 `#content` 容器（桌面/移动）（`web/src/session/live/live-scroll.js:6-38`）。
- `createFollowScrollController`：用户上滚即停止跟随、显示悬浮"回到底部"按钮 + pending 计数；发送消息后有 30s 的强制跟随窗口（`web/src/session/live/live-follow.js:14-80`；`LiveReload.svelte:104` `extendPreviewFollow(30000)`）。
- Load earlier 之后按 anchor entry 恢复滚动位置（`LoadEarlier.svelte:33`）。
- **未发现** minimap。

---

## 流式更新

- **delta 合并在服务端做**：`streamPreviewAccumulator` 累加 `text_delta`，每个事件把**全量 content** 广播成 `chat-preview` SSE（`internal/rpc/stream.go:21-56`；`internal/server/server.go:466-479` `BroadcastChatPreview`）。不是 delta-only。
- **无 rAF / 时间片 / 批量节流**：`renderChatPreview` 直接对每个事件执行 `renderMarkdown(payload.content)` + `innerHTML`（`web/src/session/live/chat-preview.js:266`，`LiveReload.svelte:122-131`）。流式期间 markdown 解析量是 O(n²)。
- rAF 只用于新增条目高亮（`LiveReload.svelte:70-76`）与跟随按钮显隐（`live-scroll.js:88-91`），与内容更新无关。
- SSE 客户端缓冲：`ch chan string` 容量 **16**，满则丢弃；同名事件（`reload`/`new-session`）在 pending 时**合并去重**（`internal/server/server.go:410-420`, `:427-437`, `:468-486`），注释明确"keyless 事件丢包靠重连快照自愈"（`server.go:485-486`）。这是**重放缓冲上限**的实际体现（无重放日志，只有 coalescing + 丢弃）。
- 流式期间避免整表重渲染：`LiveReload` 只把新 id 交给 `highlightNewEntries`，DOM 由 Svelte model 驱动（`web/src/session/live/live-events.js:36-79`，`LiveReload.svelte:160-176`）。
- 本仓库专门修过"流式中 context 百分比闪 0%"：`collectContextUsage` 跳过 usage 全 0 的半成品 assistant 消息 + 用上一次快照兜底（`web/src/components/session/chat/context-usage.js`，commit `90d9106`）。

---

## 树/分支与上下文

- 前端从 entries **在浏览器内**建树：`buildTree` 一次遍历建 `nodeMap` + 根集合，再按 `parentId` 挂父节点；重复 id 保留最后一次（`web/src/session/tree/session-tree.js:1-40`）。
- `stitchOrphanRoots` 把 fork/resume 产生的多个 `parentId:null` 段落串成一条链（`session-tree.js:44-68`），在 hydrate/reconcile 时都调用（`session-data.svelte.js:127`, `:176`）。
- 分支切换只重算局部：`activePath = $derived(getPath(currentLeafId, byId))` 只沿 parent 链走 `depth` 步（`session-tree.js:80-90`；`session-data.svelte.js:82`）。但 `tree`/`nodeMap`/`flatNodes`/`filteredNodes` 是 `$derived` 于 `entries`，**entries 一变就全量重建**（`session-data.svelte.js:74-86`）。
- `reconcile(entries)`：整数组 splice + 全量重建 byId/toolCallMap/labelMap + 全量 `buildTree`/`buildTreeNodeMap`（`session-data.svelte.js:173-190`）→ 每次 SSE reload 都是 O(n)。
- 服务端 fork/clone 走 `createBranchSessionFile`：全量扫描源文件建 `byID` map，再从 leaf 回溯父链，把路径 entries 重写进新文件（`internal/sessions/session.go:896-1010`）。
- **context 重建成本**：真正喂给模型的历史由 pi worker 负责，pi-web 不重建上下文（`AGENTS.md:44-45`：conversation entries 由 `pi --mode rpc` worker 产生）。

---

## 缓存与内存

| 缓存 | 位置 | 策略 | 上限 |
|---|---|---|---|
| 会话摘要 | `internal/sessions/cache.go:38-70` | modTime 命中 | 跟随磁盘文件集，文件消失即驱逐 |
| 完整解析会话 | `internal/sessions/cache.go:26`, `:246` | modTime 命中 | **无上限、无 LRU/TTL、无驱逐**（`LoadAll` 只清 `entries`/`pathIndex`） |
| 会话 prefetch | `web/src/routes/session-prefetch.js:10-20` | FIFO 驱逐最旧 | `MAX_ENTRIES = 16`，只存 Promise 不存 payload |
| 模型列表 | `internal/server/models_cache.go` | TTL + single-flight | 有 |
| @mention 文件遍历 | `internal/server/files.go:15-49` | TTL 5s | `defaultMaxEntries = 5000`（`internal/files/files.go:39-45`） |
| worker 进程 | `internal/workers/manager.go:98` | idle 10min 后 reap | 每 session 一个 worker |

- **Web Worker：未发现**。
- 切会话释放：`resetSessionRuntime()` 清 slot 句柄（`web/src/session/session-runtime.js:16-24`）；**服务端 `sessionCache` 不随切走释放**——看过的每个大会话的完整 `[]map[string]any` 都会常驻，直到进程重启。这是长时间运行下最明显的内存增长点。
- 可观测：`/metrics` 暴露 `HeapAlloc` 等运行时指标（`internal/server/metrics.go:122-141`），`/debug/pprof` 可注册（`metrics.go:104`）。

---

## 上下文压缩

- pi-web **不实现** compaction：只**渲染/统计** pi 写入的 `compaction` / `branch_summary` entry（`web/src/components/session/SessionEntry.svelte:114-133`；`web/src/session/render/session-stats.js:50-54`；树内标签 `session-format.js:130-133`）。
- 未发现 token 预算控制 / 历史裁剪 / summarization 逻辑（`grep compact|tokenBudget|maxTokens` 仅命中渲染与 `contextWindow` 展示）。
- 只有**展示层**的上下文占比：`getModelContextLimit` 从 `/api/models` 的 `contextWindow` 取分母（`web/src/components/session/chat/context-usage.js:1-30`, `:215-258`），并在 warning/danger 阈值变色。compact 后数值下降是预期行为（`90d9106` commit message "Non-zero regressions are left alone on purpose — compaction legitimately drops the context"）。

---

## 工程化与基准

**Benchmark（本仓库 perf 提交 `a91fae6` 引入）**
- `internal/sessions/bench_test.go`：`BenchmarkParseSummarySmall/Large`（10 / 200 消息）、`BenchmarkParseFileSmall/Large`、`BenchmarkLoadAll10/100` 与各自 `Cached` 变体、`BenchmarkResolveByID` / `ResolveByIDCached`、`BenchmarkSortSummaries100`（`:29-235`）。生成器 `generateLargeSessionContent`（`:12-27`）。
- `internal/server/bench_test.go`：`BenchmarkHandleIndexCold10/Warm10/Warm100`、`BenchmarkHandleSessionCold/Warm`（`:78-151`），用 `httptest` 直接打 handler。
- **注意**：最大只测到 200 条消息 / 100 个会话，没有覆盖真正的"几千条 / 几十 MB / 超大单条 tool result"场景；压力测试配置、CI 性能门禁**未发现**。

**测试**
- 分页行为 4 个 Go 用例（`internal/server/pagination_test.go:42`, `:81`, `:110`, `:141`）。
- 缓存 6 个用例（`internal/sessions/cache_test.go:10-142`，含 `TestSessionCacheEvictsRemovedFiles:68`）。
- SSE coalescing 用例（`internal/server/sse_coalesce_test.go:21-70`）。
- 前端：`SessionContent.test.js`、`LoadEarlier.test.js`、`session-data.svelte.test.js` 等。

**性能相关注释 / TODO**
- 大 session 截断常量与"小 session 零行为变化"承诺（`internal/ui/session_page.go:33-60`）。
- SSE 丢弃语义说明（`internal/server/server.go:480-486`）。
- Vite manualChunks 的 10MB blob 警告（`web/vite.config.js:23-28`）。
- `web/src/components/session/DiffModal.svelte:93-111` 有 `performance.now()` 分段耗时日志（仅 diff 面板，非会话渲染）。

---

## 关键代码证据

- `internal/sessions/session.go:21-22` — 扫描起始 64KB、上限 256MB，防守病理长行
- `internal/sessions/session.go:201-204` — `ParseSummary` 逐行丢弃，不保留会话体
- `internal/sessions/session.go:476-479` — `ParseFile` 单遍生成 summary+entries，消除二次读
- `internal/sessions/cache.go:128-140` — 锁外并发解析，并发上限 32
- `internal/sessions/cache.go:236-246` — 按 modTime 命中整会话缓存
- `internal/sessions/cache.go:26` + `:246` — `sessionCache` 无驱逐/无 LRU，切会话不释放
- `internal/ui/session_page.go:42-43` — 1500 / 1000 尾部窗口常量，环境变量可覆盖
- `internal/ui/session_page.go:74-100` — 超阈值只嵌入尾部 + `{total,from,truncated}`
- `internal/server/handlers.go:251-269` — `/api/session` 仅在显式 `from`+`count` 或 `paginate=1` 时窗口化
- `internal/server/handlers.go:217-234` — 会话列表 offset/limit 分页（缺省返回全集）
- `internal/server/server.go:418` — SSE 客户端 channel 容量 16
- `internal/server/server.go:427-437`, `:468-486` — reload/new-session 事件 pending 合并去重；keyless 事件满则丢弃、靠重连快照
- `internal/rpc/stream.go:22-27` — 预览累计全量文本，非 delta-only
- `internal/frontend/assets.go:96-168` — 仅静态资源/JS 预 gzip；session JSON 与 HTML 无压缩
- `internal/chat/request.go:11-12` — 32MB 请求体 / 10MB 图片上限（唯一显式字节上限）
- `internal/workers/manager.go:98` — worker idle 10min reap
- `web/src/components/session/SessionContent.svelte:25-27` — 朴素 keyed `{#each}`，无虚拟滚动
- `web/src/session/data/session-data.svelte.js:74-86` — tree/nodeMap/flatNodes/filteredNodes 全部派生自 entries
- `web/src/session/data/session-data.svelte.js:173-190` — `reconcile` 每次全量重建 lookups + 树
- `web/src/session/tree/session-tree.js:80-90` — `getPath` 仅沿 parent 链，分支切换 O(depth)
- `web/src/components/session/ToolCall.svelte:15-25` — 每个 tool call 线性扫全部 entries 找 result → 大 session O(n²)
- `web/src/session/render/entry-format.js:70-74` — `splitOutputLines` 对全量文本 split
- `web/src/components/session/ToolOutput.svelte:22-56` — 预览与全量同时进 DOM，靠 CSS 隐藏
- `web/src/session/render/markdown.js:96-98` — markdown 无缓存，每次都 parse
- `web/src/session/live/chat-preview.js:266` — 每个 delta 事件重渲染全量 markdown 并写 innerHTML（无节流）
- `web/src/session/live/live-events.js:27` — live reload 拉**全量** `/api/session`（不带 from/count），抹掉首屏截断收益
- `web/src/session/session-content-runtime.js:107-112` — 每次渲染全容器回填 toggle + 全量 lazy highlight
- `web/src/session/lazy-highlight.js:6-21` — highlight.js 动态 import 后批量上色
- `web/vite.config.js:21-28` — hljs 独立 chunk；禁止合并 diffs/shiki
- `web/src/routes/session-prefetch.js:10-20` — prefetch 缓存上限 16，只存 Promise
- `web/src/routes/SessionsPage.svelte:34`, `:86-105` — 会话列表 PAGE_SIZE 100 + loadMore
- `web/src/components/session/LoadEarlier.svelte:4`, `:26-41` — 每次回取 500 条并 prepend + reconcile
- `web/src/components/session/SessionEntry.svelte:62-68` — 图片 base64 直接 `<img>`，无 lazy
- `web/src/session/live/live-scroll.js:6-38` — 80px 到底判定，双滚动容器兼容
- `web/src/session/live/live-follow.js:14-80` — 跟随/暂停跟随 + 悬浮回底按钮
- `internal/server/bench_test.go:78-151` — handler 级 cold/warm benchmark
- `internal/sessions/bench_test.go:29-235` — parse/loadAll/resolve/sort benchmark（最大 200 消息）

---

## 与 annovibe（Next.js + pi SDK in-process agent）对比时可以借鉴的点

1. **服务端尾部窗口 + 显式 `{total, from, truncated}` 契约**（`handlers.go:277-287` + `session-data.js:70-79`）。Next.js 的 Route Handler 同样容易把整会话塞进 RSC payload / JSON；这套"默认尾部 N 条 + 客户端 Load earlier 往回取"的协议可以直接照搬到 API route + Server Component 首屏。
2. **扫描器的"起始小 buffer + 大上限"**（`session.go:21-22`）对 Node 侧同样适用：`readline` 逐行 + 单行上限，避免一次性 `readFileSync` 把 40MB 拉进 V8 heap。
3. **索引层 modTime 缓存 + O(1) 路径索引 + 锁外并发解析**（`cache.go:53-183`）。Next.js 用 `unstable_cache`/自建 Map 也应有 modTime(或 size) 失效键，否则每次列表页都重解析所有会话。
4. **SSE 事件合并去重 + 有界 channel + 丢弃靠快照自愈**（`server.go:427-437`, `485-486`）。对 in-process agent 的流式输出尤其重要，能防止慢客户端把服务端内存拖爆。
5. **代码高亮懒加载 + manualChunks 拆分**（`lazy-highlight.js`, `vite.config.js`）。Next.js 里对应 `next/dynamic` + 渲染后再高亮，能显著改善首屏。
6. **`from`/`count` 与 `paginate=1` 两套入口共享同一 `paginatedEntries` 函数**（`handlers.go:277`），保证 bootstrap、SPA 首载、prefetch 行为一致——这个"单一截断函数"的做法值得抄。
7. **prefetch 只缓存 Promise 不缓存 payload**（`session-prefetch.js:5-8`）避免 SPA 长时间运行积累陈旧大数据。

## 不适用/不要照搬的点

1. **整个服务端 `sessionCache` 无上限无 TTL**（`cache.go:26`）。in-process agent 场景下解析结果更大、更贵，必须有 LRU/TTL/字节预算，否则多会话切换必 OOM。
2. **live reload 无条件拉全量 `/api/session`**（`live-events.js:27`）。这是本仓库的明显缺陷：首次截断到 1000 条，第一次 SSE reload 就把全量拉回来，且 `reconcile` 不更新 `from/truncated`，load-earlier 状态与真实数据不一致。annovibe 应做成增量（`?from=<已加载末尾>&count=K`）或 SSE 直接携带新 entry。
3. **`chat-preview` 推全量文本 + 前端每 delta 全量 `marked.parse`**（`stream.go:22-27`, `chat-preview.js:266`）。应改为 delta-only 投影 + rAF/时间片合并 + 只渲染尾部 token。
4. **`ToolCall` 每个 tool call 线性扫全部 entries 找 result**（`ToolCall.svelte:15-25`）。应当像 `byId` 一样预建 `toolCallId → result` 索引（本仓库已有 `toolCallMap` 只索引 call 不索引 result）。
5. **tool 输出"预览 + 全量"同时进 DOM**（`ToolOutput.svelte:22-56`）+ `split('\n')` 全量切分。应做到展开时才切分/挂载，或对超长输出设硬上限并提示。
6. **无虚拟滚动**（`SessionContent.svelte:25`）。当前靠"只渲染 active path"掩盖了问题，但单条分支上万条时会直接崩；annovibe 里建议直接上虚拟列表。
7. **每次渲染全容器 `querySelectorAll` 回填 toggle 状态**（`session-content-runtime.js:107-112`）。在组件内用 reactive 状态表达折叠，而不是渲染后 DOM 回扫。
8. **HTML/session JSON 不做 HTTP 压缩，只压静态资源**（`assets.go`）。Next.js 默认有 gzip/brotli，但内嵌 base64 payload 前建议先评估"压缩 vs 截断"哪个更划算。
9. **share/export 快照复用同一截断但导出端无 Load earlier**（`internal/ui/export.go:43` 复用 `prepareSessionPageData`；`LoadEarlier` 只在 `SessionShell.svelte:218` live 路径挂载）。导出/分享大会话会静默丢掉前 1000 条以外的内容——annovibe 若做静态快照需要显式提示或分块。
