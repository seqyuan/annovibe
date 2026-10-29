# 大 session 处理：四仓库横向对比

> 日期：2026-10-28 · 方法：4 个只读子代理并行扫描各仓库，证据均为 `路径:行号`（详见
> `docs/plans/2026-10-28-large-session-reports/`）
>
> 被测对象：
> | 仓库 | 版本 | 形态 |
> |---|---|---|
> | `/Volumes/process/tmp/agents/pi-web` | `@agegr/pi-web` 0.8.9 | Next.js + in-process pi SDK（AnnoVibe 的上游） |
> | `/Volumes/process/tmp/agents/deepseek-harness` | `0.2.1-rc.2` | pnpm monorepo，Host/Client 分进程 + WS，事件日志 + projection |
> | `/Volumes/process/tmp/agents/ygncode-pi-web` | `0.0.1-beta.38` | Go 服务端 + Svelte 5 SPA（不是 Next.js） |
> | `/Volumes/process/tmp/agents/CodePilot` | 0.67.17 | Electron + Next.js + SQLite + Claude Agent SDK |
>
> 关注点刻意收窄到「**几百~几千条消息 / 几十 MB 会话文件 / 超长工具输出**」。

---

## 1. 一句话结论

- **pi-web**：服务端毫无增量读取（全量 `getEntries()`、无分页、thinking 懒加载也要重解析），它把全部力气花在**渲染层降级**：尾部 50 条窗口 + `MAX_MARKDOWN_CHARS` 熔断 + tool result 默认不挂载 + 流式关高亮 + 逐条 memo。
- **deepseek-harness**：唯一做到**存储/传输/渲染全链路**的：消息+turn 对齐反向分页、delta 打包成紧凑 record、3 帧 rAF 合并、markdown 冻结前缀只重解析尾部、projection checkpoint + 尾部 replay，且**每一项都有 CI 预算**（127k 事件 session、24 万 turn 浏览器基准）。
- **ygncode-pi-web**：**服务端尾部窗口契约**（1500/1000 常量 + `{total,from,truncated}`）最直接可抄；但 SSE 推全量文本、markdown 不缓存、tool 输出全量进 DOM，是反面教材。
- **CodePilot**：**游标分页 + 虚拟滚动 + 内存行窗口硬顶 + Worker 高亮**是最完整的浏览器侧答案；代价是 300 行窗口带来的一整套 `tailTrimmedRef/reconcileWithDb` 状态机。
- **AnnoVibe**：服务端已有投影缓存（仅列表）+ 消息级 offset 分页 + deferThinking/deferMedia，**但分页只是对已全量建好的 context 切片**，前端**完全没有 memo、虚拟滚动和流式节流**——因此大 session 的真实瓶颈在「一次 delta → 全列重渲 + 全量 markdown 重解析」。

---

## 2. 四仓库策略一览

| 维度 | pi-web | deepseek-harness | ygncode-pi-web | CodePilot |
|---|---|---|---|---|
| 打开会话读盘 | 全量 `getEntries()`（`lib/session-reader.ts:224`） | 全量 `fs.readFile` + 增量行扫描器（`generation.ts:262`、`format.ts:386`） | `bufio.Scanner` 64KB→256MB（`sessions/session.go:21`） | SQLite 游标分页（`db.ts:3744`） |
| 服务端分页契约 | 无 | 消息+turn 对齐反向分页（`history.ts:392`） | `from+count` / `paginate=1`（`handlers.go:247`） | `limit` 默认 30 上限 500（`messages/route.ts:36`） |
| 首屏窗口 | 无（前端只渲染尾部 50） | 500 条 / ≥50 消息+2 turn（`session.ts:54`） | 尾部 1000 条（≥1500 才触发）（`session_page.go:42`） | 30 条（`page.tsx:169`） |
| payload 裁剪 | deferThinking / deferMedia（`session-reader.ts:294,334`） | delta 打包紧凑 record（`assistant-stream.ts:22`） | 无（不压缩 HTML/JSON） | 只剥 base64（`messages/route.ts:6`） |
| DOM 策略 | 尾部窗口 + 分组折叠 + tool result 不挂载 + `MAX_MARKDOWN_CHARS` | 全量 map + turn 对齐页 + 分组 capped | 朴素 `{#each}`，无虚拟化 | **react-virtual + 300 行内存硬顶** |
| 流式节流 | 无（逐 delta dispatch） | 3×rAF 合并 + 按 node dirty 发布 | 无（每 delta 全量 markdown → innerHTML） | 100ms 合并 + 终态 flush |
| markdown | 超 100k 字符退化为纯文本；流式关高亮 | **冻结前缀，只重解析尾部 2 block** | 无缓存，每渲染全量 parse | Worker 高亮 + token LRU |
| 上下文压缩 | 全交 SDK | 0.8 阈值剪枝 → 8192/4096/1024 剪枝 → 摘要；超大结果 spill 到文件 | 不实现，只渲染 | 预算裁剪 → 分层 microcompact → LLM 摘要（3 次失败熔断） |
| 基准/门禁 | 无 | **有**（session-open 127k 事件、long-session-browser、fold 16ms 预算） | Go bench（最大只到 200 消息） | 无 bench，只有虚拟化「源码钉」单测 |

---

## 3. AnnoVibe 现状（实测证据）

### 3.1 服务端

- `app/api/sessions/[id]/route.ts:51-58`：cache miss 时 `SessionManager.open()` → `getEntries()` → `getTree()`，**整文件解析**；`limit/offset` 出现在 `:84-96`，作用对象是**已经构建好的 `context.messages`**，切完再 `slice`。
- 同文件 `:115` 又调一次 `SessionManager.open(filePath).getSessionName()` —— 一次请求最多**三次全量解析**（cached header 分支 + 名称）。
- `body.tree` 与 `body.context` 一起下发（`:155-168`），**tree 未做投影压缩**（pi-web 有 `lib/project-tree.ts:4` 深度 200 + 预览 40 字符）。
- 缓存：`lib/session-reader.ts:533-560` context LRU 16 条按 mtime；`lib/session-projection-cache.ts` 的持久投影只服务**列表**。
- 传输裁剪：`lib/context-deferral.ts` 已实现 deferThinking / deferMedia（与 pi-web 等价），**但 tool result 文本不截断**。

### 3.2 前端（真正的热点）

- `components/MessageList.tsx:181` `messages.map(...)` 内联；`components/MessageView.tsx:109` 是**普通函数组件，没有 `memo`**。
- `streamState` 是 `MessageList` 的 prop（`components/MessageList.tsx:26`），**每来一个 delta → ChatWindow 重渲 → MessageList 重渲 → 全部历史 MessageView 重渲**。
- `components/MarkdownRenderer.tsx` 每次渲染重跑 `preprocessImageGalleries` / `autolinkFileLineRefs` / markdown 解析（唯一的 `useMemo` 在 `:666`，只管插件表）。
- 工具输出：`components/TerminalOutput.tsx:76` 超过 20 行折叠，但 `text.split("\n")` 对全文执行；展开后**全量行进 DOM**（对比 pi-web `MessageView.tsx:1029` 的 `expanded && result` 根本不挂载）。
- 无虚拟滚动、无 turn/process 分组折叠（pi-web `ProcessDetailsGroup`、CodePilot `tool-actions-group`、deepseek `ChatGroupSeat capped` 均无对应物）。
- 流式：`lib/agent-event-wire.ts` 已做 delta-only 投影，`lib/streaming-message.ts` 逐 delta 字符串追加，**客户端无 rAF / 时间片合并**（全仓 `requestAnimationFrame` 只出现在滚动、输入框、侧栏动画里）。

### 3.3 已有且够用的部分

- deferThinking/deferMedia、SSE delta-only、`agent_settled`、compaction shadowed 展开接口、列表分页（`limit` 默认整表，`limit=50` + "Load more"）、投影缓存（列表冷读）。
- 因此**不需要**重新发明 pi-web 的 `deferThinking`/`deferMedia`（AnnoVibe 已有）或 deepseek 的 zstd 容器。

---

## 4. 差异排序：AnnoVibe 最缺什么

1. **渲染层没有隔离**：一次 delta 的成本 = O(消息数 × markdown 体量)。pi-web/CodePilot 都靠 `memo` 把成本压到「只有正在长的那条」；deepseek 进一步按 node dirty key 发布。
2. **分页是假分页**：offset 切片发生在全量 parse 之后，服务端成本与「有没有分页」无关。
3. **payload 里有两块可裁剪但没裁的**：完整 `tree`、超长 tool result 文本。
4. **没有「超长内容熔断」**：pi-web 的 100k 字符退纯文本这类一行级护栏完全没有。
5. **没有回归基准**：只有 `scripts/bench-sessions.mjs` 测列表，没有任何「打开 50MB session / 流式 500 条历史」的基准。

---

## 5. 可借鉴清单

成本：XS ≤ 30 行改动，S ≤ 0.5d，M 1–2d，L 3–5d。

### P0 —— 先做，改动小、直接消除热点

| # | 做法 | 来源 | 落点 | 成本 |
|---|---|---|---|---|
| 1 | **`MessageView` 加 `memo` + 自定义比较器**（只比 entryId、内容引用、toolResult 引用、`isStreaming`），并让 `toolResultsMap` 等保持 `useMemo` 稳定引用 | pi-web `components/MessageView.tsx:249`、`ChatWindow.tsx:395`；CodePilot `MessageItem.tsx:668` | `components/MessageView.tsx`、`MessageList.tsx` | S |
| 2 | **超长内容熔断**：单条消息字符数超阈值（建议 100k）→ 不跑 markdown，渲染纯文本 `<pre>` + 点击展开 | pi-web `MessageView.tsx:86-112` | `components/MarkdownRenderer.tsx` | XS |
| 3 | **tool result 展开才挂载**：折叠态只渲染前 N 行（预切分并缓存），展开才把全文进 DOM；`TerminalOutput` 的 `split` 用 `useMemo(content)` | pi-web `MessageView.tsx:1029`；CodePilot `tool-actions-group.tsx:100-117` | `TerminalOutput.tsx`、`ToolCallContent.tsx` | S |
| 4 | **流式 delta 合并**：客户端 30–60ms 合并一次 `message_update`，`message_end` / `agent_settled` 强制 flush | CodePilot `stream-session-manager.ts:460-485`；deepseek `assembly.ts:143` | `hooks/useAgentSession.ts` + `lib/streaming-message.ts` | M |
| 5 | 去掉 `route.ts:115` 的重复 `SessionManager.open()`（session name 从缓存 header/entries 推导） | — | `app/api/sessions/[id]/route.ts` | XS |

### P1 —— 结构性收益

| # | 做法 | 来源 | 落点 | 成本 |
|---|---|---|---|---|
| 6 | **tree 投影**：只保留 root / 分叉 / 叶子，深度上限 200，分支预览 40 字符 | pi-web `lib/project-tree.ts:4-76` | `lib/` 新增 + `[id]/route.ts` | S |
| 7 | **服务端尾部窗口契约**：`?tail=N` 返回 `{total, from, truncated}`，消息切口对齐到 turn / 工具配对边界 | ygncode `session_page.go:42-100`；deepseek `history.ts:392` | `[id]/route.ts` + `lib/session-reader.ts` | M |
| 8 | **尾部反向分块读**：按块从文件尾倒读、只解析最后 N 条 entry（配合 P1-7），避免 40MB 全量进 heap | ygncode `session.go:21`；CodePilot `home-isolation.ts:386`（只读头部的正确姿势） | `lib/session-reader.ts` | M |
| 9 | **turn / 中间过程分组折叠**：一个 user turn 内的 assistant+tool 折叠成一行，未展开不挂载 | pi-web `ChatWindow.tsx:244`；CodePilot `tool-actions-group.tsx` | `components/MessageList.tsx` | M |
| 10 | **markdown 增量渲染**：冻结已稳定的 block 前缀，只重解析尾部 2 个 block | deepseek `ui-primitives/src/markdown/incremental.ts:38` | `components/MarkdownRenderer.tsx` | M |
| 11 | **服务端 tool result 兜底截断**：超过阈值返回 `head + tail + {truncated, bytes}`，UI 给「查看完整输出」按钮（比 CodePilot 只在渲染层截断更彻底） | CodePilot `context-pruner` 思路 + pi-web `bash-output.ts:5` 的 5MB/413 模式 | `lib/context-deferral.ts` 扩展 | M |

### P2 —— 只有在 P0/P1 之后仍不够时

| # | 做法 | 来源 | 备注 |
|---|---|---|---|
| 12 | 虚拟滚动（`@tanstack/react-virtual`，动态测高 + `scrollPaddingStart`，避免 CodePilot 的 `scrollMargin` + `use-stick-to-bottom` 耦合） | CodePilot `MessageList.tsx:412-455` | 与 P1-9 分组折叠互斥/互补，先折叠后虚拟化 |
| 13 | turnOutline 投影做全量 minimap（每 turn 只存 50/120 字符预算） | deepseek `session-turn-outline/src/projection.ts:27` | AnnoVibe 的 `ChatMinimap` 目前按 DOM 测量，千轮时 hover 全量 tooltip 是隐患 |
| 14 | 打开大 session 的基准 + CI 预算（`bench:session-open`，冷/热、50MB fixture、流式期间帧时间） | deepseek `benchmarks/session-open`、`long-session-browser` | 现有 `scripts/bench-sessions.mjs` 只覆盖列表 |
| 15 | 分层工具输出治理：UI 折叠 → 上下文 microcompact（5000/1000 字符，>30 轮）→ spill 到文件 | CodePilot `message-normalizer.ts:14-18`；deepseek `spill/spill-local` | spill 依赖 pi 侧能力，先做前两层 |

---

## 6. 明确不要照搬

- **pi-web 的「每次请求全量重解析」**（`lib/session-reader.ts:224`、thinking 懒加载路由 `:25`）：AnnoVibe 已有 mtime 缓存，别再退化。
- **pi-web 的「每回合 `agent_settled` 整包重拉」**（`hooks/useAgentSession.ts:1074`）：大 session 下等于每轮重新序列化全部历史。
- **deepseek 的 zstd 帧容器 + 私有 decoder**：为多 GB 日志设计，几十 MB 级别用「分页 + 反向读」即可。
- **deepseek 的「fork = 前缀物理复制」**：pi 的 `parentId` 树天然共享前缀，不要退回复制。
- **CodePilot 的 300 行内存硬顶 + `tailTrimmedRef`/`reconcileWithDb`**：三者互相纠缠，作者自己的审计文档已点名这是技术债；AnnoVibe 应走「双向分页 + 折叠 + 虚拟化」而不是裁窗口。
- **ygncode 的 SSE 全量文本 + 每 delta 全量 markdown → `innerHTML`**：O(n²) 反面教材。
- **CodePilot 只在渲染层截断 tool_result**：payload 仍然巨大，裁剪必须前移到 API。

---

## 7. 建议的落地顺序

1. P0-1 / P0-2 / P0-3（同一批改 `MessageView` 渲染路径，一次回归 `npm run smoke:ui`）
2. P0-4（流式合并，独立改动，可单独回归）
3. P1-6（tree 投影）+ P0-5（顺手去掉重复解析）——同一文件，一起发
4. P1-7 / P1-8（尾部窗口 + 反向读）：需要先补一个「打开大 session」的基准，否则无法验收
5. P1-9 / P1-10 / P1-11 → 再看 P2

---

## 附录：各仓库完整证据

- `docs/plans/2026-10-28-large-session-reports/pi-web.md`
- `docs/plans/2026-10-28-large-session-reports/deepseek-harness.md`
- `docs/plans/2026-10-28-large-session-reports/ygncode-pi-web.md`
- `docs/plans/2026-10-28-large-session-reports/CodePilot.md`

相关既有文档：`docs/session-scale.md`（列表分页 + 基准）、`docs/session-architecture-upgrade-plan.md`（与 deepseek 的会话架构对比，2026-08-17 基线）。

---

## 8. 实施记录（2026-10-28）

按本文件的 P0 全部 + P1-6 落地（P1-7~P1-11、P2 未做）。改动 18 个文件 + 7 个新模块/测试，
`tsc --noEmit` / `npm test`（249 例，+49）/ `npm run lint` 全绿。

| 项 | 落点 | 实测 |
|---|---|---|
| 渲染隔离 | `components/MessageView.tsx`（`memo` + 白名单比较器 + `toolResults` 按 toolCallId 定向比较） | 历史消息在流式期间不再重渲 |
| 对象身份复用 | `lib/message-identity.ts` + `useAgentSession` 两处 `setMessages` | 每轮 reload 只换新 1–3 条，顺带去掉每轮的 `JSON.stringify` 比较 |
| 流式合并 | `lib/stream-delta-batcher.ts` + `hooks/useAgentSession.ts`（40ms 尾部合并，I1/I2 flush） | 重渲次数 ~100/s → ≤25/s；300 轮随机 delta 序列 fuzz 与逐条 dispatch 等价 |
| 长内容熔断 | `lib/render-limits.ts` + `components/LongContentPlainText.tsx`（100k 字符） | 超限消息不再进入 markdown/Shiki/mermaid 管线 |
| 工具输出 | `components/TerminalOutput.tsx`（折叠 10 行/8k 字符、展开 200k 分块、ANSI 上限） | 折叠态不再把整份日志放进 box tree，也不再 `split("\n")` 全文 |
| 树投影 | `lib/project-tree.ts` + `route.ts` + `BranchNavigator.tsx` | 53,383,474 B → 7,096 B（608 entry，投影 1 ms）；5000+ entry 的 `JSON.stringify` 溢出被消除 |
| 重复解析 | `lib/session-name.ts`；`/context`、`/shadowed` 复用 `cached.entries` | 缓存命中的 GET 从 1 次全量解析（~323 ms / 51 MB）降到 0 次 |
| 请求瘦身 | `?infoOnly=1` 早退、`treeProjected`、`Cache-Control: no-store` | 两条会话恢复路径从 ~54 MB 降到 ~1 KB |

验证缺口：`npm run smoke:ui` 与浏览器手测未跑（`next build` 在 dev 期间禁止），
按本文件 §5 的 P0 验收点留待有生产构建时复核；分支面板 `+N` 的等价性由
`lib/project-tree.test.mjs` 断言（1001 节点线性链 → `compressedEntryIds.length + 1 === 1000`）。

### 2026-10-29 审定

做了尾读和流式 markdown 前缀。虚拟滚动和 turn 折叠按实测不做。审核补了一处：
compaction 的展开信息跟每一页走，不要求摘要已经出现在当前窗口里。详见
`docs/superpowers/plans/2026-10-29-large-session-followup-approved.md`。
