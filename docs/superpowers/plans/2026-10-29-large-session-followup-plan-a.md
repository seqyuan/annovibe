# 大会话后续（尾部读、增量 markdown、渲染窗口）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让现有的 `limit`/`offset` 尾部窗口在冷打开时不再把整份 JSONL 解析进堆，并且只对正在流式增长的那一条 Streamdown 文本重解析最后两个 block。

**Architecture:** 从文件尾按块倒读，小行才 `JSON.parse`，超长行只留行首字段。这些骨架交给 pi 的 `buildContextEntries`（不是自写一份路径算法）得到和全量 context 相同的 id 序列，再按字节把这一页的正文读出来。全量 context 缓存只在没有 `limit` 的请求里写入。Markdown 不自写 parser：用已经在用的 `streamdown` 导出的 `parseMarkdownIntoBlocks` 把稳定前缀交给一个 `mode="static"` 的 Streamdown，正在长的实例只接收最后 2 个 block；流结束后仍渲染一整段。

**Tech Stack:** 不新增依赖。沿用 Node `fs`、pi SDK `1.4.0` 的 `buildContextEntries` / `sessionEntryToContextMessages`、已安装的 `streamdown`（`parseMarkdownIntoBlocks`）。测试是 `node --experimental-strip-types --test`，只加 `lib/**/*.test.mjs`。被测试的模块不能写无扩展名的相对 value import（`node:test` 解析不到 `./foo`），也不能把 import 写成 `./foo.ts`（`tsc` 报 TS5097）。所以 `lib/session-tail.ts` 只 import `fs` 和 `@earendil-works/pi-coding-agent`；`lib/markdown-prefix.ts` 只 import `streamdown`；`lib/session-load-url.ts` 没有任何 value import。不要为了“拆文件”去改 `tsconfig`。

---

## 不变量

下面每一条都是执行时不能改口的约束。测试或路由分支违反任意一条，这一步就不算完成。

1. **协议不变。** 客户端继续用 `?limit=&offset=&deferThinking=1&deferMedia=1`。`offset` 是「从尾部已经拿走的 context 消息条数」，`limit` 缺省或 `<= 0` 表示整份可见 context。不要新增 `tail` / `from` / `truncated` 查询参数。`hasMore`、`totalMessages`、`context.messages`、`context.entryIds` 的含义不变。
2. **小会话不变。** context 消息数小于等于本页 `limit` 且 `offset === 0` 时，响应仍是全部可见消息，`hasMore === false`。不带 `limit` 的请求（以及 `?treeView=full`）仍走今天的全量 `SessionManager.open` + `buildSessionContext`。
3. **页是全量 context 的同一段切片。** 对同一 leaf，尾部路径给出的 `messages` / `entryIds` 必须等于「全量 `buildSessionContext` 结果再按同一 `start/end` 切片」。切口只允许把 `start` 往更老的方向挪到 user 消息（compaction 摘要在界面上就是 user），禁止把 toolResult 留在新页、把发出 toolCall 的 assistant 留在旧页。`end` 不准动，这样下一页用「本页实际返回条数」当新的 `offset` 时，两页相接且不重叠。
4. **`entryIds[i]` 仍和今天的全量路径一样对齐 `messages`。** 普通 entry 一条对应一条消息。compaction 带 `systemMessage` 时，SDK 会吐出 system + summary 两条消息，但现有 `buildSessionContext` 只 push 一个 entry id。尾部路径要复制这个既有行为，不要在这次顺手改成「一条消息一个 id」。
5. **尾部请求禁止写入全量 context 缓存。** `getCachedSessionContext` / `setCachedSessionContext` 里的 `context` 要么是整份可见 context，要么不存在。只含尾页的对象不能写进去。树 LRU 仍只存未投影树；尾部路径新建的树节点是拷贝，不能拿缓存里的 `entry` 对象来填。`tree[i].entry` 仍然不许被修改。
6. **`deferThinking` / `deferMedia` 不改 block 下标。** 尾部路径把 defer 交给现有的 `applyContextDeferral`，不要自己删 block。kernel-plot 的不延迟规则留在 `lib/context-deferral.ts`，这次不改那个文件。
7. **倒读的正确性条件。** 只把文件尾的原始行丢进 `buildSessionContext` 是错的：线性父链和 compaction 的 `firstKeptEntryId` 都可能落在窗口外。允许提前停止的条件是：从叶子沿 `parentId` 走到 `null`，或者路径上已经同时有最新的 compaction 和它的 `firstKeptEntryId`；并且这条路径上已经能决定 thinkingLevel 和 model（见第 4 节）。停得太早时，context id 可能碰巧对，但 thinkingLevel 会变成 `"off"`（pi 在被折叠的前缀里的 `thinking_level_change` 仍然生效）。id 可以在 compaction 边界停，thinking / model 不行。
8. **这些请求继续全量解析，不走尾部提前停止：** `?treeView=full`；不带 `limit` 的 GET；`GET /api/sessions/[id]/context`（leaf 导航）；`/shadowed`；`/export`；fork（SDK 自己读文件）；`/media`。尾部打开之后，展开一张延迟图片仍允许 media 路由在缓存未命中时全量解析那一次。不要在这次改 media。
9. **列表用的 `readFileTail` / `readFileHead`（`lib/session-reader.ts` 约 103、145 行）只负责会话名字。** 不要把它们的窗口加大当成消息分页。超长行不能拼进一个字符串。
10. **渲染窗口。** `MessageList` 的行保持未 memo，`messageRefs` 每次渲染都要重新挂上（`components/MessageList.tsx` 约 185–188 行）。不要加 `@tanstack/react-virtual`，也不要做 turn 分组折叠。`areMessageViewPropsEqual` 这次不改。
11. **Markdown。** 历史消息已经 memo，`> 100_000` 字符已经走 `LongContentPlainText`。增量只作用于 `isStreaming && renderer==="streamdown"` 的那一条。流式结束（`isStreaming === false`）必须回到单个 Streamdown 渲染整段原文，前缀 + 尾部拼接必须等于原文。不要把 deepseek 的自写 incremental parser、zstd、每轮 `agent_settled` 整包重拉、CodePilot 的 300 行硬顶搬进来。
12. **测试与发布边界。** 只加 `lib/**/*.test.mjs`。夹具写在 `os.tmpdir()`，路径包含 `/.pi/agent` 就拒绝。不升 `package.json` 版本，不改 `CHANGELOG.md`，不提交，不跑 `next build`。`npm test` 和 `node scripts/bench-session-open.mjs` 可以跑。

---

## 1. 决策表

数字来自 `CHANGELOG.md` 顶部 v0.8.147 和 `docs/plans/2026-10-28-large-session-cross-repo-review.md` 第 8 节的实施记录。第 3 节是落地前的旧现状，不能拿来当现在的代码。

| 项 | 决定 | 依据 | 重新开工的条件 |
|---|---|---|---|
| 虚拟滚动（旧 P2-12） | **不做** | 0.8.147 生产构建手工实测：51MB / 608 entry 首屏 1.8s、0 pageerror；13MB / 180 条 Load earlier 50→100→150 正常。`MessageView` 已白名单 memo，delta 已 40ms 合并（约 100 次/s → ≤25）。`MessageList` 约 248 行已经对 user/assistant 行加了 `content-visibility: auto`。行本身不能 memo（不变量 10）。50 条窗口再加动态测高的虚拟列表，解决不了现在的热点，还会和 `messageRefs`、贴底滚动打架。 | 本次尾部读落地之后，在生产构建里对「消息已经在内存、没有网络」的当前窗口做 profile：滚动或首屏脚本长任务仍超过 200ms，并且单页因为对齐被撑过 200 条。先调已经存在的 `content-visibility`。只有那时才允许重新评估虚拟滚动，并在新方案里写明为什么 50 条窗口不够。这次禁止加 `@tanstack/react-virtual`。 |
| turn / 中间过程分组折叠（旧 P1-9） | **不做** | 工具输出已经折叠为 10 行 / 8k，展开 200k 分块；`>100k` 已退化为纯文本。折叠会把 assistant/tool 行从 `refIdx` 里拿掉，并改变 Fork / Continue 所在的那一行。0.8.147 没有「单个 user turn 的 DOM」超标数据。旧文档说先折叠再虚拟化，实测不支持先做其中任何一个。 | 同一次生产构建 profile 显示：工具输出保持折叠的前提下，单个 user turn 里的 tool 行仍让该页脚本超过 200ms。折叠只能包住该 turn 的 assistant/tool 行，user 行必须留在外面（Fork 还在这行上），`entryIds` 顺序不变。那是另一份方案，不要和本文件的尾部读捆在一起做。 |
| 服务端尾部分页 + 反向读 JSONL（旧 P1-7、P1-8） | **做** | `app/api/sessions/[id]/route.ts` 约 100–113 行仍在全量 `buildSessionContext` 之后才 `slice`。0.8.147 去掉的 323ms 只是缓存命中时的第二次 `SessionManager.open`；缓存未命中仍解析整文件。另外 `hooks/useAgentSession.ts` 约 1674 行的挂载请求是 `?includeState`，不带 `limit`，所以首屏根本没用上已经写好的 50 条窗口。倒读解决的是堆里的正文，不是再发明一套分页。 | 不适用（本文件就做这项）。 |
| markdown 增量（旧 P1-10） | **缩小做** | 热点只剩正在流式的那一条。历史行已 memo。`components/MessageViewBlocks.tsx` 约 241–247 行对 assistant 文本使用 `renderer="streamdown"`。`components/MarkdownRenderer.tsx` 约 678–689 行把整段字符串交给一个 Streamdown。streamdown 2.5 虽然按 block `memo`，但父组件在 `children` 变化时仍会对整段做 `marked` 词法分析；我们每次渲染还传入新的 `components` 对象。`>100k` 已走 `LongContentPlainText`，不要再包一层。不要移植 deepseek `incremental.ts`。 | 不适用（本文件做缩小后的这一版）。 |
| 打开大 session 的基准（旧 P2-14） | **做，但去掉浏览器帧时间** | `scripts/bench-sessions.mjs` 只打 `GET /api/sessions` 列表，而且会拉起 `next start`，要求事先 `next build`。开发期禁止 `next build`。0.8.147 的 1.8s 是生产构建手工首屏，不能写进无头单测。761KB 和 323ms 用「投影后中间节点不带正文」和「缓存命中 `bytesRead === 0`」来锁，不把这两个数当成计时阈值。 | 不适用。 |

P1-11（服务端再截一刀 tool result）、P2-13（minimap 大纲）、P2-15（microcompact / spill）不在本文件里。

---

## 2. 不做的事

- 不加 npm 依赖，不加 `@tanstack/react-virtual`。
- 不做 turn 分组、`ProcessDetailsGroup`、按 turn 卸载子行。
- 不改 `components/MessageList.tsx` 的行 memo 策略，不改 `areMessageViewPropsEqual`。
- 不新增查询参数，不把 `offset` 改成字节偏移或 entry id 游标。
- 不把尾页写入 `setCachedSessionContext`。
- 不改 `/context`、`/shadowed`、`/export`、`/media`、fork、`?treeView=full` 的全量解析。
- 不改 `lib/context-deferral.ts`、`lib/project-tree.ts`、`lib/render-limits.ts` 的阈值。
- 不复用 `readFileTail` 做消息窗口。
- 不自写 markdown parser，不在流式过程中把整段 innerHTML 重写，不在 `agent_settled` 时整包重拉历史。
- 不引入 zstd、fork 物理复制、300 行内存硬顶、`tailTrimmedRef`。
- 不改版本号、`CHANGELOG.md`、`AGENTS.md`。不提交。不跑 `next build`。
- 不碰 `~/.pi/agent`。夹具只放 `os.tmpdir()`。
- 不把 `backgroundPreloadAll` 留成「1.5 秒后把历史拉完」。挂载改走 50 条窗口之后，这个函数会把窗口废掉，必须删掉调用和函数体。

---

## 3. 文件地图

| 文件 | 责任 |
|---|---|
| `lib/session-tail.ts`（新建） | 倒读、超长行骨架、提前停止、调用 SDK 得到 context id、角色转换、页对齐、尾页组装、骨架缓存。不 import 其它本地 ts 模块。 |
| `lib/session-tail.test.mjs`（新建） | 半行、空文件、超长行不进堆、compaction 提前停止、thinkingLevel、页相接、缓存不被尾页污染。 |
| `lib/session-load-url.ts`（新建） | `limit`/`offset`/`includeState`/`treeView`/`infoOnly` 的分类，挂载 URL，以及「Load earlier 之后刷新不准把窗口打回 50 条」。 |
| `lib/session-load-url.test.mjs`（新建） | 锁住协议，防止执行时再加一套 `?tail=`。 |
| `lib/markdown-prefix.ts`（新建） | 用 `parseMarkdownIntoBlocks` 冻结前缀。 |
| `lib/markdown-prefix.test.mjs`（新建） | 拼接守恒、未闭合 fence、流式结束整段、超过 100k 不拆。 |
| `lib/session-reader.ts`（修改） | `buildSessionContext` 的消息投影改调用 `projectProducingMessages`，避免两套 compaction 文案。倒读逻辑不放进这个文件。 |
| `app/api/sessions/[id]/route.ts`（修改） | `classifySessionRead === "tail"` 时走 `resolveSessionTailPage`，不 `setCachedSessionContext`。`info` / `full` / `raw-tree` 保持现有响应形状。 |
| `hooks/useAgentSession.ts`（修改） | 挂载的 `includeState` 请求带上 `limit=50&offset=0`；`hasMore` 以服务端为准；删掉自动拉完全部历史；Load earlier 之后刷新不得截断。 |
| `components/MarkdownRenderer.tsx`（修改） | 仅 streamdown 且正在流式时拆前缀。流结束恢复单个 Streamdown。 |
| `scripts/bench-session-open.mjs`（新建） | tmp 夹具上的字节预算。不启动 Next。 |
| `package.json`（修改） | 只加 scripts 项 `bench:session-open`。不改 `version`。 |

---

## 4. API 与算法

### 4.1 倒读

```ts
export const JSONL_CHUNK_BYTES = 256 * 1024;
export const SKELETON_INLINE_MAX_BYTES = 64 * 1024;
export const SKELETON_PREFIX_BYTES = 8 * 1024;

export interface BackwardLine {
  byteOffset: number;
  byteLength: number;
  /** 行不超过 SKELETON_INLINE_MAX_BYTES 时才有。 */
  bytes?: Buffer;
  /** 更长的行：行首的合法 UTF-8，不超过 SKELETON_PREFIX_BYTES。 */
  prefix?: string;
}

export interface BackwardReadStats {
  bytesRead: number;
  fileSize: number;
  reachedStart: boolean;
  maxRetainedBytes: number;
  chunkBytes: number;
}

export function readLinesBackward(
  filePath: string,
  onLine: (line: BackwardLine) => "stop" | "continue",
  options?: { chunkBytes?: number },
): BackwardReadStats;
```

`onLine` 的顺序是**从文件尾往文件头**。空行跳过。函数不抛 JSON 错误（它不解析 JSON）。

步骤：

1. `size === 0`：`reachedStart = true`，`bytesRead = 0`，不调用 `onLine`。
2. `cursor` 从 `size` 开始，每次往前读 `chunkBytes`（默认 `JSONL_CHUNK_BYTES`）。`bytesRead` 累加实际 `readSync` 的字节。`maxRetainedBytes` 是函数自己分配过的最大 `Buffer`，含 `Buffer.concat` 和 `Buffer.alloc(chunkBytes)`。禁止把这个数报小。
3. 在当前块里从右往左找 `0x0a`。两个换行之间是完整行，立刻 `onLine`。文件末尾没有换行时，最后一段仍是完整行（EOF 就是行尾）。`onLine` 返回 `"stop"` 就马上 return，**不要**再为了补全块开头的半行而继续往前读。
4. 块的最左边、在第一个换行之前的字节，是更早一行的尾巴。`cursor > 0` 时它不完整。若这段尾巴的长度 `<= SKELETON_INLINE_MAX_BYTES`，留到下一块（更早的字节）前面拼起来。拼完再按第 3 步切。
5. 尾巴已经超过 `SKELETON_INLINE_MAX_BYTES`，或下一块拼上去会超过：进入超长行模式。记下该行的独占结尾偏移 `lineEnd`。继续按块往前读，**块内容读完即丢**，只找 `0x0a`。找到后 `lineStart` 是换行的下一字节；扫到文件头还没有换行，则 `lineStart = 0`。然后 `pread` 行首最多 `SKELETON_PREFIX_BYTES`，用 `utf8Prefix` 截成合法 UTF-8，`onLine({ byteOffset: lineStart, byteLength: lineEnd - lineStart, prefix })`。不要把整行放进一个 `Buffer` 或字符串。这一行的中间字节已经算进 `bytesRead`，不要再整行读第二次。
6. `utf8Prefix`：从截断点往回最多 3 字节，取能 `Buffer.from(s).equals(原切片)` 的最长前缀，避免半个 emoji 变成 U+FFFD 把 JSON 弄脏。
7. 读到 `cursor === 0` 时 `reachedStart = true`。块边界切在行中间不是错误，半行不能 `JSON.parse`。

### 4.2 骨架和提前停止

```ts
export interface EntrySkeleton {
  byteOffset: number;
  byteLength: number;
  id: string;
  parentId: string | null;
  type: string;
  timestamp: string;
  role?: string;
  firstKeptEntryId?: string;
  hasSystemMessage?: boolean;
  provider?: string;
  modelId?: string;
  thinkingLevel?: string;
  customType?: string;
  name?: string;
  /** 行被完整 JSON.parse 时保留，供 SDK 原样使用。超长行没有这个字段。 */
  entry?: SessionEntry;
  deferredBody: boolean;
}

export interface SkeletonReadStats extends BackwardReadStats {
  bodyBytesParsed: number;
}

export interface SkeletonRead {
  /** 文件顺序，最老的在前。不含 type==="session" 的头。 */
  skeletons: EntrySkeleton[];
  header: { id?: string; cwd?: string; timestamp?: string; parentSession?: string } | null;
  stats: SkeletonReadStats;
}

export function readSessionSkeleton(
  filePath: string,
  options?: { chunkBytes?: number },
): SkeletonRead;

/** 文件顺序（最老在前）。叶子是数组最后一条。true 才允许停止倒读。 */
export function skeletonSuffixIsEnough(skeletons: readonly EntrySkeleton[]): boolean;
```

解析规则：

- `byteLength <= SKELETON_INLINE_MAX_BYTES` 且 `bytes` 存在：`JSON.parse`。失败则跳过该行（与 SDK `parseSessionEntryLine` 一样）。成功则 `bodyBytesParsed += byteLength`，`entry` 为解析结果，`deferredBody = false`。
- 否则只扫 `prefix`（第 4.3 节）。扫全了 id、type，message 还有 role，compaction 还有 `firstKeptEntryId`，就 `deferredBody = true`，**不**把整行算进 `bodyBytesParsed`。缺字段就 `pread` 整行并 `JSON.parse`，这一行算进 `bodyBytesParsed`。这是正确性兜底，夹具里的超长行必须把 `role` / `provider` / `model` 放在 `content` 前面，避免误触发。
- `type === "session"` 当作 header，不进 `skeletons`。
- 另外始终从偏移 0 读到第一个换行（最多 8KB）拿 header。这几十字节算进 `bytesRead`。不要为了 header 去读中间的超长行。

`readSessionSkeleton` 在每解析完一条（从尾向头）之后调用 `skeletonSuffixIsEnough`。返回 true 就停止，半行尾巴不要再追。

提前停止必须同时满足：

1. **路径闭合。** 以当前已读到的最后一条 entry（文件顺序的最后一条，含末尾的 `session_info`）为叶子，沿 `parentId` 走。走到 `parentId === null`，或者路径上已有 compaction 且 `firstKeptEntryId` 也在已读集合里。缺父节点且 compaction 条件不满足，就继续读。
2. **thinkingLevel 已知。** 从叶子往根看，遇到的第一个 `thinking_level_change` 才是赢家（SDK `getSessionContextSettings` 是后写覆盖，离叶子最近的那次）。截断在 compaction 处的路径里如果还没有 `thinking_level_change`，不能停，否则结果是 `"off"`，而全量路径可能是 `"high"`。走到根都没有，结果就是 `"off"`，这时可以停。
3. **model 已知。** 同样，离叶子最近的 assistant（`provider` + `model`）或 `model_change` 才是赢家。截断路径里一个都没有，就继续读。走到根都没有，model 为 null，可以停。

有环时用 `seen` 集合停住，不要死循环。环不等于 thinking 已知。

会话名：倒读时遇到的第一条 `session_info` 就是文件里最后一条，空名字表示清除（与 `lib/session-name.ts` 的 `getSessionNameFromEntries` 一致）。倒读范围内没有 `session_info` 时，只再看 header 那一行附近 8KB，不要为了名字扫完整文件。

### 4.3 行首扫描

只用于超长行的前缀。短行走 `JSON.parse`。

```ts
export interface ScanResult {
  fields: Record<string, string | null>;
  message: Record<string, string | null>;
  ended: boolean;
}

export function scanTopLevelFields(prefix: string): ScanResult;
```

扫描器是一个只认 JSON 标点的状态机，不是正则：

- 只记录根对象深度 1 的键：`type`、`id`、`parentId`、`timestamp`、`firstKeptEntryId`、`provider`、`modelId`、`thinkingLevel`、`customType`、`name`、`fromId`。`parentId: null` 记为 `null`，不要记成字符串 `"null"`。
- 键为 `message` 的对象里，只记录深度 2 的 `role`、`provider`、`model`、`toolCallId`。
- 字符串要处理 `\"`、`\\`、`\n`、`\uXXXX`。前缀在字符串中间结束就返回已收集的字段，`ended = false`。
- `content` 里面出现的 `"id":"fake"` 是字符串内容或更深的键，不能覆盖深度 1 的 `id`。
- 深度 1 的 `id` 或 `type` 缺失，或 `type==="message"` 但没有 `role`，或 `type==="compaction"` 但没有 `firstKeptEntryId`：调用方整行 `JSON.parse`。

### 4.4 交给 SDK 的 context id

不要重写 `buildContextEntries`。pi 1.4 的行为（已对照 `node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js`）：

- 从叶子沿父链走到根。
- 路径上没有 compaction：整条路径都在。
- 有 compaction：结果是 `[compaction]` + 从 `firstKeptEntryId` 到 compaction 之前（跳过 `message.role==="system"`）+ compaction 之后的路径。
- `sessionEntryToContextMessages`：`message`（含 `bashExecution`、`toolResult`）、`custom_message`、`summary` 非空的 `branch_summary`、`compaction` 各产生消息。`model_change`、`thinking_level_change`、`session_info`、`label`、`custom`、`context_edit` 不产生消息。本次不要给尾部路径新加 `context_edit` 替换；全量路径今天也没有做这件事。

```ts
export function skeletonsToSdkEntries(skeletons: readonly EntrySkeleton[]): SessionEntry[];

export function contextProducingIds(
  entries: readonly SessionEntry[],
  leafId?: string | null,
): string[];

export function contextSettingsFromEntries(
  entries: readonly SessionEntry[],
  leafId?: string | null,
): { thinkingLevel: string; model: { provider: string; modelId: string } | null };
```

`skeletonsToSdkEntries`：有 `entry` 就原样用。没有就造最小对象：

- `message`：`{ type, id, parentId, timestamp, message: { role, content: role === "assistant" || role === "toolResult" ? [] : "" } }`。`role === "assistant"` 时带上 `provider` / `model`。
- `compaction`：`{ summary: "", firstKeptEntryId, tokensBefore: 0, systemMessage? }`。
- `branch_summary`：短行必须用真实 `entry`（空 summary 不能算进 context）。超长行前缀里看不到非空 summary 就不要虚构一条。
- `thinking_level_change` / `model_change` / `custom_message` / `session_info` 带上对应标量字段。

`contextProducingIds` = `buildContextEntries` 之后滤掉 `sessionEntryToContextMessages(entry).length === 0`，保留 id 顺序。

**必须有的对照（写进测试，不要只相信本文）：** 全量 entries 的 producing id，等于「删掉 `firstKeptEntryId` 之前、且路径在 firstKept 处被截断」的那一段 entries 的 producing id。同一夹具上，全量 `buildSessionContext(...).thinkingLevel` 为 `"high"` 时，截断集合的 thinkingLevel 是 `"off"`。所以 id 可以停，thinking 不行。

`contextSettingsFromEntries` 复刻 SDK 那 15 行：沿**完整父链**从根走到叶，`thinking_level_change` 覆盖 thinking，`model_change` 和 assistant 消息覆盖 model，后写赢。默认 thinking 是 `"off"`，默认 model 是 `null`。调用方只有在 `skeletonSuffixIsEnough` 为真时才能相信截断集合上的结果。

### 4.5 消息投影（全量路径和尾部路径共用）

```ts
export function projectProducingMessages(
  entriesInContextOrder: readonly SessionEntry[],
  mapMessage?: (message: AgentMessage) => AgentMessage,
): { messages: AgentMessage[]; entryIds: string[] };
```

对 `contextProducingIds` 给出的每条 entry，按这个顺序（从 `lib/session-reader.ts` 的 `buildSessionContext` 搬过来，全文件只留这一份）：

1. `sessionEntryToContextMessages(entry)`。长度为 0 的 entry 不会出现在输入里；如果出现了，跳过。
2. **每个 entry 只 `entryIds.push(entry.id)` 一次**，哪怕它产生两条消息。
3. `role === "compactionSummary"` 变成 user，正文是  
   `` `*The conversation history before this point was compacted into the following summary:*\n\n${summary ?? ""}` ``。
4. `role === "branchSummary"` 变成 `role: "custom"`、`customType: "branch-summary"`、`display: true`，正文是  
   `` `*The conversation briefly explored another branch and returned with this summary:*\n\n${summary ?? ""}` ``。
5. 其它消息先交给 `mapMessage`。`buildSessionContext` 传入的函数是 `(m) => applyContextDeferral(normalizeToolCalls(m), options)`。尾部路由传同一个组合。默认 `mapMessage` 是恒等函数，方便单测只锁文案。

`lib/session-reader.ts` 的 `buildSessionContext` 改为：producing id → 按 id 取出原始 entry → `projectProducingMessages`。thinkingLevel、model、compaction 的 `shadowedCount` 循环留在 `buildSessionContext`（它手里有全量 entries）。不要在 `session-tail.ts` 里 import `session-reader.ts`（环）。`session-reader.ts` import `session-tail.ts` 是允许的，因为单测不加载 `session-reader.ts`。

### 4.6 页对齐

```ts
export function projectedRolesForAlignment(entriesInContextOrder: readonly SessionEntry[]): string[];

export function sliceAlignedPage(
  roles: readonly string[],
  offset: number,
  limit: number,
): { start: number; end: number; hasMore: boolean };
```

`projectedRolesForAlignment` 和 `projectProducingMessages(...).messages` 等长。compaction 无 `systemMessage` 时角色是 `"user"`；有则先 `"system"` 再 `"user"`。`branch_summary` 和 `custom_message` 是 `"custom"`。`bashExecution` 保持 `"bashExecution"`。`toolResult` 保持 `"toolResult"`。

`sliceAlignedPage`：

- `limit <= 0`：`{ start: 0, end: roles.length, hasMore: false }`。这只给单测兜底。路由在 `limit <= 0` 时不调用它，而走全量分支。
- `end = max(0, roles.length - offset)`。`end === 0` 时返回空页，`hasMore = false`。
- `rawStart = max(0, end - limit)`。
- 若 `roles[start] !== "user"`，`start` 减 1，直到 `start === 0` 或 `roles[start] === "user"`。`end` 不动。
- `hasMore = start > 0`。不要再用 `offset + limit < total`。对齐把整段历史都包进这一页时，`hasMore` 必须是 false，否则客户端会再请求一页空数据还闪一下 “Load earlier”。
- 安全起点只有 `"user"`（含 compaction 摘要）。`"assistant"`、`"toolResult"`、`"bashExecution"`、`"custom"`、`"system"` 都要往前并进同一页。这样 toolResult 会和它前面的 assistant（toolCall 在 assistant 正文里）以及该 turn 的 user 在同一页。

客户端下一次请求的 `offset` 是已经拿到的消息条数，不是 `limit`。因此第一页因对齐返回 62 条时，下一页的 `offset` 是 62，`end` 正好是上一页的 `start`。

从 `offset = 0` 开始循环：每页 `nextOffset = offset + (end - start)`，直到 `hasMore === false`。这些 `[start, end)` 必须首尾相接，并且正好覆盖 `[0, roles.length)` 一次。这是第 5 节的属性测试。

`totalMessages` 是对齐前的角色数组长度（也就是全量 context 的 `messages.length`），不是文件里的 entry 条数，也不是本页条数。

### 4.7 尾页组装与缓存

```ts
export interface ResolveTailInput {
  filePath: string;
  /** 调用方已经 stat 过。与全量缓存的 mtime 比较由调用方做完，只在命中时传入 cachedFull。 */
  cachedFull?: {
    messages: AgentMessage[];
    entryIds: string[];
    thinkingLevel: string;
    model: { provider: string; modelId: string } | null;
    compactions?: { entryId: string; shadowedCount: number }[];
  } | null;
  offset: number;
  limit: number;
  /** 路由传入。尾部模块不 import context-deferral / normalize。 */
  mapMessage?: (message: AgentMessage) => AgentMessage;
  chunkBytes?: number;
}

export interface ResolveTailResult {
  messages: AgentMessage[];
  entryIds: string[];
  totalMessages: number;
  hasMore: boolean;
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
  /** 本页 entryIds 含 compaction 时才带；未知时省略，不要填 0。 */
  compactions?: { entryId: string; shadowedCount: number }[];
  skeletons: EntrySkeleton[];
  name?: string;
  header: SkeletonRead["header"];
  firstMessage: string;
  stats: SkeletonReadStats;
  /** 恒为 "none"。路由见到其它值就当 bug。 */
  cacheWrite: "none";
  source: "full-cache" | "skeleton-cache" | "scan";
}

export function resolveSessionTailPage(input: ResolveTailInput): ResolveTailResult;

export function clearSessionTailCacheForTests(): void;

export function tailReadWithinBudget(
  stats: { bytesRead: number; bodyBytesParsed: number; maxRetainedBytes: number },
  fileSize: number,
  hugeBytes: number,
  chunkBytes?: number,
): boolean;
```

`resolveSessionTailPage`：

1. `cachedFull` 存在：用它的 `messages` 做角色数组和对齐，`slice` 消息和 `entryIds`（同一 start/end）。`mapMessage` 作用在**切片的拷贝**上。缓存对象里的 thinking 文本必须保持原样（`applyContextDeferral` 本来就会拷贝被改过的消息；单测要锁住缓存那份没被改）。`stats.bytesRead = 0`，`stats.bodyBytesParsed = 0`，`source = "full-cache"`。不读文件。这就是 0.8.147 把 51MB 上约 323ms 的重复 `open` 变成 0 的那条路径，尾部请求不准把它退回去。
2. 否则查骨架缓存：`globalThis.__annovibeSessionTailSkeleton`，key 是 `filePath + mtimeMs + size`。命中则只 `pread` 本页需要的行（见下）并 `JSON.parse`。`source = "skeleton-cache"`。`bytesRead` 只计这些 `pread`。
3. 否则 `readSessionSkeleton`，写入骨架缓存，`source = "scan"`。缓存值是骨架和 header，不是 `SessionContext`。不要调用 `setCachedSessionContext`。本函数也碰不到那个缓存，所以用返回值 `cacheWrite: "none"` 让路由无法写错。
4. `contextProducingIds(skeletonsToSdkEntries(skeletons), leafId)`，leaf 是骨架最后一条的 id。
5. `projectedRolesForAlignment` 用同一批 SDK entry（短行是真 entry；超长行是 stub）。`sliceAlignedPage`。
6. 本页 id：按消息下标取。一个 entry 对应多条消息时（compaction + systemMessage），这些消息下标都算本页，该 entry 要加载正文。然后 `pread` 这些行，`JSON.parse`，按 context 顺序交给 `projectProducingMessages`。`entryIds` 用投影结果的 `entryIds`，再按消息切片的相对位置对齐——实现时直接对「全量 producing entry 投影出的 messages/entryIds」做 slice 会和全量路径一致；尾部路径没有全量正文，所以只投影本页 entry，但 `entryIds` 的生成规则必须与 `projectProducingMessages` 相同（每个 entry 一个 id，消息可能更多）。单测用无 `systemMessage` 的夹具时两边长度相等；另有一条夹具专门锁住不等长。
7. `firstMessage`：context 里第一条 `role === "user"` 的正文。它若在本页之外（例如 compaction 摘要），`pread` 那一条（compaction 行很小）。不要为了它去解析被折叠的超长行。
8. `compactions`：本页 `entryIds` 含有 compaction id 时，`shadowedCount` 等于该 compaction 的 `firstKeptEntryId` 之前、路径上 `type === "message"` 的条数（与 `buildSessionContext` 现在的循环一致）。提前停止没有读到那些行时，为了计数可以再做一次**丢弃正文**的倒读或正读，直到 `firstKept` 之前的消息都数到，但 `bodyBytesParsed` 不得因此加上超长行。本页不含 compaction id 时省略 `compactions`。0.8.147 的首屏尾页（compaction 之后还有超过 50 条）走不到这个计数。
9. 骨架缓存最多 16 个文件，按 mtime/size 失效。`clearSessionTailCacheForTests` 清空 `globalThis` 上的这个桶。每个测试的 `before` 都调用它。

`tailReadWithinBudget`：

```ts
stats.bodyBytesParsed < hugeBytes
  && stats.bytesRead <= fileSize - hugeBytes + (chunkBytes ?? JSONL_CHUNK_BYTES)
  && stats.maxRetainedBytes <= (chunkBytes ?? JSONL_CHUNK_BYTES) + SKELETON_PREFIX_BYTES
```

含义：超长行的正文没有被 `JSON.parse`；倒读最多多吃一块（块边界会切进超长行的尾巴）；内存里没有整行。

未压缩的线性会话没有 compaction，冷读必须扫到文件头才能知道 `totalMessages` 和 thinking。这时 `bytesRead` 可以等于 `fileSize`，但 `bodyBytesParsed` 仍然只能是本页小行，`maxRetainedBytes` 仍然受块大小限制。热骨架缓存上的第二次尾页请求必须让 `bytesRead` 落回本页 `pread`。

### 4.8 路由分类与客户端 URL

```ts
export type SessionReadKind = "info" | "raw-tree" | "full" | "tail";

export function classifySessionRead(input: {
  infoOnly: boolean;
  includeState: boolean;
  treeViewFull: boolean;
  /** 缺省、NaN、或 <= 0 都当作 0。 */
  limit: number;
}): SessionReadKind;

export function sessionFetchPath(
  sessionId: string,
  mode: "mount" | "page",
  offset?: number,
): string;

export function shouldKeepLoadedWindow(
  loadedEarlier: boolean,
  missingLiveEntry: boolean,
): boolean;
```

`classifySessionRead`：

- `infoOnly && !includeState` → `"info"`（即使同时带了 `limit`）。
- `treeViewFull` → `"raw-tree"`。
- `limit > 0` → `"tail"`。`includeState` 可以同时为真，状态块照旧附加，消息仍是尾页。
- 其它 → `"full"`。`Number("foo")` 是 NaN，现有 `Math.max(1, Math.min(200, NaN))` 仍是 NaN，`limit > 0` 为假，所以坏参数继续走全量。不要“修好”这个 NaN。

`sessionFetchPath`：

- `mount` → `/api/sessions/${encodeURIComponent(sessionId)}?includeState&limit=50&offset=0&deferThinking=1&deferMedia=1`
- `page` → 同一路径，无 `includeState`，`offset` 默认 0，其余相同。
- 两种模式都有 `limit=50`。都没有 `tail=`。

`shouldKeepLoadedWindow(loadedEarlier, missingLiveEntry)` 为真时，刷新不准用 50 条响应替换已经 Load earlier 过的列表（只更新 `totalMessages` / `hasMore`）。仅因对齐而比 50 稍长的第一页，`loadedEarlier` 仍是 false。

### 4.9 树

尾部响应仍要带投影树（`BranchNavigator` 读 `data.tree`）。

```ts
export function treeFromSkeletons(skeletons: readonly EntrySkeleton[]): SessionTreeNode[];
```

把 `skeletonsToSdkEntries` 的结果按 `lib/session-reader.ts` 里 `buildTree`（约 376–409 行）组树：label 照旧叠到目标上，父节点缺失就当根，子节点按 timestamp 排序。每个节点的 `entry` 是浅拷贝（`{ ...entry }`，message 也浅拷贝），不是骨架或缓存里的那个对象。路由再调用现有的 `projectTreeForResponse`。不要把这棵树写进全量缓存。`?treeView=full` 不走这里。

### 4.10 Markdown 前缀

streamdown 的 `parseMarkdownIntoBlocks` 用 `marked` 的 `token.raw`，拼接后等于原文（已用 `hello\n\nworld`、未闭合 fence、`# a/# b/# c` 核对过）。未闭合的 `` ``` `` 会整段留在最后一个 block 里。

```ts
export const UNSTABLE_TAIL_BLOCKS = 2;
export const MARKDOWN_PREFIX_MIN_CHARS = 2048;
/** 与 lib/render-limits.ts 的 MARKDOWN_FUSE_CHARS 相同。单测两边互相比。 */
export const MARKDOWN_PREFIX_FUSE_CHARS = 100_000;

export interface MarkdownPrefixState {
  prefix: string;
  tail: string;
  frozenBlockCount: number;
  /** 这一次实际交给 parseMarkdownIntoBlocks 的字符数。没调用就是 0。 */
  lexedChars: number;
}

export function isSafeFrozenPrefix(prefix: string): boolean;

export function nextMarkdownPrefix(
  previous: MarkdownPrefixState | null,
  content: string,
): MarkdownPrefixState;

export function markdownRenderPlan(
  content: string,
  previous: MarkdownPrefixState | null,
  opts: { isStreaming: boolean; gallery: boolean },
): { mode: "single" | "split"; state: MarkdownPrefixState | null; prefix: string; tail: string };
```

`isSafeFrozenPrefix`：用行扫描，忽略 fence 内部。fence（`` ``` `` 或 `~~~`，CommonMark 允许最多 3 个空格缩进）必须成对关闭；`` $$ `` 的个数必须是偶数。这是安全阀，不是第二个 parser。

`nextMarkdownPrefix`：

1. `content.length <= MARKDOWN_PREFIX_MIN_CHARS` 或 `> MARKDOWN_PREFIX_FUSE_CHARS`：`{ prefix: "", tail: content, frozenBlockCount: 0, lexedChars: 0 }`。不调用 streamdown。
2. 没有可用的 `previous.prefix`，或 `content` 不是以它开头（用户截断、换了一条消息）：对全文 `parseMarkdownIntoBlocks`。`blocks.join("") !== content` 就放弃拆分，`tail = content`。否则冻结 `blocks.slice(0, -2)`，最后 2 块是 tail。前缀短于 `MARKDOWN_PREFIX_MIN_CHARS`、`isSafeFrozenPrefix` 失败、或 tail 为空：不拆。`lexedChars = content.length`。
3. `content` 以 `previous.prefix` 开头：只对 `content.slice(prefix.length)` 做 `parseMarkdownIntoBlocks`。拼接必须等于这块切片，且 `isSafeFrozenPrefix(previous.prefix)`。tail 块数 `<= 2` 时前缀不变。多于 2 时，多出来的完整块（去掉末尾 2 块）追加进前缀，新前缀仍要通过 `isSafeFrozenPrefix`，并且 `prefix + tail === content`。`lexedChars` 是切片长度，不是全文长度。任一步失败就退回第 2 步。
4. 流式追加一个字符时，前缀字符串应保持不变，`lexedChars` 应远小于全文。这是单测，不是注释。

`markdownRenderPlan`：`!isStreaming` 或 `gallery` 或超长 → `{ mode: "single", state: null, prefix: "", tail: content }`。否则调用 `nextMarkdownPrefix`；`prefix === ""` 时 `mode` 仍是 `"single"`。`gallery === true` 时不要拆，因为图片画廊预处理会跨行改写。

组件侧（`MarkdownRenderer`，只在 `shouldUseStreamdown` 时）：

- `isStreaming === false`：一个 `<Streamdown mode="static">`，children 是整段 `renderedContent`（和今天非流式一样，含 Shiki）。不要留着上一次的前缀。
- `isStreaming === true` 且 plan 是 `split`：两个兄弟。`key="frozen"` 的那个 `mode="static"` `isAnimating={false}`，children 是前缀，plugins 用**当前流式**那份（无 Shiki，避免流式中途突然高亮）。`key="live"` 的那个 `mode="streaming"`，children 只有 tail。key 固定，避免前缀出现时 React 把正在流的那份复用成 static。
- 流式中的 `autolinkFileLineRefs`：前缀和 tail 分开跑。切口在 fence 外，行内自动链接不会跨过切口。流结束后对整段跑一次，和历史消息一致。
- `enableImageGallery` 时不拆。
- 用户消息默认仍是 `react-markdown`，不要给那条路径做增量。

两个 Streamdown 根节点在流式期间可能多出一条缝。这是流式中的代价。`isStreaming` 变为 false 的那一帧必须回到单个 Streamdown，缝消失，结果与历史消息同一条渲染路径。

---

## 5. 任务

每一步的命令都从仓库根目录跑。失败时期望是 `ERR_MODULE_NOT_FOUND` 或断言失败，而不是语法错误。不要 git commit。

### Task 1: 倒读完整行

**Files:**

- Create: `lib/session-tail.ts`
- Create: `lib/session-tail.test.mjs`

- [ ] **Step 1: 写会失败的测试**

`lib/session-tail.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { readLinesBackward, utf8Prefix } = await import("./session-tail.ts");

function tempFile(name, body) {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-"));
  const file = join(dir, name);
  writeFileSync(file, body);
  return { dir, file };
}

test("empty file reads nothing", () => {
  const { dir, file } = tempFile("empty.jsonl", "");
  try {
    const seen = [];
    const stats = readLinesBackward(file, (line) => {
      seen.push(line);
      return "continue";
    }, { chunkBytes: 4 });
    assert.deepEqual(seen, []);
    assert.equal(stats.fileSize, 0);
    assert.equal(stats.bytesRead, 0);
    assert.equal(stats.reachedStart, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chunk boundary does not drop or duplicate a line", () => {
  const body = '{"id":"a"}\n{"id":"b"}\n{"id":"c"}\n';
  const { dir, file } = tempFile("three.jsonl", body);
  try {
    const ids = [];
    const stats = readLinesBackward(file, (line) => {
      ids.push(JSON.parse(line.bytes.toString("utf8")).id);
      return "continue";
    }, { chunkBytes: 5 });
    assert.deepEqual(ids, ["c", "b", "a"]);
    assert.equal(stats.reachedStart, true);
    assert.equal(stats.bytesRead, Buffer.byteLength(body));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing trailing newline still yields the last line", () => {
  const { dir, file } = tempFile("nonewline.jsonl", '{"id":"a"}\n{"id":"b"}');
  try {
    const ids = [];
    readLinesBackward(file, (line) => {
      ids.push(JSON.parse(line.bytes.toString("utf8")).id);
      return "continue";
    }, { chunkBytes: 8 });
    assert.deepEqual(ids, ["b", "a"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stop does not read an earlier chunk", () => {
  const lines = ["{" + '"id":"old"' + "x".repeat(80) + "}", '{"id":"new"}'];
  const body = lines.join("\n") + "\n";
  const { dir, file } = tempFile("stop.jsonl", body);
  try {
    const ids = [];
    const stats = readLinesBackward(file, (line) => {
      ids.push(JSON.parse(line.bytes.toString("utf8")).id);
      return "stop";
    }, { chunkBytes: 16 });
    assert.deepEqual(ids, ["new"]);
    assert.ok(stats.bytesRead < Buffer.byteLength(body));
    assert.equal(stats.reachedStart, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a multi-megabyte line is not retained whole", () => {
  const head = Buffer.from('{"id":"huge","parentId":null,"type":"message","message":{"role":"user","content":"');
  const huge = Buffer.concat([head, Buffer.alloc(2 * 1024 * 1024, 0x61), Buffer.from('"}')]);
  const { dir, file } = tempFile("huge.jsonl", huge);
  try {
    let seen;
    const stats = readLinesBackward(file, (line) => {
      seen = line;
      return "continue";
    }, { chunkBytes: 64 * 1024 });
    assert.equal(seen.bytes, undefined);
    assert.ok(seen.prefix.length <= 8 * 1024);
    assert.equal(seen.prefix.startsWith('{"id":"huge"'), true);
    assert.ok(stats.maxRetainedBytes <= 64 * 1024 + 8 * 1024);
    assert.equal(seen.byteLength, huge.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("utf8Prefix does not split an emoji", () => {
  const buf = Buffer.from("hi😀", "utf8");
  const cut = buf.length - 1;
  const text = utf8Prefix(buf, cut);
  assert.equal(Buffer.from(text, "utf8").equals(buf.subarray(0, Buffer.byteLength(text))), true);
  assert.equal(text.includes("\uFFFD"), false);
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: FAIL，`Cannot find module` 指向 `./session-tail.ts`。

- [ ] **Step 3: 实现倒读**

按第 4.1 节实现 `readLinesBackward`、`utf8Prefix` 和三个常量。`onLine` 从新到旧。超长行只回 `prefix`。`maxRetainedBytes` 含 chunk 分配。

- [ ] **Step 4: 再跑，确认通过**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: PASS，6 个测试。

### Task 2: 骨架、行首扫描、提前停止

**Files:**

- Modify: `lib/session-tail.ts`
- Modify: `lib/session-tail.test.mjs`

- [ ] **Step 1: 追加失败测试**

```js
const { scanTopLevelFields, skeletonSuffixIsEnough } = await import("./session-tail.ts");

function skel(partial) {
  return { byteOffset: 0, byteLength: 1, deferredBody: false, timestamp: "t", ...partial };
}

test("scanner keeps the depth-1 id and ignores id text inside content", () => {
  const line = '{"type":"message","id":"real","parentId":null,"timestamp":"t","message":{"role":"user","content":"see \\"id\\":\\"fake\\""}}';
  const scan = scanTopLevelFields(line);
  assert.equal(scan.fields.id, "real");
  assert.equal(scan.fields.parentId, null);
  assert.equal(scan.message.role, "user");
  assert.equal(scan.ended, true);
});

test("scanner stops cleanly when the prefix ends inside a string", () => {
  const scan = scanTopLevelFields('{"type":"message","id":"real","message":{"role":"user","content":"abc');
  assert.equal(scan.fields.id, "real");
  assert.equal(scan.message.role, "user");
  assert.equal(scan.ended, false);
});

test("compaction bound is not enough when thinkingLevel sits in the unread prefix", () => {
  // 叶子永远是数组最后一条。m4 → c1 → m3 →（父 m2 不在集合里）。
  // firstKept 已在集合里，所以 id 可以停；路径上没有 thinking_level_change，所以还不能停。
  const suffix = [
    skel({ id: "m3", parentId: "m2", type: "message", role: "user" }),
    skel({ id: "c1", parentId: "m3", type: "compaction", firstKeptEntryId: "m3" }),
    skel({ id: "m4", parentId: "c1", type: "message", role: "assistant", provider: "p", modelId: "m" }),
  ];
  assert.equal(skeletonSuffixIsEnough(suffix), false);

  // m4 → th → c1 → m3 →（父 missing 不在集合里）。thinking 和 model 都在截断路径上。
  const enough = [
    skel({ id: "m3", parentId: "missing", type: "message", role: "user" }),
    skel({ id: "c1", parentId: "m3", type: "compaction", firstKeptEntryId: "m3" }),
    skel({ id: "th", parentId: "c1", type: "thinking_level_change", thinkingLevel: "medium" }),
    skel({ id: "m4", parentId: "th", type: "message", role: "assistant", provider: "p", modelId: "m" }),
  ];
  assert.equal(skeletonSuffixIsEnough(enough), true);
});
```

- [ ] **Step 2: 跑测试，确认新断言失败**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: FAIL，`scanTopLevelFields` 未导出。

- [ ] **Step 3: 实现扫描器和停止条件**

按第 4.2、4.3 节实现 `scanTopLevelFields`、`skeletonSuffixIsEnough`、`readSessionSkeleton`。`readSessionSkeleton` 里：短行 `JSON.parse` 并累加 `bodyBytesParsed`；超长行走扫描器；缺字段才整行解析。header 只读第一行。停止后不要再读更早的块。

- [ ] **Step 4: 再跑，确认通过**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: PASS。

### Task 3: context id 与消息投影跟 SDK 一致

**Files:**

- Modify: `lib/session-tail.ts`
- Modify: `lib/session-reader.ts`（只替换 `buildSessionContext` 里投影 messages / entryIds 的那一段，约 448–510 行）
- Modify: `lib/session-tail.test.mjs`

- [ ] **Step 1: 写对照测试**

测试文件顶部增加：

```js
const {
  buildContextEntries,
  sessionEntryToContextMessages,
  buildSessionContext,
} = await import("@earendil-works/pi-coding-agent");
const { contextProducingIds, projectProducingMessages, contextSettingsFromEntries } = await import("./session-tail.ts");

function msg(id, parentId, role, content = "x") {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: {
      role,
      content,
      timestamp: 1,
      provider: role === "assistant" ? "prov" : undefined,
      model: role === "assistant" ? "mid" : undefined,
    },
  };
}

const full = [
  { type: "thinking_level_change", id: "th", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", thinkingLevel: "high" },
  msg("m1", "th", "user", "huge"),
  msg("m2", "m1", "assistant"),
  msg("m3", "m2", "user"),
  { type: "compaction", id: "c1", parentId: "m3", timestamp: "2026-01-01T00:00:04.000Z", summary: "sum", firstKeptEntryId: "m3", tokensBefore: 1 },
  msg("m4", "c1", "user"),
  msg("m5", "m4", "assistant"),
];

function sdkIds(entries, leaf) {
  return buildContextEntries(entries, leaf)
    .filter((entry) => sessionEntryToContextMessages(entry).length > 0)
    .map((entry) => entry.id);
}

test("truncated skeletons keep the same producing ids as the full log", () => {
  const suffix = full.filter((entry) => !["th", "m1", "m2"].includes(entry.id));
  assert.deepEqual(contextProducingIds(full, "m5"), sdkIds(full, "m5"));
  assert.deepEqual(contextProducingIds(suffix, "m5"), sdkIds(full, "m5"));
  assert.deepEqual(sdkIds(full, "m5"), ["c1", "m3", "m4", "m5"]);
});

test("settings on the truncated log are not used until thinking is present", () => {
  const suffix = full.filter((entry) => !["th", "m1", "m2"].includes(entry.id));
  assert.equal(buildSessionContext(full, "m5").thinkingLevel, "high");
  assert.equal(contextSettingsFromEntries(suffix, "m5").thinkingLevel, "off");
  assert.equal(contextSettingsFromEntries(full, "m5").thinkingLevel, "high");
  assert.deepEqual(contextSettingsFromEntries(full, "m5").model, { provider: "prov", modelId: "mid" });
});

test("compaction summary and branch summary use the existing visible text", () => {
  const entries = [
    { type: "compaction", id: "c1", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", summary: "sum", firstKeptEntryId: "m0", tokensBefore: 1 },
    { type: "branch_summary", id: "bs", parentId: "c1", timestamp: "2026-01-01T00:00:01.000Z", summary: "branched", fromId: "m0" },
  ];
  const projected = projectProducingMessages(entries);
  assert.equal(projected.entryIds.join(), "c1,bs");
  assert.equal(projected.messages[0].role, "user");
  assert.match(projected.messages[0].content, /compacted into the following summary:\n\nsum$/);
  assert.equal(projected.messages[1].role, "custom");
  assert.equal(projected.messages[1].customType, "branch-summary");
  assert.match(projected.messages[1].content, /returned with this summary:\n\nbranched$/);
});

test("compaction systemMessage keeps today's one-id two-message skew", () => {
  const entry = {
    type: "compaction",
    id: "c1",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    summary: "sum",
    firstKeptEntryId: "m0",
    tokensBefore: 1,
    systemMessage: { role: "system", content: "sys", timestamp: 1 },
  };
  const projected = projectProducingMessages([entry]);
  assert.deepEqual(projected.entryIds, ["c1"]);
  assert.equal(projected.messages.length, 2);
  assert.equal(projected.messages[0].role, "system");
  assert.equal(projected.messages[1].role, "user");
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: FAIL，`contextProducingIds` 未导出。

- [ ] **Step 3: 实现投影，并让 `buildSessionContext` 调用它**

按第 4.4、4.5 节实现。`buildSessionContext` 里从 `const messageEntries` 到 `applyContextDeferral` 的那一段换成：

```ts
const producingIds = contextProducingIds(entries, leafId);
const ordered = producingIds.map((id) => byId.get(id)).filter((entry): entry is SessionEntry => !!entry);
const projected = projectProducingMessages(ordered, (message) => (
  applyContextDeferral(normalizeToolCalls(message as AssistantMessage), options)
));
const entryIds = projected.entryIds;
const messages = projected.messages;
```

`byId` 在函数开头已经建好。compaction 的 `shadowedCount` 循环、`thinkingLevel`、`model` 保持原样，仍来自全量 entries。不要在这里改 defer。

- [ ] **Step 4: 再跑，确认通过**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: PASS。

再跑现有投影相关测试，防止文案搬迁时漏掉：

Run: `node --experimental-strip-types --test lib/session-shadowed.test.mjs lib/context-deferral.test.mjs`

Expected: PASS。

### Task 4: 页对齐

**Files:**

- Modify: `lib/session-tail.ts`
- Modify: `lib/session-tail.test.mjs`

- [ ] **Step 1: 写失败测试**

```js
const { sliceAlignedPage } = await import("./session-tail.ts");

test("a short session is returned whole", () => {
  const roles = ["user", "assistant", "user", "assistant"];
  const page = sliceAlignedPage(roles, 0, 50);
  assert.deepEqual(page, { start: 0, end: 4, hasMore: false });
});

test("tool result pulls the assistant and the user onto the same page", () => {
  const roles = ["user", "assistant", "toolResult", "user", "assistant", "toolResult"];
  const page = sliceAlignedPage(roles, 0, 2);
  assert.deepEqual(page, { start: 3, end: 6, hasMore: true });
  assert.equal(roles[page.start], "user");
  const older = sliceAlignedPage(roles, page.end - page.start, 2);
  assert.deepEqual(older, { start: 0, end: 3, hasMore: false });
});

test("pages abut and cover every message once", () => {
  const roles = [
    "user", "assistant", "toolResult", "bashExecution",
    "user", "assistant", "custom",
    "user", "assistant", "toolResult", "assistant",
  ];
  let offset = 0;
  const seen = new Array(roles.length).fill(false);
  let guard = 0;
  while (offset < roles.length && guard < 20) {
    const page = sliceAlignedPage(roles, offset, 2);
    assert.equal(page.end, roles.length - offset);
    assert.ok(page.end > page.start);
    for (let i = page.start; i < page.end; i += 1) {
      assert.equal(seen[i], false);
      seen[i] = true;
    }
    if (!page.hasMore) {
      assert.equal(page.start, 0);
      break;
    }
    offset += page.end - page.start;
    guard += 1;
  }
  assert.equal(seen.every(Boolean), true);
});

test("offset past the end is an empty page", () => {
  assert.deepEqual(sliceAlignedPage(["user", "assistant"], 5, 50), {
    start: 0, end: 0, hasMore: false,
  });
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: FAIL，`sliceAlignedPage` 未导出。

- [ ] **Step 3: 实现 `sliceAlignedPage`**

按第 4.6 节。只有 `"user"` 是安全起点。`hasMore = start > 0`。

- [ ] **Step 4: 再跑，确认通过**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: PASS。

### Task 5: `resolveSessionTailPage` 与缓存边界

**Files:**

- Modify: `lib/session-tail.ts`
- Modify: `lib/session-tail.test.mjs`

- [ ] **Step 1: 写失败测试**

夹具（文件顺序）：

1. `{"type":"session","version":3,"id":"<uuid>","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp/annovibe-tail"}`
2. `thinking_level_change` id `th-old`，`parentId: null`，`thinkingLevel: "low"`
3. user `m-shadow`，parent `th-old`
4. user `m-huge`，parent `m-shadow`。`message` 字段顺序必须是 `role`、`provider`（可省略）、`content`。`content` 是 `200 * 1024` 个 `a`。这一行是被折叠的超长行。
5. user `m-kept`，parent `m-huge`
6. compaction `c1`，parent `m-kept`，`firstKeptEntryId: "m-kept"`，`summary: "sum"`
7. `thinking_level_change` id `th-new`，parent `c1`，`thinkingLevel: "medium"`
8. 40 对 user/assistant（80 条），接在 `th-new` 后面。assistant 带 `provider: "prov"`、`model: "mid"`。
9. 最后一条 `session_info`，`name: "Tail name"`，parent 是上一条。

每条一行，文件以换行结束。`chunkBytes: 64 * 1024`。

```js
test("compacted tail does not parse the shadowed huge line", () => {
  clearSessionTailCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-"));
  try {
  const fixture = writeBudgetFixture(dir, { hugeBytes: 200 * 1024 });
  const page = resolveSessionTailPage({
    filePath: fixture.file,
    offset: 0,
    limit: 50,
    chunkBytes: 64 * 1024,
  });
  assert.equal(page.cacheWrite, "none");
  assert.equal(page.source, "scan");
  assert.equal(page.thinkingLevel, "medium");
  assert.deepEqual(page.model, { provider: "prov", modelId: "mid" });
  assert.equal(page.name, "Tail name");
  assert.equal(page.messages.length, page.entryIds.length);
  assert.equal(page.totalMessages > 50, true);
  assert.equal(page.hasMore, true);
  assert.equal(page.entryIds.includes("m-huge"), false);
  assert.equal(page.entryIds.includes("c1"), false);
  assert.equal(tailReadWithinBudget(page.stats, fixture.fileSize, fixture.hugeBytes, 64 * 1024), true);

  const warm = resolveSessionTailPage({
    filePath: fixture.file,
    offset: 0,
    limit: 50,
    chunkBytes: 64 * 1024,
  });
  assert.equal(warm.source, "skeleton-cache");
  assert.ok(warm.stats.bytesRead < 64 * 1024);
  assert.deepEqual(warm.entryIds, page.entryIds);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("full-cache slice reads no bytes and does not mutate the cached message", () => {
  clearSessionTailCacheForTests();
  const cachedMessage = { role: "assistant", content: [{ type: "thinking", thinking: "secret" }], timestamp: 1 };
  const cached = {
    messages: [
      { role: "user", content: "q", timestamp: 1 },
      cachedMessage,
    ],
    entryIds: ["u", "a"],
    thinkingLevel: "off",
    model: null,
  };
  const page = resolveSessionTailPage({
    filePath: join(tmpdir(), "does-not-need-to-exist.jsonl"),
    cachedFull: cached,
    offset: 0,
    limit: 50,
    mapMessage: (message) => (
      message.role === "assistant"
        ? { ...message, content: message.content.map((block) => ({ ...block, thinking: "" })) }
        : message
    ),
  });
  assert.equal(page.source, "full-cache");
  assert.equal(page.stats.bytesRead, 0);
  assert.equal(page.cacheWrite, "none");
  assert.equal(cachedMessage.content[0].thinking, "secret");
  assert.equal(page.hasMore, false);
  assert.equal(page.messages.length, 2);
});
```

`writeBudgetFixture(dir, { hugeBytes })` 写在同一个测试文件里，返回 `{ file, fileSize, hugeBytes }`。父链必须是下面这个顺序，叶子是最后一条 `session_info`：

```js
function writeBudgetFixture(dir, { hugeBytes }) {
  const rows = [];
  const push = (obj) => rows.push(obj);
  push({
    type: "session", version: 3,
    id: "11111111-1111-1111-1111-111111111111",
    timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/annovibe-tail",
  });
  push({ type: "thinking_level_change", id: "th-old", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", thinkingLevel: "low" });
  push({ type: "message", id: "m-shadow", parentId: "th-old", timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "shadow", timestamp: 1 } });
  push({
    type: "message", id: "m-huge", parentId: "m-shadow", timestamp: "2026-01-01T00:00:02.000Z",
    message: { role: "user", content: "a".repeat(hugeBytes), timestamp: 1 },
  });
  push({ type: "message", id: "m-kept", parentId: "m-huge", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "user", content: "kept", timestamp: 1 } });
  push({ type: "compaction", id: "c1", parentId: "m-kept", timestamp: "2026-01-01T00:00:04.000Z", summary: "sum", firstKeptEntryId: "m-kept", tokensBefore: 1 });
  push({ type: "thinking_level_change", id: "th-new", parentId: "c1", timestamp: "2026-01-01T00:00:05.000Z", thinkingLevel: "medium" });
  let parent = "th-new";
  for (let i = 0; i < 80; i += 1) {
    const id = `n${i}`;
    const role = i % 2 === 0 ? "user" : "assistant";
    const message = role === "assistant"
      ? { role, content: [{ type: "text", text: `a${i}` }], timestamp: 1, provider: "prov", model: "mid" }
      : { role, content: `u${i}`, timestamp: 1 };
    push({ type: "message", id, parentId: parent, timestamp: "2026-01-01T00:01:00.000Z", message });
    parent = id;
  }
  push({ type: "session_info", id: "info", parentId: parent, timestamp: "2026-01-01T00:02:00.000Z", name: "Tail name" });
  const body = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const file = join(dir, "budget.jsonl");
  writeFileSync(file, body);
  return { file, fileSize: Buffer.byteLength(body), hugeBytes };
}
```

可见 context 是 compaction 摘要 + `m-kept` + 80 条，共 82 条。`limit=50` 的第一页落在这 80 条里，不包含 `c1` 和 `m-huge`。`th-new` 在截断路径上，所以 thinkingLevel 是 `"medium"` 而不是更老的 `"low"`，也不必把 `m-huge` 读进来。

再加一条无 compaction 的对照，放在同一个 `test` 文件里：

```js
test("an uncompacted cold read may scan every byte but must not parse the huge line", () => {
  clearSessionTailCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-tail-"));
  try {
    const hugeBytes = 200 * 1024;
    const rows = [{
      type: "session", version: 3,
      id: "22222222-2222-2222-2222-222222222222",
      timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/annovibe-tail",
    }, {
      type: "thinking_level_change", id: "th", parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z", thinkingLevel: "high",
    }, {
      type: "message", id: "huge", parentId: "th", timestamp: "2026-01-01T00:00:01.000Z",
      message: { role: "user", content: "a".repeat(hugeBytes), timestamp: 1 },
    }];
    let parent = "huge";
    for (let i = 0; i < 60; i += 1) {
      const id = `u${i}`;
      const role = i % 2 === 0 ? "assistant" : "user";
      const message = role === "assistant"
        ? { role, content: [{ type: "text", text: `a${i}` }], timestamp: 1, provider: "prov", model: "mid" }
        : { role, content: `m${i}`, timestamp: 1 };
      rows.push({ type: "message", id, parentId: parent, timestamp: "2026-01-01T00:00:02.000Z", message });
      parent = id;
    }
    const body = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
    const file = join(dir, "linear.jsonl");
    writeFileSync(file, body);
    const page = resolveSessionTailPage({ filePath: file, offset: 0, limit: 50, chunkBytes: 64 * 1024 });
    // 61 条可见消息：超长 user + 60 条。第一页是尾部，不包含 id "huge"。
    assert.equal(page.totalMessages, 61);
    assert.equal(page.hasMore, true);
    assert.equal(page.entryIds.includes("huge"), false);
    assert.equal(page.thinkingLevel, "high");
    assert.ok(page.stats.bodyBytesParsed < hugeBytes);
    assert.ok(page.stats.maxRetainedBytes <= 64 * 1024 + 8 * 1024);
    assert.equal(page.cacheWrite, "none");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

这条不要调用 `tailReadWithinBudget` 的 `bytesRead` 条款：没有 compaction 时，为了数清 `totalMessages` 并看到文件头的 `thinking_level_change`，冷读的 `bytesRead` 可以等于文件大小。超长行仍不得 `JSON.parse`。

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: FAIL，`resolveSessionTailPage` 未导出。

- [ ] **Step 3: 实现组装和骨架缓存**

按第 4.7 节。`cacheWrite` 字面量只能是 `"none"`。`mapMessage` 不得改到 `cachedFull.messages` 里的对象。热路径只 `pread` 本页的行。

- [ ] **Step 4: 再跑，确认通过**

Run: `node --experimental-strip-types --test lib/session-tail.test.mjs`

Expected: PASS。

### Task 6: 路由接上分类，尾页不进全量缓存

**Files:**

- Create: `lib/session-load-url.ts`
- Create: `lib/session-load-url.test.mjs`
- Modify: `app/api/sessions/[id]/route.ts`
- Modify: `lib/session-tail.ts`（补 `treeFromSkeletons`，若 Task 5 还没有）

- [ ] **Step 1: 写分类测试**

`lib/session-load-url.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";

const { classifySessionRead, sessionFetchPath, shouldKeepLoadedWindow } = await import("./session-load-url.ts");

test("mount uses the existing limit/offset window plus includeState", () => {
  const path = sessionFetchPath("sess 1", "mount");
  assert.match(path, /^\/api\/sessions\/sess%201\?/);
  assert.match(path, /(?:^|[?&])includeState(?:&|$)/);
  assert.match(path, /(?:^|[?&])limit=50(?:&|$)/);
  assert.match(path, /(?:^|[?&])offset=0(?:&|$)/);
  assert.match(path, /deferThinking=1/);
  assert.match(path, /deferMedia=1/);
  assert.equal(path.includes("tail="), false);
});

test("classify keeps today's full reads", () => {
  assert.equal(classifySessionRead({ infoOnly: true, includeState: false, treeViewFull: false, limit: 50 }), "info");
  assert.equal(classifySessionRead({ infoOnly: true, includeState: true, treeViewFull: false, limit: 50 }), "tail");
  assert.equal(classifySessionRead({ infoOnly: false, includeState: true, treeViewFull: true, limit: 50 }), "raw-tree");
  assert.equal(classifySessionRead({ infoOnly: false, includeState: true, treeViewFull: false, limit: 50 }), "tail");
  assert.equal(classifySessionRead({ infoOnly: false, includeState: false, treeViewFull: false, limit: 0 }), "full");
  assert.equal(classifySessionRead({ infoOnly: false, includeState: false, treeViewFull: false, limit: Number.NaN }), "full");
});

test("only an explicit load-earlier sticks the window", () => {
  assert.equal(shouldKeepLoadedWindow(false, false), false);
  assert.equal(shouldKeepLoadedWindow(true, false), true);
  assert.equal(shouldKeepLoadedWindow(false, true), true);
});
```

`includeState && infoOnly && limit` 的分类：现有路由是 `infoOnly === "1" && !includeState` 才早退。两者同时出现且带 `limit` 时走 tail，消息是尾页，并仍附加 `agentState`。`infoOnly && !includeState` 即使带了 `limit` 也只回元数据。

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/session-load-url.test.mjs`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现分类函数**

`lib/session-load-url.ts` 按第 4.8 节，无 value import。

- [ ] **Step 4: 改 GET 路由**

`app/api/sessions/[id]/route.ts` 在现有 `limit` 解析之后：

```ts
const kind = classifySessionRead({
  infoOnly: url.searchParams.get("infoOnly") === "1",
  includeState: url.searchParams.has("includeState"),
  treeViewFull: wantsFullTree,
  limit,
});
```

- `kind === "info"`：调用 `readSessionSkeleton`（或骨架缓存）填 `info.messageCount`（producing id 长度）、`info.name`、`info.firstMessage`、header 的 cwd / parentSession。响应仍然只有 `{ sessionId, filePath, info, sessionMeta }` 和 `Cache-Control: no-store`。不要 `setCachedSessionContext`。不要为了 info 去 `SessionManager.open`。
- `kind === "raw-tree"` 或 `kind === "full"`：保持现在的 `SessionManager.open` / 缓存命中 / `buildSessionContext` / `setCachedSessionContext`。`full` 不切片。`raw-tree` 若同时带了 `limit`，先全量解析再按 `sliceAlignedPage` 切消息，树仍是未投影的原树。
- `kind === "tail"`：若全量缓存命中且 defer 兼容（缓存不是 deferred、或本次也要 deferred），把 `cached.context` 传入 `resolveSessionTailPage`。defer 不兼容就不要把空白 thinking 当正文，改走 scan，并且仍然 `cacheWrite` 必须是 `"none"`，不要覆盖那份 deferred 全量缓存。然后：

```ts
const page = resolveSessionTailPage({ filePath, cachedFull, offset, limit, mapMessage });
if (page.cacheWrite !== "none") {
  throw new Error("tail page must not fill the full context cache");
}
const tree = projectTreeForResponse(treeFromSkeletons(page.skeletons));
```

响应字段与现在相同：`context.messages`、`context.entryIds`、`context.thinkingLevel`、`context.model`、`context.compactions`、`totalMessages`、`hasMore`、`tree`、`treeProjected: true`、`leafId`（骨架最后一条 id）、`info`。`includeState` 时照旧附加 `agentState`。禁止在这个分支调用 `setCachedSessionContext` 和 `SessionManager.open`。

全量缓存命中且 `source === "full-cache"` 时，树用缓存里的未投影树再 `projectTreeForResponse`，不要改缓存节点。

- [ ] **Step 5: 树拷贝测试**

在 `lib/session-tail.test.mjs` 增加：一条线性 5 节点骨架，`treeFromSkeletons` 的叶子 `entry` 与输入 `entry` 不是同一个引用；`Object.freeze` 输入 entry 后调用不抛。测试再 import `./project-tree.ts` 的 `projectTreeForResponse`，断言 20 节点单链投影后 `compressedEntryIds.length + 1` 等于中间被收起的步数（与现有 `lib/project-tree.test.mjs` 的算法一致：根和叶子留下）。

- [ ] **Step 6: 跑测试**

Run: `node --experimental-strip-types --test lib/session-load-url.test.mjs lib/session-tail.test.mjs lib/project-tree.test.mjs`

Expected: PASS。

Run: `node_modules/.bin/tsc --noEmit`

Expected: 无新的类型错误。

### Task 7: 客户端继续用这一套窗口

**Files:**

- Modify: `hooks/useAgentSession.ts`

- [ ] **Step 1: 挂载 URL**

`loadSession` 里约 588–590 行的两段 URL 改为 `sessionFetchPath(sid, includeState ? "mount" : "page", 0)`。`loadMoreMessages`（约 761 行）和已经删掉的后台预加载不要再手写查询串。Load earlier 使用 `sessionFetchPath(sid, "page", offset)`，`offset` 仍是 `loadedMessagesCount`。

- [ ] **Step 2: `hasMore` 不再在 includeState 时被强制成 false**

约 633–640 行：无论 `includeState` 与否，都采用响应里的 `totalMessages`、`hasMore`、`context.messages.length` 作为 `loadedMessagesCount`。`includeState` 不再把 `hasMore` 写成 false。

- [ ] **Step 3: 刷新守卫**

增加 `loadedEarlierRef`。会话 effect 里和 `fullMessageCountRef.current = 0` 一起把它设为 false（约 1664 行）。`loadMoreMessages` 在成功 prepend 且 `olderMessages.length > 0` 时设为 true，并把 `fullMessageCountRef.current` 设为新的已加载条数。

约 700 行的判断改为：

```ts
if (!includeState && shouldKeepLoadedWindow(loadedEarlierRef.current, missingLiveEntry)) {
  setTotalMessages(d.totalMessages ?? d.context.messages.length);
  setHasMoreMessages(d.hasMore ?? false);
} else {
  // 现有的 setMessages / reuseMessageIdentity 分支保持不动
}
```

进入 else 且这是一次带 `limit` 的加载时，`fullMessageCountRef.current` 设为本页条数，不要设成 `totalMessages`。

- [ ] **Step 4: 删除自动灌满历史**

删除 `backgroundPreloadAll`、`backgroundPreloadRef`、`backgroundPreloadDoneRef`，以及约 581–583 行缓存命中后 `setTimeout(..., 1500)` 的调用。`loadMoreMessages` 保留。`Load earlier` 按钮的文案仍用 `totalMessages - loadedMessagesCount`。

- [ ] **Step 5: 类型检查**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 通过。`sessionFetchPath` 的单测已经锁住 URL。不要为了 hook 去渲染组件。

### Task 8: markdown 前缀纯函数

**Files:**

- Create: `lib/markdown-prefix.ts`
- Create: `lib/markdown-prefix.test.mjs`

- [ ] **Step 1: 写失败测试**

```js
import assert from "node:assert/strict";
import test from "node:test";

const { MARKDOWN_FUSE_CHARS } = await import("./render-limits.ts");
const {
  MARKDOWN_PREFIX_FUSE_CHARS,
  nextMarkdownPrefix,
  markdownRenderPlan,
  isSafeFrozenPrefix,
} = await import("./markdown-prefix.ts");

function paras(count) {
  return Array.from({ length: count }, (_, i) => `Paragraph ${i} ` + "x".repeat(120)).join("\n\n");
}

test("fuse constant matches the render limit", () => {
  assert.equal(MARKDOWN_PREFIX_FUSE_CHARS, MARKDOWN_FUSE_CHARS);
});

test("short and fused text stay one piece", () => {
  assert.equal(nextMarkdownPrefix(null, "hi").prefix, "");
  assert.equal(nextMarkdownPrefix(null, "hi").lexedChars, 0);
  const fused = "y".repeat(MARKDOWN_FUSE_CHARS + 1);
  const plan = markdownRenderPlan(fused, null, { isStreaming: true, gallery: false });
  assert.equal(plan.mode, "single");
  assert.equal(plan.tail, fused);
});

test("settled and gallery renders ignore a previous prefix", () => {
  const content = paras(30);
  const streaming = markdownRenderPlan(content, null, { isStreaming: true, gallery: false });
  assert.equal(streaming.mode, "split");
  assert.equal(streaming.prefix + streaming.tail, content);
  assert.equal(isSafeFrozenPrefix(streaming.prefix), true);
  const settled = markdownRenderPlan(content, streaming.state, { isStreaming: false, gallery: false });
  assert.equal(settled.mode, "single");
  assert.equal(settled.state, null);
  assert.equal(settled.tail, content);
  const gallery = markdownRenderPlan(content, null, { isStreaming: true, gallery: true });
  assert.equal(gallery.mode, "single");
});

test("an unclosed fence stays in the tail", () => {
  const content = `${paras(30)}\n\n\`\`\`js\nconst x = 1;\n`;
  const state = nextMarkdownPrefix(null, content);
  assert.equal(state.prefix + state.tail, content);
  assert.equal(state.tail.includes("```js"), true);
  assert.equal(state.prefix.includes("```"), false);
});

test("appending to the tail does not relex the prefix", () => {
  const content = paras(30);
  const first = nextMarkdownPrefix(null, content);
  assert.ok(first.prefix.length > 2048);
  const next = nextMarkdownPrefix(first, content + "y");
  assert.equal(next.prefix, first.prefix);
  assert.equal(next.prefix + next.tail, content + "y");
  assert.ok(next.lexedChars < content.length / 2);
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/markdown-prefix.test.mjs`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `lib/markdown-prefix.ts`**

按第 4.10 节。import 只有 `streamdown` 的 `parseMarkdownIntoBlocks`。

- [ ] **Step 4: 再跑，确认通过**

Run: `node --experimental-strip-types --test lib/markdown-prefix.test.mjs`

Expected: PASS。若「追加不重解析」因 `$$` 或 html 合并失败，只对失败样例退回全文拆分，不要把每一次追加都改成全文拆分。退回时 `lexedChars === content.length`，这个测试就会继续失败，直到尾部词法分析稳定。

### Task 9: 接到 Streamdown

**Files:**

- Modify: `components/MarkdownRenderer.tsx`

- [ ] **Step 1: 只改 streamdown 分支**

在 `MarkdownRenderer` 里，`shouldUseStreamdown` 为真时：

```tsx
const prefixStateRef = useRef<MarkdownPrefixState | null>(null);
const plan = markdownRenderPlan(renderedContent, prefixStateRef.current, {
  isStreaming,
  gallery: enableImageGallery,
});
prefixStateRef.current = plan.state;

if (plan.mode === "split") {
  const frozenAutolinked = onOpenFileAtLine ? autolinkFileLineRefs(plan.prefix) : plan.prefix;
  const tailAutolinked = onOpenFileAtLine ? autolinkFileLineRefs(plan.tail) : plan.tail;
  return (
    <div className={className} style={style}>
      <Streamdown
        key="frozen"
        mode="static"
        isAnimating={false}
        plugins={streamdownPlugins}
        components={streamdownComponents}
      >
        {frozenAutolinked}
      </Streamdown>
      <Streamdown
        key="live"
        mode="streaming"
        isAnimating
        plugins={streamdownPlugins}
        components={streamdownComponents}
      >
        {tailAutolinked}
      </Streamdown>
    </div>
  );
}
```

`streamdownComponents` 就是现在内联的 `components` 对象，两条都用它。流式 plugins 已经在 `isStreaming` 时去掉了 Shiki（约 671–676 行），前缀共用这份，避免流式中途给冻结块补高亮。

`plan.mode === "single"` 时保持现在的一个 `<Streamdown>`（流式用 streaming，结束用 static），children 是 `plan.tail`（结束时它等于整段）。不要给这个单实例加会随长度变化的 `key`。

`react-markdown` 分支不动。

- [ ] **Step 2: 类型检查**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 通过。

不在这里跑 `npm run smoke:ui` 或 `next build`。流式结束回到整段的行为由 `markdownRenderPlan` 的单测锁住；组件只接这条返回值。

### Task 10: 基准脚本

**Files:**

- Create: `scripts/bench-session-open.mjs`
- Modify: `package.json` 的 `scripts`，在 `bench:sessions` 旁边加一行 `"bench:session-open": "node scripts/bench-session-open.mjs"`

- [ ] **Step 1: 写脚本**

脚本做这些事，失败就 `process.exitCode = 1`：

1. `import { tmpdir } from "node:os"`。夹具目录 `mkdtempSync(join(tmpdir(), "annovibe-session-open-"))`。`realpath` 之后若包含 `${homedir()}/.pi/agent` 或不是以 `tmpdir()` 开头，打印路径并 exit 2。`finally` 里删掉目录。
2. 用与 Task 5 相同的布局写文件，但 `hugeBytes = 6 * 1024 * 1024`，`chunkBytes` 用默认的 `JSONL_CHUNK_BYTES`。80 条 compaction 之后的消息保持很小（每条几百字节）。
3. `clearSessionTailCacheForTests()` 后 `resolveSessionTailPage({ offset: 0, limit: 50 })`。断言 `tailReadWithinBudget(...) === true`，`thinkingLevel === "medium"`，`entryIds` 不含 `m-huge`，`cacheWrite === "none"`，`JSON.stringify` 本页 `messages` 与 `entryIds` 的字节数 `< 256 * 1024`。
4. 第二次调用断言 `source === "skeleton-cache"` 且 `bytesRead < 64 * 1024`。
5. 再用一份内存里的全量 context 调用，断言 `source === "full-cache"` 且 `bytesRead === 0`。注释写明：这对应 0.8.147 在 51MB 会话上去掉的第二次 `SessionManager.open`（约 323ms → 0）。不要把 323 写成计时阈值。
6. 构造 608 个线性 `SessionTreeNode`，中间节点的 `entry.message.content` 各带一个 8KB 字符串。`import { projectTreeForResponse } from "../lib/project-tree.ts"`。断言 `Buffer.byteLength(JSON.stringify(projectTreeForResponse(roots))) < 64 * 1024`，并且投影结果的 JSON 里找不到某个中间节点独有的标记串。注释写明：0.8.147 实测这棵 608 entry 的树从 53,383,474 字节收到 7,096 字节，整响应从 106.9MB 收到 761KB。本脚本锁的是「中间正文不在投影结果里」，不把 761KB 或 7,096 写成这个夹具的等式。
7. 打印一行常量，不要断言：`manualFirstPaintMs=1800`（生产构建手工首屏，51MB 会话，0 pageerror）。打印 `manualLoadEarlier=50,100,150`（13MB / 180 条）。脚本不启动浏览器，不调用 `next`。

- [ ] **Step 2: 跑基准**

Run: `node scripts/bench-session-open.mjs`

Expected: exit 0，并打印上述锚点。冷读 `bytesRead` 必须小于 `fileSize - 6MB + 256KB`。

- [ ] **Step 3: 全量单测与类型检查**

Run: `npm test`

Expected: 原有测试加上本文件新增的测试全部通过。

Run: `node_modules/.bin/tsc --noEmit`

Expected: 通过。

不要跑 `npm run build`、`next build`、`npm run smoke:ui`、`npm run bench:sessions`。

---

## 6. 基准预算

| 断言 | 数字 | 和 0.8.147 的关系 |
|---|---|---|
| 压缩后的冷尾页 `bodyBytesParsed < hugeBytes` | 单测 huge = 200KB；脚本 huge = 6MB | 51MB 会话的成本在超长 tool 行。预算锁的是「这一行没有被 `JSON.parse`」。 |
| 冷尾页 `bytesRead <= fileSize - hugeBytes + chunkBytes` | chunk 单测 64KB，脚本 256KB | 提前停止在 `firstKept`。允许一块重叠，因为块边界会切进超长行尾巴。这不是浏览器的 1.8s。 |
| `maxRetainedBytes <= chunkBytes + 8KB` | 同上 | 倒读不能把超长行拼成一个字符串。 |
| 骨架缓存热尾页 `bytesRead < 64KB` | 50 条小消息 | 第二次打开不再扫文件。 |
| 全量缓存命中 `bytesRead === 0` 且 `source === "full-cache"` | 0 | 对应「51MB 上重复 `SessionManager.open` 约 323ms → 0」。不测毫秒。 |
| 本页消息 JSON `< 256KB` | 50 条小消息 | 响应体积由「只返回尾页 + 投影树」决定。761KB 是当时整份 608 entry 投影后的手工测量，不是这个夹具的目标值。 |
| 608 节点投影 JSON `< 64KB`，且不含中间节点标记 | 中间节点各 8KB | 对应树从约 53MB 收到 7,096 字节。锁性质，不锁 7,096 这个等式。 |
| `manualFirstPaintMs = 1800` 只打印 | 不断言 | 生产构建手工首屏。无头单测测不到帧时间，开发期也不能 `next build`。 |
| 无 compaction 的冷读 | `bytesRead` 可以等于文件大小 | `totalMessages` 和 thinking 必须看到文件头。正文仍不得解析。热缓存后回到 `< 64KB`。 |

`tailReadWithinBudget` 是唯一的预算函数。脚本和单测都调用它，避免两套数字。

---

## 7. 风险与回归

| 场景 | 会坏的写法 | 正确行为 |
|---|---|---|
| Fork | 按本页下标去猜 entry，或把 messages 和 entryIds 切在不同的 start 上 | Fork 仍把该行的 `entryIds[i]` 交给现有 `handleFork`。服务端用完整文件。本页没显示的更老 user 消息不会被指成这一行。 |
| Continue | 页从 toolResult 或 assistant 中间切开，`prevAssistantEntryId` 指到上一 turn | 页起点是 user，或文件真正的开头。Continue 只在同一页里前一条是 assistant 时带 `prevAssistantEntryId`（`MessageList` 现有逻辑）。`idx === 0` 的 user 行今天就不会 Fork，这次不要改那条判断。 |
| 分支 | 把文件尾 N 行当成当前 leaf 的 context | 叶子是文件最后一条 entry（可以是末尾的 `session_info`）。兄弟分支的行可以出现在扫描范围里，但 id 列表只来自父链。换 leaf 走 `/context`，那条路由仍全量解析。 |
| compaction | 截断路径上调用 `contextSettingsFromEntries` 就返回 | id 与全量一致，thinking 必须看到离叶子最近的那次 `thinking_level_change`。看不到就继续读。`shadowedCount` 未知时省略，不要写成 0。被折叠的原文仍只在 `/shadowed`。 |
| 流式中途刷新 | 挂载改成 50 条后，15 秒刷新用 `fullMessageCountRef > newCount` 把对齐出的 62 条当成「已经 Load earlier」 | 只有 `loadedEarlierRef` 或 `missingLiveEntry` 才保留长列表。普通刷新替换为最新尾页。SSE 仍负责正在长的那条，不要在 `agent_settled` 整包重拉。 |
| `infoOnly` | 尾页分支先把 context 塞进响应，或 info 仍 `SessionManager.open` 整文件 | `infoOnly=1` 且没有 `includeState` 时响应形状不变：`sessionId`、`filePath`、`info`、`sessionMeta`。`messageCount` 是可见 context 条数。 |
| `treeView=full` | 返回投影树，或把投影结果写进 LRU | 仍返回未投影原树，仍可全量解析。默认 GET 的缓存树也不要换成投影结果。 |
| defer | 自己删掉 image / thinking block，或把延迟后的尾页写进缓存 | `mapMessage` 使用 `applyContextDeferral`。block 下标不变。延迟缓存不能被一次「要全文 thinking」的尾页覆盖成残缺 context。 |
| 超长单行 | `Buffer.concat` 到行尾再 `JSON.parse` | 超过 64KB 只扫行首。缺 `role` / `id` 才整行解析，并计入 `bodyBytesParsed`。 |
| 半行 | 块开头那一段直接 `JSON.parse` | 只有两边都是换行、或一端是 EOF / 文件头的字节才是一行。 |
| 空文件 | 抛错 | 空 messages，`totalMessages = 0`，`hasMore = false`。 |
| markdown 未闭合 fence | 把 fence 起始行放进 static 前缀，或流结束后仍拆成两棵树 | fence 整段在 tail。`isStreaming === false` 时单棵 Streamdown 吃下全文，`prefix + tail` 在拆分期间始终等于原文。 |
| 小会话 | 为了统一尾页结构补空消息或 `hasMore: true` | `limit` 大于条数时一次返回全部，`hasMore === false`。 |

执行时最容易做错、单测已经对着打的五点：

1. 路径在 compaction 处就停，thinkingLevel 变成 `"off"`。
2. 把尾页 `setCachedSessionContext`，之后 `/context` 或 media 以为自己拿到了全量。
3. `hasMore` 仍用 `offset + limit < total`，或下一页 `offset` 用 `limit` 而不是本页实际条数，页与页重叠或留洞。
4. 倒读把超长行拼进一个 Buffer；或者复用 `readFileTail`。
5. 流式 markdown 自写 parser、冻住未闭合 fence，或流结束后不恢复成单个 Streamdown。
