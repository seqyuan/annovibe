# 大会话后续（尾部读、增量 markdown、渲染窗口）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改 `?limit=&offset=` 协议、不新增依赖的前提下，让大会话首屏只解析文件尾部的 context 窗口，并让正在流式的那一条 markdown 只重解析未稳定的尾部。

**Architecture:** 磁盘上的尾页由 `loadSessionPage()` 从文件末尾按块倒读完整 JSONL 行，沿 `parentId` 接到叶子，再交给现有的 `buildSessionContext()`；得到的是叶子路径的后缀，不是「最后 N 行原文」。切口由 `alignContextWindow()` 在这一份 messages/entryIds 上对齐。流式 markdown 不换 parser：纯函数把已闭合的 block 前缀切出来，每个前缀用 memo 住的 `Streamdown`（`mode="static"`）渲染，只有尾部用 `mode="streaming"`；流式结束后整段再走一次 static，和今天的单次解析一致。

**Tech Stack:** 不新增 npm 依赖。测试用 Node 内置 `node:test` + `node --experimental-strip-types`。基准只跑纯函数和读盘，不跑 `next build`、不跑无头浏览器。

---

## 不可破坏的不变量

1. **协议不变。** 客户端继续请求 `GET /api/sessions/[id]?limit=&offset=&deferThinking=1&deferMedia=1`（`hooks/useAgentSession.ts` 的首屏 `limit=50&offset=0`、Load earlier 的 `offset=loadedMessagesCount`、后台预载的 `limit=100`）。不要新增 `?tail=`，不要第二套游标。下一页的 `offset` 是已经从尾部载入的消息条数，不是 `limit * 页号`。
2. **`entryIds[i]` 对应 `messages[i]`。** 分页切片用同一个 `[start, end)`。compaction 若吐出 system + summary 两条，summary 保留真实 entry id，多出来的那条用 `${id}:extra:${index}`，避免 React key 重复，也避免 summary 后面的 Fork / Continue 整表错位。
3. **切口不拆工具对，也不在硬上限内把 user turn 从中间切开。** `role === "user"`（含 compaction summary 被收成的 user）是 turn 边界。`toolResult` 必须和发出它的 assistant 落在同一页。页与页首尾相接：后一页的 `end` 等于前一页的 `start`，不重叠、不留洞。
4. **短于一页的会话与现在一致。** `offset === 0` 且可见消息数 `<= limit` 时，响应里是全部可见消息，`hasMore === false`，一次拿完。
5. **上下文 LRU 只存全量。** `setCachedSessionContext` 的 `entries` / `tree` / `context` 必须是整份叶子路径，不能是尾页。`tree[i].entry` 与 `entries[i]` 仍是同一对象，投影只发生在响应边界（`lib/project-tree.ts`）。尾页结果的 `cacheWrite` 必须是 `null`。
6. **`deferThinking` / `deferMedia` 不改 block 下标。** 尾页仍调用 `buildSessionContext(entries, leafId, options)`，不另写一套剥字段的逻辑。
7. **这些请求继续全量解析**（`SessionManager.open`）：无 `limit`（含 `includeState`、`?infoOnly=1`）、`?treeView=full`、`/context?leafId=`、`/shadowed`、导出、文件 `<= SMALL_FILE_BYTES`（1 MiB）、header `version !== 3`、尾读接不上 `parentId` / 缺 compaction 的 `firstKeptEntryId` / 撞上超长行还没凑够窗口。全量解析之后如果带了 `limit`，仍用同一个 `alignContextWindow()` 切片。
8. **列表用的 `readFileTail` / `readFileHead` 不动。** 那是 `lib/session-reader.ts` 里给侧栏抽名字的 8 KB / 5 KB 窗口，不是消息分页。
9. **行组件保持未 memo。** `components/MessageList.tsx` 的行要每次渲染重新挂 `messageRefs`。不要给行加 `memo`，不要引入 `@tanstack/react-virtual`。
10. **`areMessageViewPropsEqual` 不增 prop。** 增量 markdown 是 `MarkdownRenderer` 内部的事。
11. **夹具只写 `os.tmpdir()`。** 不要读、不要写 `~/.pi/agent`。
12. **本计划不升版、不改 `CHANGELOG.md`、不提交、不跑 `next build`。**

---

## 1. 决策表

对照的是 0.8.147 落地后的代码和实测，不是 `docs/plans/2026-10-28-large-session-cross-repo-review.md` 第 3 节里的旧现状。

| 项 | 决策 | 依据 |
|---|---|---|
| 虚拟滚动 | **不做** | 首屏已经是尾部 50 条：`hooks/useAgentSession.ts` 约 590、761 行的 `limit=50`。`MessageList` 行上已有 `contentVisibility: auto`。`MessageView` 有白名单 memo。生产构建手测：51MB 会话首屏 1.8s、0 pageerror；13MB / 180 条 Load earlier 50→100→150 正常。1.8s 的大头是冷开时整文件 `SessionManager.open`（响应已经从 106.9MB 降到 761KB），不是 50 个 DOM 行。虚拟列表会卸掉行，`messageRefs` 和 minimap 的下标会错。重新开工的条件：尾读落地之后，生产构建手测里同时挂着的消息超过约 400，或者这 50 条在服务端已经不再读整文件时，滚动或输入仍然明显卡。在那之前不要加 `@tanstack/react-virtual`。 |
| turn 分组折叠 | **不做** | 工具输出已经按 `lib/render-limits.ts` 折叠为 10 行 / 8k，展开 200k 分块；历史行在流式期间被 memo 挡住。180 条夹具加载到 150 没有 duplicate key。把一个 user turn 收成一行会改 `prevAssistantEntryId` 和 Fork 按钮所在的行，测量没有证明值得冒这个险。重新开工的条件：同一条 user turn 的工具卡片把 50 条窗口占满，并且 10 行 / 8k 折叠之后，这几十张卡片的首次挂载仍是首屏瓶颈。 |
| 服务端尾部分页 + 反向读 JSONL | **做** | `app/api/sessions/[id]/route.ts` 约 100–113 行：`limit/offset` 发生在整份 `buildSessionContext` 之后。缓存未命中时 51MB 仍会 `SessionManager.open`；缓存命中才是 323ms → 0。首屏协议已经是尾窗，缺的是磁盘侧不要为这 50 条解析整文件。 |
| markdown 增量 | **缩小做** | 热点只剩正在流式、且未超过 100k 的那一条。历史消息已 memo。`>100k` 走 `LongContentPlainText`（`components/MessageViewBlocks.tsx` 的 `shouldFuseMarkdown`）。渲染器是 `streamdown`（`@streamdown/code`、`math`、`mermaid`、`cjk`），不自研 parser，不照抄 deepseek `incremental.ts`。 |
| 打开大 session 的基准 | **做** | `scripts/bench-sessions.mjs` 只测会话列表，而且要生产服务器。新基准测尾读的字节和页 JSON 体积，把 761KB / 323ms→0 收成可断言的不变量。1.8s 只作为生产构建手测记录，不写进单测。 |

---

## 2. 不做的事

- 不做虚拟滚动，不加任何虚拟列表依赖。
- 不做 turn / 中间过程分组折叠，不做 `ProcessDetailsGroup`。
- 不做服务端 tool result 再截断（评审清单里的 P1-11）、不做 minimap 降采样、不做 microcompact / spill、不做 zstd。
- 不照搬 CodePilot 的 300 行内存硬顶、`tailTrimmedRef`、`reconcileWithDb`。
- 不照搬 ygncode「每条 delta 全量 markdown → innerHTML」，也不在每个 `agent_settled` 整包重拉历史。
- 不把 `?infoOnly=1`、`?treeView=full`、`/context`、`/shadowed`、导出改成尾读。
- 不改 `readFileTail` / `readFileHead` 的语义，不改 `lib/project-tree.ts` 的投影规则，不改 `lib/context-deferral.ts` 的下标规则。
- 不给 `MessageList` 的行加 memo，不改 `areMessageViewPropsEqual` 的比较清单。
- 不升 `package.json` 版本，不改 `CHANGELOG.md`，不提交，不跑 `next build`，不跑 `npm run smoke:ui`（它要生产构建）。
- 尾页不知道精确条数时，不要把本页长度写成 `info.messageCount` 或 `totalMessages`。

---

## 3. 文件地图

| 文件 | 责任 |
|---|---|
| `lib/entry-ids.ts`（新建） | 一条 entry 吐出 N 条 message 时，给每条一个稳定 id。 |
| `lib/entry-ids.test.mjs`（新建） | id 规则，以及 compaction 双消息时 `entryIds.length === messages.length`。 |
| `lib/context-window.ts`（新建） | 从尾部数的窗口，加上 turn / 工具对对齐。 |
| `lib/context-window.test.mjs`（新建） | 切口、相接、不重叠、短会话整页返回。 |
| `lib/jsonl-reverse.ts`（新建） | 按块倒读，只吐完整行；统计读过的字节。 |
| `lib/jsonl-reverse.test.mjs`（新建） | 半行、超长行、空文件、UTF-8、提前停止。 |
| `lib/tail-session.ts`（新建） | 把尾部行收成叶子路径，调用 `buildSessionContext`，决定尾读还是全量。 |
| `lib/tail-session.test.mjs`（新建） | 尾页与全量 `alignContextWindow` 深相等；不把尾页写入 LRU。 |
| `lib/session-open-budget-fixture.ts`（新建） | 生成 tmp 夹具：头部小记录、一条超长行、超长行之后 120 条小消息。 |
| `lib/session-open-budget.ts`（新建） | 预算断言（字节、页体积、缓存命中零读）。 |
| `lib/session-open-budget.test.mjs`（新建） | 1.1MB 夹具上的预算。 |
| `lib/page-labels.ts`（新建） | `totalMessages === null` 时的按钮文案、交接句、已加载条数。 |
| `lib/page-labels.test.mjs`（新建） | 上述纯函数。 |
| `lib/session-payload.ts`（新建） | 15s 刷新时不要用残缺树 / 空 compactions 覆盖已经拿到的全量。 |
| `lib/session-payload.test.mjs`（新建） | 合并规则。 |
| `lib/markdown-prefix.ts`（新建） | 流式 markdown 的冻结前缀 / 尾部切分。 |
| `lib/markdown-prefix.test.mjs`（新建） | 拼接恒等、未闭合 fence、追加不改冻结块。 |
| `lib/session-reader.ts`（修改） | `buildSessionContext` 使用 `entryIdForProjection`。导出已有的 `extractFirstUserMessage`。 |
| `app/api/sessions/[id]/route.ts`（修改） | 用 `loadSessionPage` 替换「先全量 context 再 slice」。 |
| `hooks/useAgentSession.ts`（修改） | 接 `null` 总数、保持已加载条数、合并 payload。 |
| `lib/session-message-cache.ts`（修改） | `totalMessages` 允许 `null`。 |
| `components/MessageList.tsx`（修改） | 未知总数时按钮不显示负数。 |
| `components/ChatWindow.tsx`（修改） | fork 交接句在总数未知时不把本页条数说成父会话总数。 |
| `components/MarkdownRenderer.tsx`（修改） | 仅流式 streamdown 路径挂冻结前缀。 |
| `scripts/bench-session-open.mjs`（新建） | tmp 里生成 40MB 夹具并跑同一套预算。 |
| `package.json`（修改） | 增加 `bench:session-open` 脚本。不改 version。 |

---

## 4. API 与算法

### 4.1 `lib/entry-ids.ts`

```typescript
/** 一条 entry 对应第 index 条投影消息（0-based）的 entryId。 */
export function entryIdForProjection(entryId: string, messageCount: number, index: number): string {
  if (messageCount <= 1 || index === messageCount - 1) return entryId;
  return `${entryId}:extra:${index}`;
}
```

SDK 的 `sessionEntryToContextMessages` 在 compaction 带 `systemMessage` 时返回 `[systemMessage, summary]`（`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js`）。summary 是最后一条，保留真实 id。前面的额外消息不参与 Fork。`buildSessionContext` 用这个函数替换现在的 `messageEntries.map((entry) => entry.id)`，messages 仍走原来的 flatMap、compactionSummary→user、`normalizeToolCalls`、`applyContextDeferral`。

### 4.2 `lib/context-window.ts`

```typescript
export const ALIGN_MAX_EXTRA = 40;
export const CONTEXT_PAGE_HARD_CAP = 200;

export interface AlignedContextWindow {
  messages: AgentMessage[];
  entryIds: string[];
  hasMore: boolean;
  totalMessages: number;
}

export function alignContextWindow(
  messages: readonly AgentMessage[],
  entryIds: readonly string[],
  limit: number,
  offset: number,
): AlignedContextWindow
```

步骤：

1. `safeOffset = max(0, floor(offset))`，非法数字当 0。`safeLimit = limit > 0 ? floor(limit) : messages.length`。
2. `end = clamp(messages.length - safeOffset, 0, messages.length)`。`start = max(0, end - safeLimit)`。这是从尾部数的原始窗。`offset === 0` 时 `end` 就是数组末尾。
3. **工具对。** 若 `messages[start]` 是 `toolResult` 且有 `toolCallId`，从 `start - 1` 向 0 走，遇到 `role === "user"` 停止；遇到 assistant 且其 `content` 里有同 id 的 `toolCall` 就把 `start` 挪到那条 assistant。中间的 `toolResult` 自然进本页。找不到就不挪。
4. **user turn。** 只在 `end - start < CONTEXT_PAGE_HARD_CAP` 时做。从 `start` 再向左最多 `min(ALIGN_MAX_EXTRA, CONTEXT_PAGE_HARD_CAP - (end - start))` 条，找到 `role === "user"` 就把 `start` 挪过去。超过这个距离就保持，避免一个 300 条的 turn 把整页撑爆。
5. 再执行一次步骤 3（turn 对齐不会落在 `toolResult` 上，这一步是保底）。
6. 返回 `messages.slice(start, end)` 和 `entryIds.slice(start, end)`。`hasMore = start > 0`。`totalMessages = messages.length`。这里的 `hasMore` / `totalMessages` 只在调用方传入的数组就是整条叶子路径时才有意义。尾读后缀要按 4.4 覆盖它们。
7. 短于一页：`offset === 0` 且 `messages.length <= limit` 时 `start` 为 0，返回全部，`hasMore` 为 false。

页与页相接靠客户端把下一页 `offset` 设成已加载条数，不靠本函数记页号。

### 4.3 `lib/jsonl-reverse.ts`

```typescript
export const JSONL_REVERSE_CHUNK_BYTES = 256 * 1024;
export const GIANT_LINE_BYTES = 1024 * 1024;

export interface ReverseJsonlRead {
  lines: string[];          // 文件顺序，旧的在前。只含已经交给 onLine 的完整行
  bytesRead: number;
  lowestOffsetRead: number; // 本次倒读碰到的最小文件偏移
  fileSize: number;
  reachedStart: boolean;    // 每个完整行都交给了 onLine，且 onLine 没有说 stop
  hitByteBudget: boolean;
  abortedOnGiantLine: boolean;
}

export function readJsonlLinesReverse(
  filePath: string,
  opts: {
    chunkBytes?: number;
    maxBytes?: number;
    onLine: (line: string) => "stop" | "continue";
  },
): ReverseJsonlRead
```

pi 用 `JSON.stringify(entry) + "\n"` 写行（SDK `session-manager.js` 的 `_persist`）。字符串里的换行是转义的 `\n` 两个字符，不是字节 `0x0A`。所以**完整行**之间可以按 `0x0A` 切开。危险只在块边界把一行切成两半，或一行本身有数 MB。

算法：

1. `openSync` + `fstat`。空文件：`lines: []`，`bytesRead: 0`，`fileSize: 0`，`reachedStart: true`，两个 flag 都是 false，`lowestOffsetRead: 0`。
2. `pos = fileSize`，`pending` 是还没见到换行的字节（更靠近文件头的那半行），初始为空 `Buffer`。
3. 当 `pos > 0` 且还没 stop：若 `bytesRead >= maxBytes`，`hitByteBudget = true` 并停止。否则读 `min(chunkBytes, pos, maxBytes - bytesRead)`，`pos` 先减去这个长度，`lowestOffsetRead = pos`，`readSync` 进这块。`bytesRead` 加上实际读到的字节。
4. `combined = chunk 在前 + pending 在后`（chunk 更靠近文件头）。在 `combined` 里找 `0x0A`。
5. **没有换行且 `pos > 0`：** 这一块仍是同一行。若 `combined.length > GIANT_LINE_BYTES`，`abortedOnGiantLine = true`，停止，不要再读。否则 `pending = combined`，继续。这样文件末尾一条正在写的超长行最多吃掉 1MB，然后放弃尾读，由上层改走全量。
6. **有换行且 `pos > 0`：** `combined[0 .. 第一个换行)` 仍可能是半行，留在 `pending`。若这段已经 `> GIANT_LINE_BYTES`，同样 `abortedOnGiantLine` 并停止。完整行从**最后一个换行之后**开始，按从新到旧交给 `onLine`（最后一段是最新的行）。空段跳过。`onLine` 返回 `"stop"` 后不再交后面的行，也不再读更旧的块。
7. **`pos === 0`：** 文件头那一段也是完整行，同样从新到旧交出去，`pending` 清空。
8. 交出去之前把行尾的 `\r` 去掉。用 `Buffer.toString("utf8")` 解码**完整行**。半行留在 `Buffer` 里，避免块边界切开「你」这种 3 字节字符。
9. `reachedStart = pos === 0 && !stop && !abortedOnGiantLine && !hitByteBudget`。
10. 返回的 `lines` 是 newest-first 收集结果再 `reverse()`，旧的在前。
11. `finally` 里 `closeSync`。

`onLine` 看到的第一行是文件里最靠近末尾的完整行。没有尾随换行的最后一段，只要不超过 `GIANT_LINE_BYTES`，会在读到它前面的换行时变成完整行交出去；JSON 不完整由上层跳过，不当成 giant abort。

### 4.4 `lib/tail-session.ts`

```typescript
export const SMALL_FILE_BYTES = 1 * 1024 * 1024;
export const TAIL_MAX_BYTES = 8 * 1024 * 1024;
export const TAIL_HEAD_BYTES = 64 * 1024;

export interface SessionPageRequest {
  filePath: string;
  mtime: number;
  limit: number;       // 路由已经 clamp 过；0 表示要全量
  offset: number;
  deferThinking: boolean;
  deferToolResultImages: boolean;
  wantsFullTree: boolean;
  cached: {
    entries: SessionEntry[];
    tree: SessionTreeNode[];
    leafId: string | null;
    context: SessionContext;
    header?: { id?: string; cwd?: string; timestamp?: string; parentSession?: string };
    filePath: string;
    mtime: number;
  } | null;
}

export interface SessionPageStats {
  mode: "cache" | "full" | "tail";
  bytesRead: number;
  tailBytesRead: number;
  headBytesRead: number;
  bytesParsed: number;
  tailLowestOffset: number;
  fileSize: number;
  reachedStart: boolean;
  thinkingLevelVerified: boolean;
}

export interface SessionPage {
  page: SessionContext;                 // 给客户端的那一页
  responseTree: SessionTreeNode[];
  treeProjected: boolean;
  treeComplete: boolean;
  leafId: string | null;
  header: { id?: string; cwd?: string; timestamp?: string; parentSession?: string } | null;
  sessionName: string | undefined;
  firstMessage: string;                 // 空串表示头部没看到 user 文本
  totalMessages: number | null;
  hasMore: boolean;
  stats: SessionPageStats;
  /** 非 null 时路由可以 setCachedSessionContext。尾页必须是 null。context 是全量，不是 page。 */
  cacheWrite: SessionPageRequest["cached"] | null;
}

export function contextMessageSlots(entry: {
  type?: string;
  summary?: unknown;
  systemMessage?: unknown;
}): number

export function loadSessionPage(request: SessionPageRequest): SessionPage
```

`contextMessageSlots`：`message` 与 `custom_message` 为 1；`branch_summary` 有 `summary` 为 1，否则 0；`compaction` 有 `systemMessage` 为 2，否则 1；其余（`model_change`、`thinking_level_change`、`session_info`、`label`、`custom`、`usage`）为 0。这是 SDK `sessionEntryToContextMessages` 的条数，不是再实现一套上下文。

`loadSessionPage` 的顺序：

1. **缓存对象由路由传入，本函数不读 globalThis，也不写 LRU。** `cached != null` 时 `mode: "cache"`，所有读盘计数为 0，`tailLowestOffset = fileSize`（用 `stat` 的 size，读失败则 0）。若请求要 defer 而缓存 context 没有 deferred 块，或请求不要 defer 而 `hasDeferredBlocks(cached.context)` 为真，则用 `cached.entries` 重新 `buildSessionContext`（纯内存），`cacheWrite` 带上新的全量 context 和原来的 `entries` / `tree`（同一批对象）。否则 `cacheWrite` 为 null（已经是对的）。然后 `alignContextWindow(full.messages, full.entryIds, limit, offset)`。`limit <= 0` 时不切片。`responseTree` 在 `wantsFullTree` 时是原来的未投影树，否则 `projectTreeForResponse(cached.tree)`，不要把投影结果写回 `cached.tree`。`treeComplete: true`。`totalMessages` 是全量条数。`sessionName = getSessionNameFromEntries(cached.entries)`。`firstMessage` 用全量 messages 里第一条 user 的文本。
2. **全量路径** `readFullAndSlice`：`SessionManager.open(filePath)`，用它的 `getEntries()` / `getTree()` / `getLeafId()` / `getHeader()`。`buildSessionContext(entries, leafId, defer options)`。`cacheWrite` 存**切片之前**的 context，以及 SDK 的 entries 和未投影 tree（`getTree()` 的 `entry` 与 `getEntries()` 是同一对象，保持这个身份）。`stats.mode = "full"`。`treeComplete: true`。有 `limit` 就 `alignContextWindow`。`sessionName` 用 `getSessionNameFromEntries`。这条路径在下面任一条件成立时使用：`limit <= 0`、`wantsFullTree`、`fileSize <= SMALL_FILE_BYTES`、header `version !== 3`、尾读失败。
3. **尾读路径**（上面都不成立）：
   - `readFilePrefix(filePath, TAIL_HEAD_BYTES)`：从偏移 0 读，最多 64KB。若没读完文件，丢掉最后一个 `\n` 之后的半行。`headBytesRead` 是实际读到的字节。解析首行，`version !== 3` 则转入步骤 2。
   - `needed = offset + limit + ALIGN_MAX_EXTRA + 1`。
   - `readJsonlLinesReverse`，`maxBytes: TAIL_MAX_BYTES`。`onLine` 从新到旧：`JSON.parse` 失败就 `"continue"`（末尾被写到一半的行）。`type === "session"` 只记「看到了头」，`"continue"`。没有字符串 `id` 的行 `"continue"`。第一条成功的非 session 行是叶子。把 entry 放进 `byId`。`bytesParsed += Buffer.byteLength(line)`。然后从叶子沿 `parentId` 往回走：
     - 走到 `parentId == null`：`reachedRoot`。
     - 父 id 不在 `byId`：链在这里断。
     - 从叶子往回，第一次遇到的 compaction 是最新的。它**靠近叶子这一侧**已经累计的 context 条数若 `>= needed`，这一页不会含 summary，**不需要** `firstKeptEntryId`。若小于 `needed` 且 `firstKeptEntryId` 不在 `byId`，必须继续读。
     - 当 `reachedRoot`，或（链没有断、累计 slots `>= needed`、并且不缺 anchor）时，`onLine` 返回 `"stop"`。
   - 若 `abortedOnGiantLine` 或 `hitByteBudget` 或 `reachedStart` 仍未满足窗口：转入步骤 2（全量）。`reachedStart` 为真说明倒读已经扫过整文件，与其用半套对象做缓存，不如走 SDK 全量，小文件行为与今天一致。
   - 否则 `buildSessionContext(parsedEntries, leafId, defer options)`。`parsedEntries` 含窗口里读到的旁支行；SDK 只沿叶子的 `parentId` 走，旁支不会进 messages。链在缺失的父 id 处自然截断，于是 messages 是叶子路径的后缀。
   - **思考档和模型**（与 SDK `getSessionContextSettings` 一样，离叶子近的赢）：
     - 从叶子沿已接通的祖先走，assistant 的 `message.provider/model` 或 `model_change` 谁先遇到用谁。后缀里有 assistant 时，这就是整条路径上最新的模型，因为更近的变化也在后缀里。
     - `thinking_level_change` 同样取祖先上最靠近叶子的一条。找到了则 `thinkingLevelVerified = true`。
     - 没找到且 `reachedRoot`：级别是 `"off"`，verified true。
     - 没找到且没到根：用头部 64KB 里最后一条 `thinking_level_change`，没有则 `"off"`，`thinkingLevelVerified = false`。这覆盖「只在会话开头设过一次」的常见文件。间隙里还有一次更晚的切换、而且被一条 >1MB 的行挡住时，会暂时沿用头部的值；不要为了这个情况去读完超长行。
     - 写回 `page` 的 `thinkingLevel` / `model`，覆盖截断路径算出来的 `"off"`。
   - **名字。** 在已解析的尾部 entries 里从后往前找 `session_info`。找到了就用它，空字符串表示清除，不要再回退到头部。没找到再用头部里最后一条。规则与 `getSessionNameFromEntries` 相同。
   - **第一条 user 文本**用导出的 `extractFirstUserMessage(headText)`，不要用尾页里第一条 user。
   - `alignContextWindow(suffix.messages, suffix.entryIds, limit, offset)` 得到本页。因为后缀的末尾就是叶子，`offset` 从后缀末尾数等于从全量末尾数，前提是后缀里的 context 条数 `>= needed`（上面的 stop 条件保证这一点；turn 对齐最多再向左 `ALIGN_MAX_EXTRA`）。
   - `reachedRoot` 时 `totalMessages` 用全量条数，`hasMore` 用 align 的 `hasMore`，`compactions` 保留。没到根时 `totalMessages = null`，`hasMore = true`，**删掉 `compactions`**（条数会少算；按钮等某次全量响应再出现）。`cacheWrite = null`。`treeComplete = false`。树用 `projectTreeForResponse(buildTree(parsedEntries))`，`treeProjected = true`。不要把这棵树写进 LRU。
4. 全量路径若 `limit > 0`，响应里的 `page` 是对齐后的切片，`cacheWrite.context` 仍是切片前的全量。`totalMessages` 是全量条数，不是本页条数。

`firstMessage` 空串时，路由沿用今天的 `"(no messages)"`。`totalMessages === null` 时，路由的 `info.messageCount` 写 `0`，不要写本页长度。`?infoOnly=1` 不带 `limit`，会走全量，`messageCount` 仍是精确值。

### 4.5 客户端纯函数

```typescript
export function mergeTotalMessages(previous: number | null, incoming: number | null): number | null

export function nextLoadedCount(previousLoaded: number, incomingPageLength: number, keepingExistingMessages: boolean): number

export function mergeHasMore(
  previousHasMore: boolean,
  incomingHasMore: boolean,
  keepingExistingMessages: boolean,
  loaded: number,
  total: number | null,
): boolean

export function earlierMessagesLabel(total: number | null, loaded: number): string

export function handoffMessageCountSentence(total: number | null, visibleCount: number): string
```

- `mergeTotalMessages`：`incoming` 不是 null 就用它，否则留 `previous`。
- `nextLoadedCount`：正在保住已有更长列表时留 `previousLoaded`，否则用本页长度。
- `mergeHasMore`：`total != null && loaded >= total` 时 false；保住已有列表且 `previousHasMore` 已是 false 时保持 false；否则用 `incomingHasMore`。
- `earlierMessagesLabel`：`total == null` 时返回 `"Load earlier messages"`。否则返回 `` `Load ${total - loaded} earlier message${total - loaded === 1 ? "" : "s"}` ``。
- `handoffMessageCountSentence`：`total == null` 时返回 `` `父会话已载入 ${visibleCount} 条可见消息，更早的内容还没读入。若需要更早的细节，请说明是哪个任务。` ``。否则返回今天这句：`` `父会话共 ${total} 条消息。若需要更早的细节，请说明是哪个任务，我会让你查看父会话文件或重新提供。` ``。

```typescript
export function mergeSessionPayload<T extends {
  leafId: string | null;
  tree: SessionTreeNode[];
  treeComplete?: boolean;
  context: { compactions?: SessionContext["compactions"] };
}>(previous: T | null, incoming: T): T
```

- `previous` 为空：返回 `incoming`。
- 上一份树是完整的（`treeComplete !== false`），这一份是 `treeComplete === false`，且 `leafId` 没变：留上一份树，并把 `treeComplete` 保持为 true。叶子变了就用新树，避免分支面板指着旧叶子。
- `incoming.context.compactions` 有元素就用它；否则留上一份的 `compactions`。不要让一次尾页刷新把已经知道的精确折叠数擦掉。

### 4.6 `lib/markdown-prefix.ts`

```typescript
export interface MarkdownSlice {
  start: number;
  text: string;
}

export interface MarkdownSplit {
  frozen: MarkdownSlice[];
  tail: string;
}

export function splitStreamingMarkdown(source: string): MarkdownSplit

export function selectMarkdownSlices(source: string, isStreaming: boolean): MarkdownSplit
```

`selectMarkdownSlices`：`!isStreaming`、空串、或 `source.length > MARKDOWN_FUSE_CHARS` 时返回 `{ frozen: [], tail: source }`。否则调用 `splitStreamingMarkdown`。

`splitStreamingMarkdown` 不调用 streamdown，不建 AST。它只找「再追加内容也不会改写」的顶层 block 边界。流式结束时调用方会丢掉这个切分，整段交给一个 `mode="static"` 的 Streamdown，所以引用式链接、setext、松散列表在结束时会和单次解析一致。

扫描规则（`UNSTABLE_TAIL_BLOCKS = 2`）：

1. 按 `\n` 分行，行尾 `\r` 去掉。行首最多 3 个空格。
2. **fence。** 开栏：`` ^ {0,3}`{3,} `` 且 info 串里没有反引号，或 `^ {0,3}~{3,}`。收栏必须是同一字符、长度不短于开栏、收栏行上没有别的非空白。波浪号栏里的 ``` 不收栏。未闭合的 fence 一直延伸到字符串末尾，`closed = false`。闭合 fence 后面紧跟的空行算进这个 block。
3. **列表。** `^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+` 开头的行，加上后续非空续行，直到空行、fence、ATX 或 thematic break。空行后面如果又是列表项，仍算同一个列表（避免把正在长的列表冻成多段）。
4. **ATX**（`^ {0,3}#{1,6}(?:[ \t]|$)`）和 **thematic break**（至少三个 `*` / `-` / `_`）各占一行。
5. **段落。** 其余非空行收到下一空行之前。下一行若是 setext（`=` 或至少三个 `-`，行上没有别的非空白）就收进同一段，这样 `---` 不会把上一段提前冻成普通段落。
6. 空行挂到前一个 block 的 `end` 上。第一个 block 的 `start` 是 0，从而吃掉文件开头的空行。block 覆盖整个字符串，没有缝。
7. 若最后一个 block 是未闭合 fence，它不能冻结。再把末尾 `UNSTABLE_TAIL_BLOCKS` 个剩余 block 留在尾部。`freezeCount` 为 0 时 `frozen: []`，`tail` 是整个字符串。
8. 否则 `cut = blocks[freezeCount].start`。第 i 个冻结块的文本是 `source.slice(blocks[i].start, 下一块的 start)`，最后一块切到 `cut`。`tail = source.slice(cut)`。
9. 恒等：`frozen.map(s => s.text).join("") + tail === source`。追加只发生在尾部时，已返回的 `frozen[i].text` 保持原样。

未闭合 fence、只有 1～2 个 block、整段都在 fence 里：冻结列表为空，等于今天整段交给 streamdown streaming。

### 4.7 预算断言 `lib/session-open-budget.ts`

```typescript
export const BUDGET_PAGE_JSON_MAX_BYTES = 2_000_000;
export const BUDGET_PARSED_MAX_BYTES = 1_000_000;

export function tailBudgetViolations(input: {
  fileSize: number;
  giantLineStart: number;
  stats: SessionPageStats;
  pageJsonBytes: number;
}): string[]
```

返回空数组表示通过。任一成立就塞进一条人能看懂的字符串：

- `stats.mode !== "tail"`
- `stats.tailLowestOffset <= giantLineStart`（倒读碰进了超长行的开头）
- `stats.bytesParsed > BUDGET_PARSED_MAX_BYTES`
- `stats.headBytesRead > TAIL_HEAD_BYTES`
- `stats.bytesRead >= fileSize`（头 + 尾读满了整个文件）
- `pageJsonBytes > BUDGET_PAGE_JSON_MAX_BYTES`
- `pageJsonBytes <= 0`

对照已有实测，写在断言旁边的注释里，不要写成 `expect` 的相等：

- 生产 GET（51MB / 608 entry，defer + 投影树）响应 **761KB**。这里断言页 JSON `< 2MB` 且远小于文件，同一类不变量是「响应是窗口，不是文件」。不要断言 `=== 761KB`。
- 缓存命中不再 `SessionManager.open`，51MB 上约 **323ms → 0**。这里断言第二次 `mode === "cache"` 且 `bytesRead === 0`。不要断言毫秒。
- 生产构建首屏 **1.8s**、0 pageerror。这是手测记录。本仓库开发时禁止 `next build`，不要写进 `node:test`，也不要写进这个脚本的退出码。

---

## 5. 任务

任务按顺序做。每步的命令都从仓库根目录跑。失败时期望是 `ERR_MODULE_NOT_FOUND` 或 `does not provide an export`。不要 `git commit`。

### Task 1: entryId 与 messages 对齐

**Files:**

- Create: `lib/entry-ids.ts`
- Create: `lib/entry-ids.test.mjs`
- Modify: `lib/session-reader.ts`（`buildSessionContext` 里生成 `entryIds` 和 `messages` 的那一段，约 448–510 行）
- Test: `lib/entry-ids.test.mjs`

- [ ] **Step 1: 写失败测试**

```javascript
import assert from "node:assert/strict";
import test from "node:test";

test("extra projection rows keep the real id on the last message", async () => {
  const { entryIdForProjection } = await import("./entry-ids.ts");
  assert.equal(entryIdForProjection("c1", 1, 0), "c1");
  assert.equal(entryIdForProjection("c1", 2, 0), "c1:extra:0");
  assert.equal(entryIdForProjection("c1", 2, 1), "c1");
});

test("compaction system+summary does not shift later entry ids", async () => {
  const { buildSessionContext } = await import("./session-reader.ts");
  const headerSkipped = [
    {
      type: "message", id: "u1", parentId: null, timestamp: "2026-01-01T00:00:00.000Z",
      message: { role: "user", content: "before", timestamp: 1 },
    },
    {
      type: "compaction", id: "c1", parentId: "u1", timestamp: "2026-01-01T00:00:01.000Z",
      summary: "rolled up", firstKeptEntryId: "u1", tokensBefore: 3,
      systemMessage: { role: "system", content: "sys" },
    },
    {
      type: "message", id: "a1", parentId: "c1", timestamp: "2026-01-01T00:00:02.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "after" }], provider: "p", model: "m", timestamp: 2 },
    },
  ];
  const context = buildSessionContext(headerSkipped, "a1");
  assert.equal(context.entryIds.length, context.messages.length);
  const summaryIdx = context.messages.findIndex((m) => {
    const text = typeof m.content === "string" ? m.content : "";
    return text.includes("rolled up");
  });
  assert.ok(summaryIdx >= 0);
  assert.equal(context.entryIds[summaryIdx], "c1");
  const assistantIdx = context.messages.findIndex((m) => m.role === "assistant");
  assert.equal(context.entryIds[assistantIdx], "a1");
  assert.equal(context.entryIds.filter((id) => id === "c1").length, 1);
  assert.ok(context.entryIds.some((id) => id.startsWith("c1:extra:")));
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/entry-ids.test.mjs`

Expected: FAIL，`entryIdForProjection` 不存在。

- [ ] **Step 3: 实现**

`lib/entry-ids.ts` 写入第 4.1 节的函数，无其他 import。

`lib/session-reader.ts` 顶部增加 `import { entryIdForProjection } from "./entry-ids";`。把 `messageEntries` 之后、生成 `entryIds` 和 `messages` 的代码换成：

```typescript
  const projected = messageEntries.flatMap((entry) => {
    const rawMessages = piSessionEntryToContextMessages(entry);
    return rawMessages.map((msg, index) => ({
      msg,
      entryId: entryIdForProjection(entry.id, rawMessages.length, index),
    }));
  });
  const entryIds: string[] = projected.map((row) => row.entryId);

  const messages = projected
    .map((row) => {
      const msg = row.msg;
      const raw = msg as unknown as Record<string, unknown>;
      if (raw.role === "compactionSummary") {
        return {
          role: "user" as const,
          content: `*The conversation history before this point was compacted into the following summary:*\n\n${raw.summary ?? ""}`,
          timestamp: raw.timestamp as number | undefined,
        };
      }
      if (raw.role === "branchSummary") {
        return {
          role: "custom" as const,
          customType: "branch-summary",
          content: `*The conversation briefly explored another branch and returned with this summary:*\n\n${raw.summary ?? ""}`,
          display: true,
          timestamp: raw.timestamp as number | undefined,
        };
      }
      return normalizeToolCalls(msg as AssistantMessage);
    })
    .map((message) => applyContextDeferral(message, options));
```

阴影 compaction 的那段（`path` / `compactions`）保持原样，仍用 `targetLeaf` 走完整 `parentId`。`entryIds` 要在 `return` 里继续交出去。

把 `function extractFirstUserMessage` 改成 `export function extractFirstUserMessage`。函数体不动。

- [ ] **Step 4: 确认通过**

Run: `node --experimental-strip-types --test lib/entry-ids.test.mjs`

Expected: PASS，2 tests。

### Task 2: 窗口对齐

**Files:**

- Create: `lib/context-window.ts`
- Create: `lib/context-window.test.mjs`
- Test: `lib/context-window.test.mjs`

- [ ] **Step 1: 写失败测试**

```javascript
import assert from "node:assert/strict";
import test from "node:test";

function user(id, text) {
  return { role: "user", content: text, timestamp: 1, _id: id };
}
function assistant(id, toolCallId) {
  const content = toolCallId
    ? [{ type: "toolCall", toolCallId, toolName: "bash", input: {} }]
    : [{ type: "text", text: "ok" }];
  return { role: "assistant", content, provider: "p", model: "m", timestamp: 2, _id: id };
}
function tool(id, toolCallId) {
  return { role: "toolResult", toolCallId, content: [{ type: "text", text: "out" }], timestamp: 3, _id: id };
}

function ids(messages) {
  return messages.map((m) => m._id);
}

async function align(messages, limit, offset) {
  const { alignContextWindow } = await import("./context-window.ts");
  return alignContextWindow(messages, ids(messages), limit, offset);
}

test("a page shorter than limit returns every message", async () => {
  const messages = [user("u", "hi"), assistant("a")];
  const page = await align(messages, 50, 0);
  assert.equal(page.messages.length, 2);
  assert.equal(page.hasMore, false);
  assert.equal(page.totalMessages, 2);
  assert.deepEqual(page.entryIds, ["u", "a"]);
});

test("toolResult at the cut pulls its assistant and the opening user", async () => {
  const messages = [
    user("u0", "old"),
    user("u1", "go"),
    assistant("a1", "tc1"),
    tool("t1", "tc1"),
  ];
  const page = await align(messages, 1, 0);
  assert.deepEqual(page.entryIds, ["u1", "a1", "t1"]);
  assert.equal(page.hasMore, true);
  assert.equal(page.totalMessages, 4);
  // 第二页的 offset 是已加载条数，不是 limit
  const next = await align(messages, 50, page.messages.length);
  assert.deepEqual(next.entryIds, ["u0"]);
  assert.equal(next.hasMore, false);
  assert.deepEqual([...next.entryIds, ...page.entryIds], ids(messages));
});

test("pages abut with no gaps when the turn snap grows the page", async () => {
  const { alignContextWindow } = await import("./context-window.ts");
  const messages = [];
  for (let i = 0; i < 30; i++) {
    messages.push(user(`u${i}`, `q${i}`), assistant(`a${i}`));
  }
  const seen = [];
  let offset = 0;
  while (true) {
    const page = alignContextWindow(messages, ids(messages), 10, offset);
    seen.unshift(...page.entryIds);
    if (!page.hasMore) break;
    offset += page.messages.length;
    assert.ok(offset <= messages.length);
  }
  assert.deepEqual(seen, ids(messages));
});

test("a turn longer than ALIGN_MAX_EXTRA is not swallowed whole", async () => {
  const messages = [user("u", "big")];
  for (let i = 0; i < 80; i++) messages.push(assistant(`a${i}`));
  const page = await align(messages, 50, 0);
  assert.equal(page.messages.length, 50);
  assert.notEqual(page.entryIds[0], "u");
  assert.equal(page.entryIds.at(-1), "a79");
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/context-window.test.mjs`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

`lib/context-window.ts` 只 `import type { AgentMessage } from "./types"`。导出第 4.2 节的常量和函数。工具对与 turn 的判定按第 4.2 节步骤 3–6 写，不要把 `bashExecution` 或 `custom` 当成 turn 起点。`toolCall` 的 id 读 `block.toolCallId`。

- [ ] **Step 4: 确认通过**

Run: `node --experimental-strip-types --test lib/context-window.test.mjs`

Expected: PASS，4 tests。

### Task 3: 反向读 JSONL

**Files:**

- Create: `lib/jsonl-reverse.ts`
- Create: `lib/jsonl-reverse.test.mjs`
- Test: `lib/jsonl-reverse.test.mjs`

- [ ] **Step 1: 写失败测试**

```javascript
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function tempFile(name, body) {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-jsonl-"));
  const file = join(dir, name);
  writeFileSync(file, body);
  return { dir, file };
}

test("empty file", async () => {
  const { readJsonlLinesReverse } = await import("./jsonl-reverse.ts");
  const { dir, file } = tempFile("empty.jsonl", "");
  try {
    const read = readJsonlLinesReverse(file, { onLine: () => "continue" });
    assert.deepEqual(read.lines, []);
    assert.equal(read.bytesRead, 0);
    assert.equal(read.reachedStart, true);
    assert.equal(read.fileSize, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chunk boundary splits a multibyte character and still returns whole lines", async () => {
  const { readJsonlLinesReverse } = await import("./jsonl-reverse.ts");
  const line1 = JSON.stringify({ type: "message", id: "a", text: "你" });
  const line2 = JSON.stringify({ type: "message", id: "b", text: "后" });
  const body = `${line1}\n${line2}\n`;
  const { dir, file } = tempFile("utf8.jsonl", body);
  try {
    const read = readJsonlLinesReverse(file, { chunkBytes: 7, onLine: () => "continue" });
    assert.deepEqual(read.lines, [line1, line2]);
    assert.equal(JSON.parse(read.lines[0]).text, "你");
    assert.equal(read.reachedStart, true);
    assert.equal(read.abortedOnGiantLine, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stop keeps the newest line and does not return older ones", async () => {
  const { readJsonlLinesReverse, GIANT_LINE_BYTES } = await import("./jsonl-reverse.ts");
  const older = "x".repeat(80_000);
  const newest = JSON.stringify({ id: "new" });
  const body = `${older}\n${newest}\n`;
  const { dir, file } = tempFile("stop.jsonl", body);
  try {
    const read = readJsonlLinesReverse(file, {
      chunkBytes: 1024,
      onLine: () => "stop",
    });
    assert.deepEqual(read.lines, [newest]);
    assert.equal(read.reachedStart, false);
    assert.ok(read.lowestOffsetRead > 0);
    assert.ok(read.bytesRead < body.length);
    void GIANT_LINE_BYTES;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a line without a newline that grows past GIANT_LINE_BYTES aborts without reading it all", async () => {
  const { readJsonlLinesReverse, GIANT_LINE_BYTES } = await import("./jsonl-reverse.ts");
  const head = `${JSON.stringify({ id: "old" })}\n`;
  const huge = "h".repeat(GIANT_LINE_BYTES + 50_000);
  const { dir, file } = tempFile("huge.jsonl", head + huge);
  try {
    const read = readJsonlLinesReverse(file, { chunkBytes: 64 * 1024, onLine: () => "continue" });
    assert.equal(read.abortedOnGiantLine, true);
    assert.ok(read.bytesRead < head.length + huge.length);
    assert.ok(!read.lines.some((line) => line.length > GIANT_LINE_BYTES));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/jsonl-reverse.test.mjs`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

按第 4.3 节实现 `readJsonlLinesReverse`。只用 `node:fs` 的 `openSync` / `readSync` / `closeSync` / `fstatSync`。不要 `readFileSync` 整文件。不要把半行 `JSON.parse` 掉。

- [ ] **Step 4: 确认通过**

Run: `node --experimental-strip-types --test lib/jsonl-reverse.test.mjs`

Expected: PASS，4 tests。

### Task 4: 尾页装配

**Files:**

- Create: `lib/session-open-budget-fixture.ts`
- Create: `lib/tail-session.ts`
- Create: `lib/tail-session.test.mjs`
- Test: `lib/tail-session.test.mjs`

- [ ] **Step 1: 写夹具和失败测试**

`lib/session-open-budget-fixture.ts`：

```typescript
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** 头部是小记录，中间一条超长 assistant，其后 120 条小消息。思考档 high 放在离叶子 30 条之内。 */
export function writeBudgetFixture(dir: string, giantBytes: number): { file: string; giantLineStart: number } {
  const file = join(dir, "session.jsonl");
  const lines: string[] = [];
  const push = (entry: unknown) => { lines.push(JSON.stringify(entry)); };
  push({ type: "session", version: 3, id: "11111111-1111-1111-1111-111111111111", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/annovibe-fixture" });
  push({ type: "thinking_level_change", id: "th0", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", thinkingLevel: "low" });
  push({ type: "model_change", id: "mo0", parentId: "th0", timestamp: "2026-01-01T00:00:02.000Z", provider: "head-provider", modelId: "head-model" });
  push({ type: "message", id: "u0", parentId: "mo0", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "user", content: "FIRST_GOAL", timestamp: 1 } });
  let prev = "u0";
  push({
    type: "message", id: "giant", parentId: prev, timestamp: "2026-01-01T00:00:04.000Z",
    message: { role: "assistant", content: [{ type: "text", text: "G".repeat(giantBytes) }], provider: "head-provider", model: "head-model", timestamp: 2 },
  });
  prev = "giant";
  for (let i = 0; i < 60; i++) {
    if (i === 45) {
      push({ type: "thinking_level_change", id: "th1", parentId: prev, timestamp: "2026-01-01T00:02:00.000Z", thinkingLevel: "high" });
      prev = "th1";
    }
    const uid = `u${i + 1}`;
    const aid = `a${i + 1}`;
    const content = i === 59
      ? [{ type: "thinking", thinking: "secret-thought" }, { type: "text", text: `ans ${i}` }]
      : [{ type: "text", text: `ans ${i}` }];
    push({ type: "message", id: uid, parentId: prev, timestamp: "2026-01-01T00:01:00.000Z", message: { role: "user", content: `later ${i}`, timestamp: 10 + i } });
    push({
      type: "message", id: aid, parentId: uid, timestamp: "2026-01-01T00:01:01.000Z",
      message: { role: "assistant", content, provider: "tail-provider", model: "tail-model", timestamp: 11 + i },
    });
    prev = aid;
  }
  writeFileSync(file, `${lines.join("\n")}\n`);
  const giantLineStart = Buffer.byteLength(`${lines.slice(0, 4).join("\n")}\n`);
  return { file, giantLineStart };
}
```

`lib/tail-session.test.mjs`：

```javascript
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("contextMessageSlots matches the SDK for the entry kinds we branch on", async () => {
  const { contextMessageSlots } = await import("./tail-session.ts");
  const { sessionEntryToContextMessages } = await import("@earendil-works/pi-coding-agent");
  const samples = [
    { type: "message", id: "m", parentId: null, timestamp: "t", message: { role: "user", content: "x" } },
    { type: "message", id: "b", parentId: null, timestamp: "t", message: { role: "bashExecution", command: "ls", output: "", exitCode: 0, cancelled: false, truncated: false, timestamp: 1 } },
    { type: "custom_message", id: "c", parentId: null, timestamp: "t", customType: "subagent-notify", content: "n", display: true },
    { type: "branch_summary", id: "bs", parentId: null, timestamp: "t", summary: "s" },
    { type: "branch_summary", id: "bs0", parentId: null, timestamp: "t" },
    { type: "compaction", id: "k", parentId: null, timestamp: "t", summary: "s", firstKeptEntryId: "m", tokensBefore: 1 },
    { type: "compaction", id: "k2", parentId: null, timestamp: "t", summary: "s", firstKeptEntryId: "m", tokensBefore: 1, systemMessage: { role: "system", content: "sys" } },
    { type: "model_change", id: "mc", parentId: null, timestamp: "t", provider: "p", modelId: "m" },
    { type: "thinking_level_change", id: "tl", parentId: null, timestamp: "t", thinkingLevel: "high" },
  ];
  for (const entry of samples) {
    assert.equal(contextMessageSlots(entry), sessionEntryToContextMessages(entry).length, entry.id);
  }
});

test("tail page matches the full aligned window and does not enter the giant line", async () => {
  const { loadSessionPage } = await import("./tail-session.ts");
  const { alignContextWindow } = await import("./context-window.ts");
  const { buildSessionContext } = await import("./session-reader.ts");
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { getCachedSessionContext } = await import("./session-reader.ts");
  const { writeBudgetFixture } = await import("./session-open-budget-fixture.ts");
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-"));
  const fixture = writeBudgetFixture(dir, 1_100_000);
  try {
    const page = loadSessionPage({
      filePath: fixture.file, mtime: 1, limit: 50, offset: 0,
      deferThinking: true, deferToolResultImages: true, wantsFullTree: false, cached: null,
    });
    assert.equal(page.stats.mode, "tail");
    assert.equal(page.cacheWrite, null);
    assert.equal(page.treeComplete, false);
    assert.ok(page.stats.tailLowestOffset > fixture.giantLineStart);
    assert.equal(page.totalMessages, null);
    assert.equal(page.hasMore, true);
    assert.equal(page.page.thinkingLevel, "high");
    assert.equal(page.page.model.modelId, "tail-model");
    assert.equal(page.firstMessage, "FIRST_GOAL");
    const fullEntries = SessionManager.open(fixture.file).getEntries();
    const full = buildSessionContext(fullEntries, page.leafId, { deferThinking: true, deferToolResultImages: true });
    const aligned = alignContextWindow(full.messages, full.entryIds, 50, 0);
    assert.deepEqual(page.page.entryIds, aligned.entryIds);
    assert.equal(page.page.messages.length, aligned.messages.length);
    assert.equal(getCachedSessionContext("11111111-1111-1111-1111-111111111111", 1), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file under 1MB still returns every message in one page", async () => {
  const { loadSessionPage } = await import("./tail-session.ts");
  const dir = mkdtempSync(join(tmpdir(), "annovibe-small-"));
  const file = join(dir, "s.jsonl");
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: "22222222-2222-2222-2222-222222222222", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" }),
    JSON.stringify({ type: "message", id: "u", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "only", timestamp: 1 } }),
    JSON.stringify({ type: "message", id: "a", parentId: "u", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "yo" }], provider: "p", model: "m", timestamp: 2 } }),
  ];
  writeFileSync(file, lines.join("\n") + "\n");
  try {
    const page = loadSessionPage({
      filePath: file, mtime: 1, limit: 50, offset: 0,
      deferThinking: false, deferToolResultImages: false, wantsFullTree: false, cached: null,
    });
    assert.equal(page.stats.mode, "full");
    assert.equal(page.hasMore, false);
    assert.equal(page.totalMessages, 2);
    assert.equal(page.page.messages.length, 2);
    assert.equal(page.treeComplete, true);
    assert.ok(page.cacheWrite);
    assert.equal(page.cacheWrite.context.messages.length, 2);
    const again = loadSessionPage({
      filePath: file, mtime: 1, limit: 50, offset: 0,
      deferThinking: false, deferToolResultImages: false, wantsFullTree: false,
      cached: page.cacheWrite,
    });
    assert.equal(again.stats.mode, "cache");
    assert.equal(again.stats.bytesRead, 0);
    assert.deepEqual(again.page.entryIds, page.page.entryIds);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deferred thinking keeps the block index on a tail message", async () => {
  const { loadSessionPage } = await import("./tail-session.ts");
  const { buildSessionContext } = await import("./session-reader.ts");
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { writeBudgetFixture } = await import("./session-open-budget-fixture.ts");
  const dir = mkdtempSync(join(tmpdir(), "annovibe-defer-"));
  const fixture = writeBudgetFixture(dir, 1_100_000);
  try {
    const page = loadSessionPage({
      filePath: fixture.file, mtime: 1, limit: 50, offset: 0,
      deferThinking: true, deferToolResultImages: true, wantsFullTree: false, cached: null,
    });
    const full = buildSessionContext(SessionManager.open(fixture.file).getEntries(), page.leafId, {
      deferThinking: true, deferToolResultImages: true,
    });
    const fullLast = full.messages[full.messages.length - 1];
    const pageLast = page.page.messages[page.page.messages.length - 1];
    assert.equal(pageLast.role, "assistant");
    assert.equal(fullLast.role, "assistant");
    assert.equal(pageLast.content.length, fullLast.content.length);
    assert.equal(pageLast.content[0].type, "thinking");
    assert.equal(pageLast.content[0].thinking, "");
    assert.equal(pageLast.content[0].deferred, true);
    assert.equal(pageLast.content[1].type, "text");
    assert.equal(pageLast.content[0].thinking, fullLast.content[0].thinking);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

夹具的超长行是一条 assistant，后面还有 60 组 user/assistant（120 条消息）。`thinkingLevel: "high"` 插在第 45 组之前，离叶子只有 30 条消息，倒读凑 `needed = 50 + 40 + 1 = 91` 时会经过它，并且在碰到超长行之前就停。最后一条 assistant 含 thinking + text，用来锁 defer 后的 block 下标。`FIRST_GOAL` 在头部 64KB 里。

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/tail-session.test.mjs`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

按第 4.4 节实现 `contextMessageSlots`、`loadSessionPage`、以及文件内部的 `readFilePrefix` / `readFullAndSlice`。导入：

- `alignContextWindow`, `ALIGN_MAX_EXTRA` from `./context-window`
- `readJsonlLinesReverse`, `GIANT_LINE_BYTES` from `./jsonl-reverse`（`GIANT_LINE_BYTES` 若本文件没用到可以不导入；超长行由 reverse reader 的 flag 表达）
- `buildSessionContext`, `buildTree`, `extractFirstUserMessage`, `hasDeferredBlocks` from `./session-reader`
- `getSessionNameFromEntries` from `./session-name`
- `projectTreeForResponse` from `./project-tree`
- `SessionManager` from `@earendil-works/pi-coding-agent`
- `openSync`, `readSync`, `closeSync`, `fstatSync` from `node:fs`

版本不是 3、尾读 abort、预算用尽、或倒读已经到达文件头仍要凑窗口时，调用 `readFullAndSlice`。尾读成功时 `cacheWrite` 一定是 `null`。

`readFilePrefix` 按第 4.4 节：偏移 0、最多 `TAIL_HEAD_BYTES`、未读完文件时丢掉最后一条不完整的行。

- [ ] **Step 4: 确认通过**

Run: `node --experimental-strip-types --test lib/tail-session.test.mjs lib/entry-ids.test.mjs lib/context-window.test.mjs`

Expected: PASS。

### Task 5: 接到会话 GET

**Files:**

- Modify: `app/api/sessions/[id]/route.ts`
- Test: `lib/tail-session.test.mjs`（路由不进 `node:test`，因为会拉起 `next/server`）

- [ ] **Step 1: 改路由**

在 `app/api/sessions/[id]/route.ts` 增加 `import { loadSessionPage } from "@/lib/tail-session";`。

删掉现在从 `getCachedSessionContext` 一直到 `const hasMore = offset + limit < totalMessages` 的整段（约 50–113 行），换成：

```typescript
    const cached = getCachedSessionContext(id, currentMtime);
    const limitParam = url.searchParams.get("limit");
    const offsetParam = url.searchParams.get("offset");
    const limit = limitParam ? Math.max(1, Math.min(200, Number(limitParam) || 1)) : 0;
    const offset = offsetParam ? Math.max(0, Number(offsetParam) || 0) : 0;
    const loaded = loadSessionPage({
      filePath,
      mtime: currentMtime,
      limit,
      offset,
      deferThinking,
      deferToolResultImages,
      wantsFullTree,
      cached,
    });
    if (loaded.cacheWrite) {
      setCachedSessionContext(id, {
        entries: loaded.cacheWrite.entries,
        tree: loaded.cacheWrite.tree,
        leafId: loaded.cacheWrite.leafId,
        context: loaded.cacheWrite.context,
        filePath,
        mtime: currentMtime,
        header: loaded.cacheWrite.header,
      });
    }
    const context = loaded.page;
    const totalMessages = loaded.totalMessages;
    const hasMore = loaded.hasMore;
    const tree = loaded.responseTree;
    const leafId = loaded.leafId;
    const header = loaded.header ?? undefined;
```

后面的 `info` 组装改三处：

- `name: loaded.sessionName`
- `messageCount: totalMessages ?? 0`
- `firstMessage`：`loaded.firstMessage` 非空就用它，否则 `"(no messages)"`。不要再从本页 `context.messages` 里找第一条 user。

响应 body 增加 `treeComplete: loaded.treeComplete`，`treeProjected: loaded.treeProjected`。保留 `totalMessages` 和 `hasMore`。`totalMessages` 为 `null` 时 JSON 里就是 `null`，不要改成 `0` 或本页长度。

`?infoOnly=1` 的早退留在原处。它不带 `limit`，因此 `loadSessionPage` 走全量，`messageCount` 仍是精确条数。

不要在路由里再 `slice` 一次。不要在 `loaded.cacheWrite == null` 时调用 `setCachedSessionContext`。

- [ ] **Step 2: 类型检查这一层**

Run: `node_modules/.bin/tsc --noEmit --pretty false --incremental false`

Expected: 与本次改动无关的既有错误可以先记下来；`route.ts` / `tail-session.ts` 自己引入的错误要在这一步清掉。若全仓 `tsc` 本就干净，则必须仍是干净的。

### Task 6: 客户端不要把「不知道总数」当成 0

**Files:**

- Create: `lib/page-labels.ts`
- Create: `lib/page-labels.test.mjs`
- Create: `lib/session-payload.ts`
- Create: `lib/session-payload.test.mjs`
- Modify: `hooks/useAgentSession.ts`
- Modify: `lib/session-message-cache.ts`（`CachedSessionEntry.totalMessages` 改为 `number | null`）
- Modify: `components/MessageList.tsx`（按钮文案）
- Modify: `components/ChatWindow.tsx`（交接句，约 279 行）
- Test: `lib/page-labels.test.mjs`、`lib/session-payload.test.mjs`

- [ ] **Step 1: 写失败测试**

`lib/page-labels.test.mjs`：

```javascript
import assert from "node:assert/strict";
import test from "node:test";

test("labels and counters", async () => {
  const {
    mergeTotalMessages, nextLoadedCount, mergeHasMore, earlierMessagesLabel, handoffMessageCountSentence,
  } = await import("./page-labels.ts");
  assert.equal(mergeTotalMessages(null, null), null);
  assert.equal(mergeTotalMessages(180, null), 180);
  assert.equal(mergeTotalMessages(null, 180), 180);
  assert.equal(nextLoadedCount(150, 50, true), 150);
  assert.equal(nextLoadedCount(150, 53, false), 53);
  assert.equal(mergeHasMore(false, true, true, 180, 180), false);
  assert.equal(mergeHasMore(true, true, false, 50, null), true);
  assert.equal(mergeHasMore(true, false, false, 50, 50), false);
  assert.equal(earlierMessagesLabel(null, 50), "Load earlier messages");
  assert.equal(earlierMessagesLabel(51, 50), "Load 1 earlier message");
  assert.equal(earlierMessagesLabel(60, 50), "Load 10 earlier messages");
  assert.match(handoffMessageCountSentence(null, 12), /已载入 12 条/);
  assert.match(handoffMessageCountSentence(180, 12), /共 180 条/);
});
```

`lib/session-payload.test.mjs`：

```javascript
import assert from "node:assert/strict";
import test from "node:test";

test("a partial refresh does not wipe a complete tree or known compactions", async () => {
  const { mergeSessionPayload } = await import("./session-payload.ts");
  const previous = {
    leafId: "leaf",
    tree: [{ entry: { id: "root" }, children: [] }],
    treeComplete: true,
    context: { compactions: [{ entryId: "c1", shadowedCount: 4 }] },
  };
  const incoming = {
    leafId: "leaf",
    tree: [{ entry: { id: "tail" }, children: [] }],
    treeComplete: false,
    context: {},
  };
  const merged = mergeSessionPayload(previous, incoming);
  assert.equal(merged.tree[0].entry.id, "root");
  assert.equal(merged.treeComplete, true);
  assert.equal(merged.context.compactions[0].shadowedCount, 4);
});

test("a new leaf replaces a sticky tree", async () => {
  const { mergeSessionPayload } = await import("./session-payload.ts");
  const merged = mergeSessionPayload(
    { leafId: "old", tree: [{ entry: { id: "root" }, children: [] }], treeComplete: true, context: {} },
    { leafId: "new", tree: [{ entry: { id: "tail" }, children: [] }], treeComplete: false, context: {} },
  );
  assert.equal(merged.tree[0].entry.id, "tail");
  assert.equal(merged.treeComplete, false);
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/page-labels.test.mjs lib/session-payload.test.mjs`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现纯函数并接线**

`lib/page-labels.ts` 与 `lib/session-payload.ts` 按第 4.5 节实现，运行时不要 import React。`session-payload.ts` 可以 `import type`。

`hooks/useAgentSession.ts` 顶部增加：

```typescript
import { mergeHasMore, mergeTotalMessages, nextLoadedCount } from "@/lib/page-labels";
import { mergeSessionPayload } from "@/lib/session-payload";
```

`MessageList` 自己 import `earlierMessagesLabel`。`ChatWindow` 自己 import `handoffMessageCountSentence`。

`SessionData` 增加可选字段 `treeComplete?: boolean`。`totalMessages` 的 `useState` 初始值改为 `null`，类型 `number | null`。`tsc` 若在缓存写入处把 `totalMessages` 当成 `number`，改成 `number | null`，不要用 `0` 填未知总数。

删掉 `loadSession` 里在截断守卫**之前**的两处 `setLoadedMessagesCount(d.context.messages.length)`（约 636 和 640 行）。守卫算完 `keeping` 之后再设：

```typescript
const incomingTotal = d.totalMessages === null
  ? null
  : typeof d.totalMessages === "number"
    ? d.totalMessages
    : d.context.messages.length;
const keeping = !includeState && (fullMessageCountRef.current > newCount || missingLiveEntry);
setTotalMessages((prev) => mergeTotalMessages(prev, incomingTotal));
setHasMoreMessages((prev) => mergeHasMore(
  prev,
  d.hasMore ?? false,
  keeping,
  keeping ? fullMessageCountRef.current : d.context.messages.length,
  mergeTotalMessages(totalMessagesRef.current, incomingTotal),
));
setLoadedMessagesCount((prev) => nextLoadedCount(prev, d.context.messages.length, keeping));
```

`totalMessagesRef` 与 state 同步（在设 state 的同一个地方写 ref），这样守卫里不会读到旧闭包。`includeState` 时 `keeping` 为 false，条数按全量响应更新。

- `setData(d)` 改为 `setData((prev) => mergeSessionPayload(prev, d))`。`d` 要带上响应里的 `treeComplete`。
- `loadMoreMessages` 和 `backgroundPreloadAll` 里，`setTotalMessages` 同样走 `mergeTotalMessages`。响应 `totalMessages === null` 时不要用 `d.context.messages.length` 代替。`hasMore` 仍用响应里的布尔值（这两处是在往前翻页，不是 15s 刷新）。
- 客户端缓存 `lib/session-message-cache.ts` 的 `totalMessages` 改成 `number | null`。写入缓存时用合并后的值。

`components/MessageList.tsx` 按钮文字改为 `earlierMessagesLabel(totalMessages, loadedMessagesCount)`。`totalMessages` 的 prop 类型改为 `number | null`。

`components/ChatWindow.tsx` 的 `buildHandoff` 用 `handoffMessageCountSentence(totalMessages, visible.length)` 替换现在那句「父会话共 …」。

- [ ] **Step 4: 确认通过**

Run: `node --experimental-strip-types --test lib/page-labels.test.mjs lib/session-payload.test.mjs`

Expected: PASS。

### Task 7: markdown 前缀切分

**Files:**

- Create: `lib/markdown-prefix.ts`
- Create: `lib/markdown-prefix.test.mjs`
- Test: `lib/markdown-prefix.test.mjs`

- [ ] **Step 1: 写失败测试**

```javascript
import assert from "node:assert/strict";
import test from "node:test";

function assertIdentity(split, source) {
  assert.equal(split.frozen.map((s) => s.text).join("") + split.tail, source);
}

test("streaming slices", async () => {
  const { splitStreamingMarkdown, selectMarkdownSlices } = await import("./markdown-prefix.ts");
  const four = "para one\n\npara two\n\npara three\n\npara four\n";
  const base = splitStreamingMarkdown(four);
  assertIdentity(base, four);
  assert.ok(base.frozen.length >= 1);
  assert.match(base.frozen[0].text, /para one/);
  assert.match(base.tail, /para four/);
  const more = splitStreamingMarkdown(four + " more");
  assert.deepEqual(base.frozen.map((s) => s.text), more.frozen.map((s) => s.text));
  assertIdentity(more, four + " more");

  const open = "one\n\ntwo\n\nthree\n\n```js\nconst x = 1\n";
  const fenced = splitStreamingMarkdown(open);
  assertIdentity(fenced, open);
  assert.equal(fenced.frozen.some((s) => s.text.includes("```")), false);
  assert.match(fenced.tail, /```js/);

  const closed = "```js\nconst x = 1\n```\n\nafter\n\nlast\n";
  const done = splitStreamingMarkdown(closed);
  assertIdentity(done, closed);
  assert.match(done.frozen.map((s) => s.text).join(""), /const x = 1/);
  assert.match(done.tail, /last/);

  const tilde = "~~~\n```\nstill code\n~~~\n\npara\n\nend\n";
  const wave = splitStreamingMarkdown(tilde);
  assertIdentity(wave, tilde);
  assert.match(wave.frozen.map((s) => s.text).join(""), /~~~\n```\nstill code\n~~~/);

  const settled = selectMarkdownSlices(four, false);
  assert.deepEqual(settled.frozen, []);
  assert.equal(settled.tail, four);
  const fused = selectMarkdownSlices("x".repeat(100_001), true);
  assert.deepEqual(fused.frozen, []);
  assert.equal(fused.tail.length, 100_001);
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/markdown-prefix.test.mjs`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

按第 4.6 节实现。`selectMarkdownSlices` 从 `./render-limits` 引入 `MARKDOWN_FUSE_CHARS`。不要 import `streamdown`、`react` 或 markdown parser。

- [ ] **Step 4: 确认通过**

Run: `node --experimental-strip-types --test lib/markdown-prefix.test.mjs`

Expected: PASS。

### Task 8: 接到 Streamdown

**Files:**

- Modify: `components/MarkdownRenderer.tsx`
- Test: `lib/markdown-prefix.test.mjs`（渲染器只接线，不另写组件测试）

- [ ] **Step 1: 接线**

在文件顶部 `import { selectMarkdownSlices } from "@/lib/markdown-prefix";`，并 `import { memo } from "react"`（文件里已有 `useMemo`，把 memo 加进同一行）。

在 `MarkdownRenderer` 里、`shouldUseStreamdown` 为真且将要渲染的那个分支中：

```tsx
const slices = isStreaming ? selectMarkdownSlices(renderedContent, true) : null;
if (slices && slices.frozen.length > 0) {
  return (
    <div className={className} style={style}>
      {slices.frozen.map((block) => (
        <FrozenStreamdown
          key={block.start}
          text={block.text}
          plugins={streamdownPlugins}
          components={streamdownComponents}
        />
      ))}
      {slices.tail ? (
        <Streamdown
          key="tail"
          mode="streaming"
          isAnimating
          plugins={streamdownPlugins}
          components={streamdownComponents}
        >
          {slices.tail}
        </Streamdown>
      ) : null}
    </div>
  );
}
```

`streamdownComponents` 就是现在内联传给 `Streamdown` 的 `components` 对象，提成一个变量，两处共用。`isStreaming` 为 false，或 `frozen.length === 0` 时，走现在的单个 `<Streamdown>`，children 仍是整个 `renderedContent`。流式结束会卸载冻结块，整段用 `mode="static"` 再解析一次。

同文件增加：

```tsx
const FrozenStreamdown = memo(function FrozenStreamdown({
  text, plugins, components,
}: {
  text: string;
  plugins: ReturnType<typeof Object>;
  components: Record<string, unknown>;
}) {
  return (
    <Streamdown mode="static" isAnimating={false} plugins={plugins} components={components}>
      {text}
    </Streamdown>
  );
}, (a, b) => a.text === b.text && a.plugins === b.plugins);
```

比较器忽略 `components` 的身份（它每次渲染都是新对象，里面的 `isStreaming` 在整段流式过程中不变）。插件对象继续用现有的 `streamdownPlugins`：流式时不含 shiki。不要给 `MessageView` 加 prop。

`plugins` 的类型不要写成 `ReturnType<typeof Object>`。从现有 `streamdownPlugins` 的 `useMemo` 推断，或标成 `Parameters<typeof Streamdown>[0]["plugins"]`。以 `tsc` 通过为准。

- [ ] **Step 2: 确认切分测试仍通过，并且 tsc 不报 MarkdownRenderer**

Run: `node --experimental-strip-types --test lib/markdown-prefix.test.mjs && node_modules/.bin/tsc --noEmit --pretty false --incremental false`

Expected: 测试 PASS。`MarkdownRenderer.tsx` 无类型错误。

### Task 9: 基准

**Files:**

- Create: `lib/session-open-budget.ts`
- Create: `lib/session-open-budget.test.mjs`
- Create: `scripts/bench-session-open.mjs`
- Modify: `package.json`（`scripts` 里、`bench:sessions` 那一行下面加 `"bench:session-open": "node scripts/bench-session-open.mjs"`）
- Test: `lib/session-open-budget.test.mjs`

- [ ] **Step 1: 写失败测试**

`lib/session-open-budget.test.mjs` 调用 Task 4 已经写好的 `writeBudgetFixture`。不要再写第二份夹具。

```javascript
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("cold tail stays off the giant line and the cached follow-up reads nothing", async () => {
  const { loadSessionPage } = await import("./tail-session.ts");
  const { tailBudgetViolations } = await import("./session-open-budget.ts");
  const { writeBudgetFixture } = await import("./session-open-budget-fixture.ts");
  const dir = mkdtempSync(join(tmpdir(), "annovibe-budget-"));
  try {
    const fixture = writeBudgetFixture(dir, 1_100_000);
    const page = loadSessionPage({
      filePath: fixture.file, mtime: 1, limit: 50, offset: 0,
      deferThinking: true, deferToolResultImages: true, wantsFullTree: false, cached: null,
    });
    const violations = tailBudgetViolations({
      fileSize: page.stats.fileSize,
      giantLineStart: fixture.giantLineStart,
      stats: page.stats,
      pageJsonBytes: Buffer.byteLength(JSON.stringify(page.page)),
    });
    assert.deepEqual(violations, []);
    // 生产 51MB 会话的 GET 是 761KB 量级（窗口 + 投影树）。这里只锁「远小于文件」。
    assert.ok(Buffer.byteLength(JSON.stringify(page.page)) < fixture.fileSize / 10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

夹具模块在 Task 4 已经落地，本任务只调用它。它只被测试和脚本 import，不进路由。

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/session-open-budget.test.mjs`

Expected: FAIL，`tailBudgetViolations` 或夹具模块不存在。

- [ ] **Step 3: 实现断言和脚本**

`lib/session-open-budget.ts` 按第 4.7 节实现，导入 `TAIL_HEAD_BYTES` 和 `SessionPageStats` 类型。

`scripts/bench-session-open.mjs`：

- 只用 `node:fs`、`node:os`、`node:path`。
- 目录是 `join(tmpdir(), "annovibe-session-open-bench")`。若路径不在 `tmpdir()` 下就 `process.exit(2)`。
- `writeBudgetFixture(dir, 40 * 1024 * 1024)`，调用 `loadSessionPage`（`limit: 50, offset: 0, deferThinking: true, deferToolResultImages: true`）。
- 打印 `mode`、`fileSize`、`bytesRead`、`tailBytesRead`、`headBytesRead`、`bytesParsed`、`tailLowestOffset`、`pageJsonBytes`。
- 打印三行注释，不把它们当断言：
  - `reference response: production 51MB/608-entry GET was 761KB (window, not the file)`
  - `reference disk: cache hit dropped SessionManager.open from about 323ms to 0; this script asserts bytesRead === 0 on a cache follow-up`
  - `reference paint: production first screen was 1.8s; not asserted here`
- 缓存跟进用第一次全量小文件不合适。对这个 40MB 文件：先 `loadSessionPage` 得到 tail；再人工构造不算。脚本第二次用 `limit: 0` 会读全文件，**不要**为了制造 cache 命中去全量打开 40MB。缓存零读由 Task 4 的小文件测试覆盖。脚本只对第一次 tail 调用 `tailBudgetViolations`，非空则打印并 `process.exit(1)`。
- `finally` 删除 tmp 目录。
- 不要 `spawn` `next`，不要设置 `PI_CODING_AGENT_DIR` 到用户主目录。

`package.json` 只加脚本名，不动 `version`。

- [ ] **Step 4: 确认通过**

Run: `node --experimental-strip-types --test lib/session-open-budget.test.mjs lib/tail-session.test.mjs`

Expected: PASS。

然后跑一次脚本（40MB 写盘，给足时间）：

Run: `node scripts/bench-session-open.mjs`

Expected: 退出码 0，输出里 `mode=tail`，`pageJsonBytes` 小于 2000000。

### Task 10: 全量回归

- [ ] **Step 1: 跑全部单测**

Run: `npm test`

Expected: 原有 260 加上本计划的新测试全部 PASS。记下新的总数，不要改 CHANGELOG。

- [ ] **Step 2: 类型检查**

Run: `node_modules/.bin/tsc --noEmit --pretty false --incremental false`

Expected: 无错误。

不要跑 `next build`，不要跑 `npm run smoke:ui`。

---

## 6. 基准预算

| 断言 | 数字 | 对应的已有实测 |
|---|---|---|
| 冷尾读 `stats.mode` | `"tail"` | 首屏不应再为 50 条去 `SessionManager.open` 整文件 |
| `tailLowestOffset > giantLineStart` | 倒读起点落在超长行之后 | 51MB 的大头通常是中间的大工具行，不是最后 50 条 |
| `bytesParsed` | `<= 1_000_000` | 不 `JSON.parse` 那条超长行 |
| `headBytesRead` | `<= 65536` | 思考档 / 首条 user / 版本只看头部 |
| `bytesRead >= fileSize` | 失败 | 「tail 请求不得读全文件」 |
| 页 JSON | `1 .. 2_000_000` 字节，且 `< fileSize / 10` | 生产响应 106.9MB → **761KB**。单测夹具不是那份 51MB 会话，所以不要求等于 761KB |
| 小文件第二次 `loadSessionPage({ cached })` | `mode === "cache"` 且 `bytesRead === 0` | 缓存命中 51MB 约 **323ms → 0**。不断言毫秒 |
| 首屏 1.8s、0 pageerror | 只写在本文 | 生产构建手测。开发期禁止 `next build`，不进单测，不进脚本退出码 |
| `npm test` | 现有 260 + 本计划新增 | 0.8.147 门禁是 260。做完之后总数会变高，不要为了凑 260 删测试 |

单测夹具的超长行是 1.1MB，保证 `npm test` 不用写 40MB。`node scripts/bench-session-open.mjs` 用 40MB，断言同一函数。

---

## 7. 风险与回归

| 场景 | 要求 |
|---|---|
| Fork / Continue | 按钮用的 `entryIds[i]` 与全量 `alignContextWindow` 的同一下标相同。compaction summary 的 id 是真实 compaction id，不是 `:extra:`。`:extra:` 只出现在 summary 前面的 system 行上，那一行不是 Fork 目标。 |
| 分支 | 尾读把窗口内的旁支行放进 `byId`，但 messages 只沿叶子 `parentId`。叶子是文件最后一条非 session 记录（与 `SessionManager._buildIndex` 一致）。换叶子走 `/api/sessions/[id]/context?leafId=`，该路由保持全量，不调用尾读。 |
| 流式中途刷新 | 文件末尾没有换行、且短于 1MB 的半行：`JSON.parse` 失败则跳过，叶子仍是上一条完整记录。客户端已有的 live entry 守卫继续负责「文件还没写下的那条」。超过 `GIANT_LINE_BYTES` 仍无换行：这一次 GET 改走全量，避免为了找上一个换行把整条超长行读完还不够。 |
| 15s / 30s 的 `limit=50` 刷新 | `nextLoadedCount(..., keeping=true)` 不能把已加载 150 条收成 50。`mergeHasMore` 不能在客户端已经 `loaded >= total` 时把按钮又打开。`mergeSessionPayload` 不能用 `treeComplete: false` 覆盖完整树，除非 `leafId` 变了。 |
| `infoOnly` | URL 没有 `limit`，走全量。`messageCount` 仍是精确值。不要为了让它变快改成尾读。 |
| `treeView=full` | 走全量，响应树是未投影的，`tree[i].entry` 仍是缓存里的那批对象。 |
| `includeState` | URL 没有 `limit`，走全量，`hasMore` 按今天的客户端逻辑关掉。 |
| defer | 尾页和全量页都把 `deferThinking` / `deferToolResultImages` 传进同一次 `buildSessionContext`。Task 4 的最后一个测试锁最后一条的 block 数一致。 |
| 思考档 | 后缀里有 `thinking_level_change` 时用它。只有头部有、且中间被超长行挡住时，用头部的值且 `thinkingLevelVerified` 为 false。不要为此读完超长行。模型优先用后缀里最新的 assistant。 |
| compactions 按钮 | 没走到根的尾页去掉 `compactions`，避免「Show N」少算。客户端合并时保留上一份已经知道的数组。`/shadowed` 仍是全量读。 |
| 短会话 | `<= 1MB` 或可见消息少于 `limit`：一次返回全部，`hasMore false`。1MB 以下即使消息很多也走 SDK 全量，树是完整的。 |
| 导出、shadowed、fork 的服务端实现 | 不改。它们继续打开整文件。 |
| 流式 markdown | 历史消息 `isStreaming` 为 false，不切分。`>100k` 仍走纯文本。未闭合 fence 整段留在 streaming Streamdown 里。流式结束卸载冻结块，整段 static 再解析一次。 |
| 虚拟滚动 / turn 折叠 | 不要在执行本计划时顺手做。重新开工条件在第 1 节。 |
