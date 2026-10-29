# 大会话后续审定稿

> 2026-10-29。综合 [方案 A](761f9c2c-bb11-4451-81d5-310d1d3017ea) 与 [方案 B](81dda00e-5ae2-45a0-8287-ea28e8249a8f)。
> 算法细节、测试形状以 `docs/superpowers/plans/2026-10-29-large-session-followup-plan-a.md` 为准。
> 本文与方案 A 冲突时，以本文为准。不要实现方案 B 的文件清单。

**Goal:** 冷打开带 `limit` 的大会话时，不再把超长 JSONL 行解析进堆；正在流式的那一条 Streamdown 只重解析最后两个 block。

**Architecture:** 从文件尾按块倒读到文件头。不超过 64KB 的行才 `JSON.parse`，更长的行只留行首 8KB 里的字段。骨架交给 pi 的 `buildContextEntries`，得到和全量 context 相同的 id 序列，再按字节把这一页的正文读出来。流式 markdown 用 streamdown 已导出的 `parseMarkdownIntoBlocks`，不自写 parser。

**Tech Stack:** 不新增依赖。不升版本，不改 `CHANGELOG.md`，不提交，不跑 `next build`。

---

## 决策

对照的是 0.8.147 落地后的代码和 `CHANGELOG.md` 顶部实测，不是横向对比文档第 3 节。

| 项 | 决定 | 理由 |
|---|---|---|
| 虚拟滚动 | **不做** | 首屏 1.8s、0 pageerror；行有 `content-visibility`；`MessageView` 已 memo；delta 已 40ms 合并。挂载目前没用 50 条窗口（见下），窗口接上之后 DOM 就是大约一页。虚拟列表会和 `messageRefs`、贴底滚动冲突。不加 `@tanstack/react-virtual`。 |
| turn 分组折叠 | **不做** | 工具输出已按 10 行 / 8k 折叠。没有「单个 user turn 把一页撑爆」的实测。折叠会挪走 Fork / Continue 所在行。 |
| 尾部反向读 | **做** | `limit`/`offset` 仍在全量 `buildSessionContext` 之后切片。缓存命中的 323ms→0 只省了第二次 `open`。挂载请求是 `?includeState`，不带 `limit`，50 条窗口没有进首屏。 |
| markdown 增量 | **缩小做** | 只处理正在流式、未过 10 万字符、走 Streamdown 的那一条。用 `parseMarkdownIntoBlocks`（`streamdown` 2.5.0 已导出）。 |
| 打开大 session 基准 | **做** | `scripts/bench-session-open.mjs` 只断言读盘字节和堆上保留的正文，不测浏览器 1.8s，不启动 Next。 |

重新评估虚拟滚动或 turn 折叠的条件：尾读落地后，生产构建里消息已在内存、单页脚本长任务仍超过 200ms，且对齐把单页撑过 200 条。那是另一份方案。

## 明确不做

- 不新增 npm 依赖，不做虚拟滚动，不做 turn 折叠。
- 不实现方案 B 的这些文件：`lib/entry-ids.ts`、`lib/context-window.ts`、`lib/jsonl-reverse.ts`、`lib/tail-session.ts`、`lib/session-open-budget.ts`、`lib/session-open-budget-fixture.ts`、`lib/page-labels.ts`、`lib/session-payload.ts` 及它们的测试。
- 不把 `entryIds` 改成 `${id}:extra:${index}`。一条会产生消息的 entry 仍然只 push 一个 id，哪怕 compaction 带 `systemMessage` 时 SDK 吐出两条消息。这是现有行为，这次不修。
- 不让 `totalMessages` 变成 `null`，不改 `MessageList` / `ChatWindow` / `session-message-cache` 去应付未知总数。
- 不改 `/context`、`/shadowed`、`/export`、`/media`、fork、`?treeView=full`。
- 不改 `readFileTail` / `readFileHead`、`lib/context-deferral.ts`、`lib/project-tree.ts`、`lib/render-limits.ts`、`areMessageViewPropsEqual`。
- `MessageList` 的行保持未 memo。
- 不把尾页或残缺树写入 `setCachedSessionContext`。
- 不自写 markdown parser，不在流式结束后留着切分结果。

## 对方案 A 的收紧

1. **生产路径不要提前停扫。** `readSessionSkeleton` 必须读到文件头（`reachedStart === true`），这样 thinkingLevel、model、`totalMessages` 和分支树与全量解析一致。方案 A 的 `skeletonSuffixIsEnough` 可以留作纯函数单测，说明「只停在 compaction 会把 thinkingLevel 读成 off」，但 `readSessionSkeleton` 不得调用它来停止。线性大会话允许 `bytesRead === fileSize`。预算打在 `bodyBytesParsed` 和 `maxRetainedBytes` 上：超长行正文不进 `JSON.parse`，内存里没有整行。
2. **超长行前缀缺字段就放弃尾读，不要整行解析。** 行长超过 64KB，且 8KB 前缀里缺 `id` / `type`，或 message 缺 `role`，或 compaction 缺 `firstKeptEntryId`：不要 `pread` 整行。`resolveSessionTailPage` 返回 `source: "fallback"`。路由改走今天的 `SessionManager.open`。夹具里的超长行必须把这些字段放在 `content` 前面，这样基准走尾读而不是兜底。
3. **页对齐有硬顶。** `ALIGN_MAX_EXTRA = 40`，`CONTEXT_PAGE_HARD_CAP = 200`。`end` 不动。`start` 先按 `limit` 取值，再向更老的方向走：若起点是 `toolResult`，在硬顶内并入发出该 toolCall 的 assistant；若起点不是 `user`，最多再往前 40 条、且整页不超过 200，去找 `user`（含 compaction 摘要）。找不到就停在硬顶上，不要为了一个 300 条的 turn 返回整段历史。`hasMore = start > 0`。不要再用 `offset + limit < total`。下一页的 `offset` 是客户端已经拿到的条数。
4. **树用现有 `buildTree`。** 尾部模块返回本文件全部骨架对应的 entry 浅拷贝（`{ ...entry }`，有 `message` 时再浅拷贝 `message`）。路由调用已有的 `buildTree`，再 `projectTreeForResponse`。不要把这棵树写进全量缓存。`tree[i].entry` 不得是骨架缓存里的那个对象。因为扫描到文件头，这棵树是完整的。
5. **挂载必须带上已有的 50 条窗口。** `loadSession(id, true, true, true)` 的 URL 改为 `?includeState&limit=50&offset=0&deferThinking=1&deferMedia=1`。`includeState` 仍然附加 `agentState`，消息仍是尾页。删掉 `backgroundPreloadAll` 及其 1.5 秒调用，否则窗口会被后台拉完。Load earlier 之后的 15 秒刷新不准把已加载条数打回 50。只因为对齐而略长于 50 的第一页不算「已经 Load earlier」。
6. **全量缓存命中时尾页不读盘。** `cachedFull` 存在就按同一把 `sliceAlignedPage` 切片，`bytesRead = 0`，并且不要改缓存里的消息对象。

## 文件

| 文件 | 责任 |
|---|---|
| `lib/session-tail.ts` | 倒读、超长行骨架、页对齐、本页正文、投影。只 import `node:fs` 和 `@earendil-works/pi-coding-agent`。 |
| `lib/session-tail.test.mjs` | 半行、空文件、超长行不进堆、缺字段则 fallback、页硬顶、页相接、thinkingLevel 与全量一致、缓存对象不被改写。 |
| `lib/session-load-url.ts` | 请求分类、挂载 URL、刷新是否保留已加载窗口。无 value import。 |
| `lib/session-load-url.test.mjs` | 协议锁：没有 `?tail=`；`includeState` + `limit` 仍是 tail。 |
| `lib/markdown-prefix.ts` | `parseMarkdownIntoBlocks` 冻结前缀。只 import `streamdown`。 |
| `lib/markdown-prefix.test.mjs` | 拼接守恒、未闭合 fence、流式追加不改前缀、超过 10 万不拆、流式结束是 single。 |
| `lib/session-reader.ts` | `buildSessionContext` 的消息投影改走 `projectProducingMessages`，避免两套 compaction 文案。 |
| `app/api/sessions/[id]/route.ts` | `kind === "tail"` 且结果不是 fallback 时不 `setCachedSessionContext`、不 `SessionManager.open`。fallback / full / raw-tree 保持现有全量路径。 |
| `hooks/useAgentSession.ts` | 挂载 URL、删除后台拉全量、刷新不截断。 |
| `components/MarkdownRenderer.tsx` | 仅 streamdown 且正在流式时拆前缀。流结束恢复单个 Streamdown。 |
| `scripts/bench-session-open.mjs` | tmp 夹具上的字节预算。 |
| `package.json` | 只加 `bench:session-open`。不改 version。 |
| 本文档与横向对比文档第 8 节 | 补一句审定结果。 |

## 验收

```bash
node --experimental-strip-types --test lib/session-tail.test.mjs lib/session-load-url.test.mjs lib/markdown-prefix.test.mjs
npm test
node_modules/.bin/tsc --noEmit
node scripts/bench-session-open.mjs
```

基准必须失败于：超长行被 `JSON.parse`，或 `maxRetainedBytes` 超过一块加 8KB 前缀。不要把 1.8 秒或 761KB 写成计时阈值。761KB 是投影后的响应体积，不是这个脚本的对象。

已按此实现。

## As shipped (post-review deltas)

The implementation diverged from two “明确不做” lines above on purpose after review;
treat this section + `AGENTS.md` as the live rules:

- Compaction extras **do** use `${entryId}:extra:${n}` so `entryIds[i]` stays 1:1 with
  `messages[i]`. Fork/Continue strip via `realEntryId()`.
- Client merge is `replace` / `keep-append` (`decideSessionLoadMerge`); past the 200 hard
  cap, `replaceFetchLimit` returns `200` (never a full-context fetch). `loadedEarlier` is
  an explicit cache field — alignment past 50 alone does not set it.
- `/context` still loads the full leaf (and resets the window). Tail paging did not change
  `/media` / `/shadowed` / `/export` / fork / `?treeView=full` semantics; entries LRU
  (`lib/session-entries-cache.ts`) avoids re-parsing for media hits.
