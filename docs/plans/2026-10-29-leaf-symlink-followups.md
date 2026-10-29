# 换支叶子、符号链接写入与会话对齐 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.
>
> 本计划按 writing-plans 技能编写：测试先行（TDD）、精确文件、精确命令、不留占位。每一步都给出要写的测试或实现，不写 “TBD / 类似上一任务 / 处理边界情况”。

**Goal:** 用户点选的会话内分支在聚焦对账和空闲刷新之后仍是当前叶子，屏幕上是该叶子的尾窗；允许根里的悬空符号链接不能把写入带到根外；同一 TCP 块里的 SSE 事件按已经打上补丁的状态归约；乐观用户气泡和 `entryIds` 下标对齐，占位 id 不会送给 fork / navigate；当前项目搜索遵守字节上限，并在扫描条目时检查时间预算，列目录时不跟出会话根的符号链接；外部应用用 realpath 授权项目文件，子进程环境去掉凭证变量；列出的路由不再把运行时 / 文件系统 / 上游 HTTP 的 `error.message` 回给浏览器。

**Architecture:** 叶子是否被文件尖覆盖、尾窗选哪一个 id、SSE 补丁如何串到下一条事件、占位 entry id、搜索是否超限、会话目录是否可列、外部应用路径与环境，全部先做成无 React、无 Next 的纯函数并用 `node:test` 锁住。Hook 和路由只调用这些函数，不另写一套规则。符号链接写入用 `lstat` 拒绝最后一段是链接的新路径，再用 `open(O_NOFOLLOW)` 写用户路径。成功提交到已有会话之后才放开叶子 pin，因为服务端在 `navigateTree` 之前就发出 `prompt_admitted`。

**Tech Stack:** TypeScript、Node 内置测试运行器、Next.js 路由处理函数。不加依赖。

单文件测试与 `package.json` 的 `npm test` 相同，必须带类型剥离，否则 `.ts` 导入会失败：

```bash
node --experimental-strip-types --test lib/某个.test.mjs
```

`npm test` 等价于 `node --experimental-strip-types --test "lib/**/*.test.mjs"`。类型检查：

```bash
node_modules/.bin/tsc --noEmit
```

不要在这个工作区运行 `next build` 或 `npm run smoke:ui`（会污染 `.next/`，随后 `npm run dev` 会坏）。不要提交，不要改版本号，不要改 `CHANGELOG.md`，不要打 tag。不要改 `docs/plans/2026-10-29-remaining-work-plan.md`。

---

## 文件地图

| 文件 | 责任 |
|---|---|
| `lib/session-load-url.ts` | 请求哪一个叶子、响应叶子能不能覆盖屏幕、`sessionFetchPath` 是否带 `leafId` |
| `lib/session-load-url.test.mjs` | 上面三个函数的失败测试 |
| `lib/session-tail.ts` | `resolveTailLeafId`、`shouldUseFullContextCache`、`selectFullReadLeaf`；`resolveSessionTailPage` 按请求叶子切尾窗 |
| `lib/session-tail.test.mjs` | 分支 JSONL 的尾窗测试 |
| `app/api/sessions/[id]/route.ts` | 读取 `leafId`，侧枝不复用文件尖的全文缓存，也不把侧枝上下文写回缓存 |
| `hooks/useAgentSession.ts` | `branchLeafPinRef`；`loadSession` / `loadMoreMessages` 带上 pin；成功的 prompt 之后清 pin |
| `lib/path-security.ts` | 最后一段是符号链接（含悬空）时 `isNewPathWithinRoots` 返回 false |
| `lib/path-security.test.mjs` | 悬空链接回归 |
| `lib/safe-write.ts` | `writeFileNoFollow`：`lstat` + `O_NOFOLLOW` |
| `lib/safe-write.test.mjs` | 悬空链接写入不能在根外落盘；`.annovibe-uploads` 是链接时拒绝 |
| `app/api/file-tree/write/route.ts` | 用 `writeFileNoFollow` 覆盖写 |
| `app/api/files/[...path]/route.ts` | PUT 覆盖写、POST 上传独占创建，都走 `writeFileNoFollow` |
| `lib/image-uploads.ts` | 上传目录名是符号链接则拒绝；文件用 `writeFileNoFollow` |
| `lib/agent-event-model.ts` | `threadAgentEventState` |
| `lib/agent-event-model.test.mjs` | 同一轮里 `message_update` 然后 `message_end` 得到 `reset` |
| `lib/session-window.ts` | `pending:` 占位 id、`realEntryId` 对其返回 null、乐观插入对齐 |
| `lib/session-window.test.mjs` | 占位谓词和下标对齐 |
| `components/MessageList.tsx` | 不再 `realEntryId(id) ?? id` |
| `lib/search-budget.ts` | `shouldSkipSearchFile`、`takeEntriesWithinSearchBudget` |
| `lib/search-budget.test.mjs` | `scope=current` 也超限；条目扫描中途停 |
| `lib/session-list-guard.ts` | `lstat` 判断会话子目录和 jsonl 是否在会话根内 |
| `lib/session-list-guard.test.mjs` | 符号链接目录、指向根外的 jsonl |
| `lib/session-reader.ts` | `listAllSessions` / `listSessionsFast` 调用上面的守卫 |
| `app/api/search/route.ts` | 去掉 `scope !== "current"` 对字节上限的豁免；条目循环走时间预算 |
| `lib/external-app-guard.ts` | `assertExternalAppPaths`、`scrubExternalAppEnv` |
| `lib/external-app-guard.test.mjs` | 项目外符号链接被拒绝；`PATH` 保留、token 被删 |
| `lib/external-app-manager.ts` | `assertProjectFile` 和两处 `spawn` 改走守卫 |
| `lib/api-error-message.ts` | 模型测试、debug-models、应用代理的固定句子 |
| `lib/api-error-message.test.mjs` | 这些句子不包含异常原文 |
| `app/api/models-config/discover/route.ts` | catch 走通用 500 |
| `app/api/models-config/test/route.ts` | catch 走通用 500；已知的 Responses API 提示保持固定句子 |
| `app/api/debug-models/route.ts` | `errors[]` 只放固定句子 |
| `app/api/apps/route.ts` | 只有 `ExternalAppInputError` 的固定句子 `expose: true` |
| `app/api/apps/[id]/[[...path]]/route.ts` | 上游失败不再转发 `errorDetail` |

下面十个任务按这个顺序做。符号链接任务不要并进 React hook。

---

### Task 1: 纯函数决定文件尖能不能覆盖选中叶子

**Files:**

- Modify: `lib/session-load-url.ts`
- Test: `lib/session-load-url.test.mjs`

`session-load-url.ts` 目前没有 import。本任务从 `lib/session-window.ts` 引入 `realEntryId`。`session-window.ts` 自己没有 import，`node --test` 仍能加载。

- [x] **步骤 1：写失败测试**

在 `lib/session-load-url.test.mjs` 的 import 里加上 `adoptSessionLeaf`、`decideLeafReload`、`leafIdForSessionFetch`，并追加：

```js
test("a pinned leaf that is not the file tip is kept and the page must not replace it", () => {
  assert.equal(leafIdForSessionFetch("side:extra:0"), "side");
  assert.equal(leafIdForSessionFetch(null), null);
  assert.equal(leafIdForSessionFetch(""), null);
  assert.deepEqual(decideLeafReload("side:extra:0"), { requestLeafId: "side" });
  assert.deepEqual(decideLeafReload(null), { requestLeafId: null });

  const kept = adoptSessionLeaf({ pinnedLeafId: "side", responseLeafId: "tip" });
  assert.equal(kept.leafId, "side");
  assert.equal(kept.replaceMessages, false);
  assert.equal(kept.nextPin, "side");

  const same = adoptSessionLeaf({ pinnedLeafId: "side:extra:1", responseLeafId: "side" });
  assert.equal(same.leafId, "side");
  assert.equal(same.replaceMessages, true);
  assert.equal(same.nextPin, "side");
});

test("no pin follows the response leaf, including the tip after a successful send clears the pin", () => {
  const linear = adoptSessionLeaf({ pinnedLeafId: null, responseLeafId: "tip" });
  assert.deepEqual(linear, { leafId: "tip", replaceMessages: true, nextPin: null });

  const afterSend = adoptSessionLeaf({ pinnedLeafId: null, responseLeafId: "tip2" });
  assert.equal(afterSend.replaceMessages, true);
  assert.equal(afterSend.leafId, "tip2");
  assert.equal(afterSend.nextPin, null);

  const empty = adoptSessionLeaf({ pinnedLeafId: null, responseLeafId: null });
  assert.equal(empty.leafId, null);
  assert.equal(empty.replaceMessages, true);
  assert.equal(empty.nextPin, null);
});

test("replaceFetchLimit still clamps to 200", () => {
  assert.equal(replaceFetchLimit(40), 50);
  assert.equal(replaceFetchLimit(105), 105);
  assert.equal(replaceFetchLimit(250), 200);
});
```

`replaceFetchLimit` 的断言和现有测试重复也要留下，避免后面改 URL 时把上限改掉。

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/session-load-url.test.mjs
```

预期：FAIL，`adoptSessionLeaf is not a function`（或 `SyntaxError` / 导入解构得到 `undefined`）。现有的 `decideSessionLoadMerge` 测试还没跑到新断言。

- [x] **步骤 3：最小实现**

`lib/session-load-url.ts` 顶部：

```ts
import { realEntryId } from "./session-window";
```

在 `decideSessionLoadMerge` 之后加入：

```ts
/** Query value for GET /api/sessions/:id. Null omits `leafId` and means the file tip. */
export function leafIdForSessionFetch(entryId: string | null | undefined): string | null {
  return realEntryId(entryId);
}

export interface LeafReloadDecision {
  requestLeafId: string | null;
}

/** The hook clears the pin after a successful prompt. This function only reads the pin. */
export function decideLeafReload(pinnedLeafId: string | null | undefined): LeafReloadDecision {
  return { requestLeafId: leafIdForSessionFetch(pinnedLeafId) };
}

export interface AdoptedSessionLeaf {
  leafId: string | null;
  /** False：响应是另一支叶子，调用方保留屏幕上的消息和 pin。 */
  replaceMessages: boolean;
  nextPin: string | null;
}

export function adoptSessionLeaf(input: {
  pinnedLeafId: string | null | undefined;
  responseLeafId: string | null | undefined;
}): AdoptedSessionLeaf {
  const pin = leafIdForSessionFetch(input.pinnedLeafId);
  if (!pin) {
    return {
      leafId: input.responseLeafId ?? null,
      replaceMessages: true,
      nextPin: null,
    };
  }
  if ((input.responseLeafId ?? null) === pin) {
    return { leafId: pin, replaceMessages: true, nextPin: pin };
  }
  return { leafId: pin, replaceMessages: false, nextPin: pin };
}
```

不要改 `replaceFetchLimit` 和 `decideSessionLoadMerge`。本任务还不改 `sessionFetchPath` 的参数。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/session-load-url.test.mjs
```

预期：PASS。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 2: `GET /api/sessions/[id]` 按 `leafId` 返回该叶子的尾窗

**Files:**

- Modify: `lib/session-tail.ts`（`ResolveTailInput`、`assembleSkeletonPage`、`resolveSessionTailPage`）
- Modify: `app/api/sessions/[id]/route.ts`（`limit`/`offset` 分支和全文回退分支）
- Test: `lib/session-tail.test.mjs`

路由里的上限已经是 `Math.min(200, Number(limitParam))`（`route.ts` 里 `const limit = ...` 那一行）。不要改这一行。`sliceAlignedPage` 的 `CONTEXT_PAGE_HARD_CAP` 仍是 200。

`lib/session-tail.ts` 增加一行 import（`session-window.ts` 无依赖，测试仍可加载）：

```ts
import { realEntryId } from "./session-window";
```

- [x] **步骤 1：写失败测试**

在 `lib/session-tail.test.mjs` 已有的 `session-tail.ts` import 上追加 `resolveTailLeafId`、`shouldUseFullContextCache`、`selectFullReadLeaf`。追加下面的测试。夹具全部是 user 消息，避免 `sliceAlignedPage` 为了对齐 toolResult 再往前扩：

```js
function branchFixture(dir) {
  const rows = [{
    type: "session",
    version: 3,
    id: "44444444-4444-4444-4444-444444444444",
    timestamp: "2026-01-01T00:00:00.000Z",
    cwd: "/tmp/annovibe-branch",
  }];
  rows.push({
    type: "message",
    id: "root",
    parentId: null,
    timestamp: "2026-01-01T00:00:01.000Z",
    message: { role: "user", content: "root-text", timestamp: 1 },
  });
  let parent = "root";
  for (let i = 0; i <= 5; i += 1) {
    const id = `s${i}`;
    rows.push({
      type: "message",
      id,
      parentId: parent,
      timestamp: "2026-01-01T00:00:02.000Z",
      message: { role: "user", content: `side-${i}`, timestamp: 1 },
    });
    parent = id;
  }
  rows.push({
    type: "message",
    id: "t0",
    parentId: "root",
    timestamp: "2026-01-01T00:00:03.000Z",
    message: { role: "user", content: "tip-0", timestamp: 1 },
  });
  rows.push({
    type: "message",
    id: "t1",
    parentId: "t0",
    timestamp: "2026-01-01T00:00:04.000Z",
    message: { role: "user", content: "tip-1", timestamp: 1 },
  });
  const file = join(dir, "branch.jsonl");
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  return file;
}

test("resolveTailLeafId uses a known leaf and falls back to the file tip", () => {
  const known = ["root", "s5", "t1"];
  assert.equal(resolveTailLeafId(null, known, "t1"), "t1");
  assert.equal(resolveTailLeafId("s5", known, "t1"), "s5");
  assert.equal(resolveTailLeafId("s5:extra:0", known, "t1"), "s5");
  assert.equal(resolveTailLeafId("missing", known, "t1"), "t1");
  assert.equal(resolveTailLeafId("", known, "t1"), "t1");
});

test("full-context cache is only reused for the same leaf", () => {
  assert.equal(shouldUseFullContextCache("t1", null), true);
  assert.equal(shouldUseFullContextCache("t1", "t1"), true);
  assert.equal(shouldUseFullContextCache("s5", "s5:extra:0"), true);
  assert.equal(shouldUseFullContextCache("t1", "s5"), false);
  assert.deepEqual(selectFullReadLeaf({
    fileLeafId: "t1",
    requestedLeafId: "s5",
    knownIds: ["root", "s5", "t1"],
  }), { leafId: "s5", writeContextCache: false });
  assert.deepEqual(selectFullReadLeaf({
    fileLeafId: "t1",
    requestedLeafId: "missing",
    knownIds: ["t1"],
  }), { leafId: "t1", writeContextCache: true });
  assert.deepEqual(selectFullReadLeaf({
    fileLeafId: "t1",
    requestedLeafId: null,
    knownIds: ["t1"],
  }), { leafId: "t1", writeContextCache: true });
});

test("leafId tail is that leaf, and a foreign full cache is not sliced for it", () => {
  clearSessionTailCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-leaf-"));
  try {
    const file = branchFixture(dir);
    const side = resolveSessionTailPage({
      filePath: file,
      leafId: "s5",
      offset: 0,
      limit: 2,
    });
    const sideText = JSON.stringify(side.messages);
    assert.equal(side.leafId, "s5");
    assert.equal(sideText.includes("side-5"), true);
    assert.equal(sideText.includes("side-4"), true);
    assert.equal(sideText.includes("side-0"), false);
    assert.equal(sideText.includes("tip-1"), false);
    assert.equal(side.totalMessages, 7);
    assert.equal(side.hasMore, true);
    assert.equal(side.messages.length, side.entryIds.length);

    const older = resolveSessionTailPage({
      filePath: file,
      leafId: "s5:extra:0",
      offset: 2,
      limit: 2,
    });
    const olderText = JSON.stringify(older.messages);
    assert.equal(older.leafId, "s5");
    assert.equal(olderText.includes("side-2"), true);
    assert.equal(olderText.includes("side-3"), true);
    assert.equal(olderText.includes("side-5"), false);
    assert.equal(olderText.includes("tip-1"), false);

    const tip = resolveSessionTailPage({
      filePath: file,
      offset: 0,
      limit: 50,
    });
    const tipText = JSON.stringify(tip.messages);
    assert.equal(tip.leafId, "t1");
    assert.equal(tipText.includes("tip-1"), true);
    assert.equal(tipText.includes("side-5"), false);

    const unknown = resolveSessionTailPage({
      filePath: file,
      leafId: "missing",
      offset: 0,
      limit: 50,
    });
    assert.equal(unknown.leafId, "t1");
    assert.equal(JSON.stringify(unknown.messages).includes("tip-1"), true);

    const cached = resolveSessionTailPage({
      filePath: file,
      cachedFull: {
        messages: [{ role: "user", content: "tip-only", timestamp: 1 }],
        entryIds: ["t1"],
        thinkingLevel: "off",
        model: null,
      },
      cachedLeafId: "t1",
      leafId: "s5",
      offset: 0,
      limit: 50,
    });
    assert.equal(cached.source === "full-cache", false);
    assert.equal(cached.leafId, "s5");
    assert.equal(JSON.stringify(cached.messages).includes("side-5"), true);
    assert.equal(JSON.stringify(cached.messages).includes("tip-only"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

文件顶部的 `node:fs` import 需要有 `mkdtempSync`、`writeFileSync`、`rmSync`（现有测试已经引入）。`tmpdir` 和 `join` 也已经在文件里。

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/session-tail.test.mjs
```

预期：FAIL，`resolveTailLeafId is not a function`。今天的 `resolveSessionTailPage` 会忽略 `leafId`，即使导入补上了，不传 `leafId` 的旧测试仍应保持原样；新测试在函数不存在时就会失败。

- [x] **步骤 3：最小实现**

`ResolveTailInput` 增加可选字段：

```ts
leafId?: string | null;
/** 与 cachedFull 对应的叶子。请求了另一支叶子时不能切片这份缓存。 */
cachedLeafId?: string | null;
```

在 `assembleSkeletonPage` 上方增加：

```ts
export function resolveTailLeafId(
  requested: string | null | undefined,
  knownIds: readonly string[],
  fileTipId: string | null,
): string | null {
  const real = realEntryId(requested);
  if (!real) return fileTipId;
  return knownIds.includes(real) ? real : fileTipId;
}

export function shouldUseFullContextCache(
  cachedLeafId: string | null | undefined,
  requestedLeafId: string | null | undefined,
): boolean {
  const requested = realEntryId(requestedLeafId);
  if (!requested) return true;
  return cachedLeafId === requested;
}

export function selectFullReadLeaf(input: {
  fileLeafId: string | null;
  requestedLeafId: string | null | undefined;
  knownIds: readonly string[];
}): { leafId: string | null; writeContextCache: boolean } {
  const leafId = resolveTailLeafId(input.requestedLeafId, input.knownIds, input.fileLeafId);
  return { leafId, writeContextCache: leafId === input.fileLeafId };
}
```

`assembleSkeletonPage` 里现在是：

```ts
const leafId = skeletons.length > 0 ? skeletons[skeletons.length - 1].id : null;
```

换成：

```ts
const fileTipId = skeletons.length > 0 ? skeletons[skeletons.length - 1].id : null;
const leafId = resolveTailLeafId(
  input.leafId,
  skeletons.map((sk) => sk.id),
  fileTipId,
);
```

后面的 `contextSettingsFromEntries`、`contextProducingIds`、`shadowedForLeaf` 和返回值里的 `leafId` 继续用这个变量。

`resolveSessionTailPage` 开头现在是 `if (input.cachedFull) return sliceFullCache(input);`。换成：

```ts
if (input.cachedFull && shouldUseFullContextCache(input.cachedLeafId, input.leafId)) {
  return sliceFullCache(input);
}
```

`sliceFullCache` 仍返回 `leafId: null`。路由在 `source === "full-cache"` 时继续用 `cachedForTail.leafId`，这一行不要改：

```ts
const leafId = page.source === "full-cache" && cachedForTail ? cachedForTail.leafId : page.leafId;
```

`app/api/sessions/[id]/route.ts` 的 import 改为从 `@/lib/session-tail` 同时取出 `resolveSessionTailPage`、`sliceAlignedPage`、`shouldUseFullContextCache`、`selectFullReadLeaf`。

在 `kind === "info" || kind === "tail"` 里，`resolveSessionTailPage` 调用改为：

```ts
const requestedLeafId = url.searchParams.get("leafId");
const cachedForTail = getCachedSessionContext(id, currentMtime);
const cacheCompatible = !!cachedForTail
  && deferralCompatible(cachedForTail.context.messages, {
    deferThinking,
    deferToolResultImages,
  });
const useFullCache = !!cachedForTail
  && cacheCompatible
  && shouldUseFullContextCache(cachedForTail.leafId, requestedLeafId);
const page = resolveSessionTailPage({
  filePath,
  cachedFull: useFullCache && cachedForTail ? {
    messages: cachedForTail.context.messages,
    entryIds: cachedForTail.context.entryIds ?? [],
    thinkingLevel: cachedForTail.context.thinkingLevel,
    model: cachedForTail.context.model,
    compactions: cachedForTail.context.compactions,
  } : null,
  cachedLeafId: cachedForTail?.leafId ?? null,
  leafId: requestedLeafId,
  offset: kind === "info" ? 0 : offset,
  limit: kind === "info" ? 1 : limit,
  mapMessage,
});
```

删掉这段前面原来的 `const cachedForTail = ...` 和 `const cacheCompatible = ...`，避免声明两次。`limit` 的 `Math.min(200, ...)` 保持不动。

全文回退分支里，把：

```ts
const leafId = cached ? cached.leafId : sm!.getLeafId();
```

换成：

```ts
const fileLeafId = cached ? cached.leafId : sm!.getLeafId();
const selectedLeaf = selectFullReadLeaf({
  fileLeafId,
  requestedLeafId: url.searchParams.get("leafId"),
  knownIds: (entries as { id: string }[]).map((entry) => entry.id),
});
const leafId = selectedLeaf.leafId;
```

构建 context 的条件加上 `selectedLeaf.writeContextCache`。侧枝只用于这次响应，不写进按 session id 存的那一份缓存（那份缓存的 `context` 属于文件尖；`/context` 路由的注释已经说明换叶子不能回写）：

```ts
if (
  cached
  && selectedLeaf.writeContextCache
  && deferralCompatible(cached.context.messages, { deferThinking, deferToolResultImages })
  && (!wantsDeferredContext || hasDeferredBlocks(cached.context))
) {
  context = cached.context;
} else {
  context = buildSessionContext(entries as never, leafId, {
    deferThinking,
    deferToolResultImages,
  });
  if (selectedLeaf.writeContextCache) {
    setCachedSessionContext(id, {
      entries: entries as never,
      tree: rawTree as never,
      leafId,
      context,
      filePath,
      mtime: currentMtime,
      header,
    });
  }
}
```

`limit > 0` 时现有的 `sliceAlignedPage` 继续切 `context.messages`。侧枝和文件尖用同一套 offset / limit。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/session-tail.test.mjs
```

预期：PASS（含本文件里原有的线性尾窗测试）。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 3: `loadSession` 在 pin 存在时请求该叶子，成功发送之后跟随新的文件尖

**Files:**

- Modify: `lib/session-load-url.ts`（`sessionFetchPath` 第四个参数）
- Modify: `lib/session-load-url.test.mjs`
- Modify: `hooks/useAgentSession.ts`

Hook 不单测。URL 和 Task 1 的纯函数是测试缝。`reconcileAgentState`、15 秒 interval、completion sync、stall、abort、bash、compact 都已经调用 `loadSession`，不要在那些函数里再写一套叶子判断。

服务端 `rpc-manager.ts` 的 `case "prompt"` 在 `navigateTree` 之前就 `emit({ type: "prompt_admitted" })`。POST 要等 `navigateTree` 和 preflight 都结束才返回。因此 pin 在已有会话的 `sendAgentCommand` **成功返回之后**清掉。不要在 `prompt_admitted` 上清 pin，也不要在那里重载会话，也不要改 `runStartedAt`。发送失败（含 navigate 失败和 409）保留 pin。切换到另一个 session id 时清 pin。

- [x] **步骤 1：写失败测试**

追加到 `lib/session-load-url.test.mjs`：

```js
test("session fetch asks for the pinned leaf, strips :extra:, and still clamps replace to 200", () => {
  const pinned = decideLeafReload("side:extra:1");
  assert.equal(pinned.requestLeafId, "side");
  const replaced = sessionFetchPath("abc", "replace", 80, pinned.requestLeafId);
  assert.match(replaced, /limit=80/);
  assert.match(replaced, /offset=0/);
  assert.match(replaced, /leafId=side(?:&|$)/);
  assert.equal(replaced.includes("extra"), false);

  const clamped = sessionFetchPath("abc", "replace", 250, "side");
  assert.match(clamped, /limit=200/);
  assert.match(clamped, /leafId=side(?:&|$)/);

  const mounted = sessionFetchPath("abc", "mount", 40, "side");
  assert.match(mounted, /includeState/);
  assert.match(mounted, /limit=50/);
  assert.match(mounted, /leafId=side(?:&|$)/);

  const page = sessionFetchPath("abc", "page", 60, "side");
  assert.match(page, /limit=50/);
  assert.match(page, /offset=60/);
  assert.match(page, /leafId=side(?:&|$)/);

  const tip = sessionFetchPath("abc", "page", 0, decideLeafReload(null).requestLeafId);
  assert.equal(tip.includes("leafId="), false);
  assert.match(tip, /limit=50/);
  assert.match(tip, /offset=0/);
});
```

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/session-load-url.test.mjs
```

预期：FAIL，`sessionFetchPath("abc", "replace", 80, "side")` 不含 `leafId=side`（第四个参数今天被忽略）。

- [x] **步骤 3：最小实现**

`sessionFetchPath` 签名改为：

```ts
export function sessionFetchPath(
  sessionId: string,
  mode: "mount" | "page" | "replace",
  offsetOrWindowCount?: number,
  leafId?: string | null,
): string {
  const leaf = leafIdForSessionFetch(leafId);
  const leafQuery = leaf ? `&leafId=${encodeURIComponent(leaf)}` : "";
  const base = `/api/sessions/${encodeURIComponent(sessionId)}`;
  if (mode === "mount") {
    const limit = replaceFetchLimit(offsetOrWindowCount ?? 50);
    return `${base}?includeState&limit=${limit}&offset=0&${deferFlags()}${leafQuery}`;
  }
  if (mode === "replace") {
    const limit = replaceFetchLimit(offsetOrWindowCount ?? 50);
    return `${base}?limit=${limit}&offset=0&${deferFlags()}${leafQuery}`;
  }
  const off = offsetOrWindowCount ?? 0;
  return `${base}?limit=50&offset=${off}&${deferFlags()}${leafQuery}`;
}
```

`replaceFetchLimit` 的函数体不动。不传第四个参数时 URL 与今天一致。

`hooks/useAgentSession.ts`：

import 改为：

```ts
import { adoptSessionLeaf, decideLeafReload, decideSessionLoadMerge, sessionFetchPath } from "@/lib/session-load-url";
import { appendUnseenPageEntries, prependOlderPageEntries, realEntryId } from "@/lib/session-window";
```

在 `activeLeafIdRef` 旁边：

```ts
/** 用户点选的、还不是“发送成功之后的文件尖”的叶子。null 表示跟随文件尖。 */
const branchLeafPinRef = useRef<string | null>(null);
```

`loadSession` 在快路径之前先算请求叶子：

```ts
const { requestLeafId } = decideLeafReload(branchLeafPinRef.current);
```

快路径不能把“有 pin 时写下的侧枝缓存”当成文件尖。`requestLeafId === null` 只接受 `followsFileTip === true` 的缓存；有 pin 时只接受 `cached.leafId === requestLeafId`。缺这个标志的旧缓存一律不算命中，改走网络。

`lib/session-message-cache.ts` 的 `CachedSessionEntry` 增加可选字段 `followsFileTip?: boolean`。`setCachedSession` 的调用方显式传入。

```ts
if (!includeState && !replace && !agentRunningRef.current && !bypassCache) {
  const cached = getCachedSession(sid);
  const cacheOk = !!cached && (requestLeafId
    ? cached.leafId === requestLeafId
    : cached.followsFileTip === true);
  if (cached && cacheOk) {
    // 保持现有的 setMessages / setEntryIds / activeLeafIdRef = cached.leafId
    // 不要改 branchLeafPinRef
    return null;
  }
}
```

三处 `sessionFetchPath` 都加上第四个参数 `requestLeafId`：

```ts
const url = includeState
  ? sessionFetchPath(sid, "mount", mountWindow, requestLeafId)
  : replace
    ? sessionFetchPath(sid, "replace", windowMessageCountRef.current, requestLeafId)
    : sessionFetchPath(sid, "page", 0, requestLeafId);
```

`const d = await res.json()` 之后，删掉无条件的：

```ts
activeLeafIdRef.current = d.leafId;
setActiveLeafId(d.leafId);
```

换成：

```ts
const adopted = adoptSessionLeaf({
  pinnedLeafId: branchLeafPinRef.current,
  responseLeafId: d.leafId,
});
branchLeafPinRef.current = adopted.nextPin;
if (!adopted.replaceMessages) {
  return d.agentState ?? null;
}
setData(d);
activeLeafIdRef.current = adopted.leafId;
setActiveLeafId(adopted.leafId);
```

把原来的 `setData(d)` 从这段前面挪走，避免拒绝覆盖时把文件尖的 `data.context` 写进状态。`!adopted.replaceMessages` 时不要改 `messagesRef`、`entryIdsRef`、`loadedEarlierRef`。`finally` 里的 loading 清理保持原样。

后面 keep-append 和 replace 两处 `setCachedSession` 的 `leafId: d.leafId` 改成 `leafId: adopted.leafId`，并加 `followsFileTip: requestLeafId === null`。`loadContext` 里的 `setCachedSession` 加 `followsFileTip: false`。`decideSessionLoadMerge`、`replace && !d.hasMore` 时把 `loadedEarlierRef` 置 false、以及 `loadedEarlier` 只在 `loadMoreMessages` 里 `next.appended > 0` 时设为 true，这三处都不要改。

`loadMoreMessages` 里：

```ts
const { requestLeafId } = decideLeafReload(branchLeafPinRef.current);
const res = await fetch(sessionFetchPath(sid, "page", offset, requestLeafId));
```

解析 JSON 的类型加上 `leafId?: string | null`。在 `prependOlderPageEntries` 之前：

```ts
const adopted = adoptSessionLeaf({
  pinnedLeafId: branchLeafPinRef.current,
  responseLeafId: d.leafId ?? null,
});
if (!adopted.replaceMessages) {
  suppressScrollRef.current = false;
  return;
}
```

`handleNavigate` 整段换成：

```ts
const handleNavigate = useCallback(async (entryId: string) => {
  const sid = sessionIdRef.current;
  if (!sid) return;
  const target = realEntryId(entryId);
  if (!target) return;
  liveCompletedEntryIdsRef.current.delete(sid);
  invalidateCachedSession(sid);
  branchLeafPinRef.current = target;
  activeLeafIdRef.current = target;
  setActiveLeafId(target);
  await loadContext(sid, target);
}, [loadContext]);
```

`handleLeafChange` 整段换成：

```ts
const handleLeafChange = useCallback(async (leafId: string | null) => {
  const target = realEntryId(leafId);
  branchLeafPinRef.current = target;
  activeLeafIdRef.current = target;
  setActiveLeafId(target);
  const sid = sessionIdRef.current;
  if (!sid) return;
  liveCompletedEntryIdsRef.current.delete(sid);
  invalidateCachedSession(sid);
  await loadContext(sid, target);
}, [loadContext]);
```

`loadContext` 仍请求 `/api/sessions/:id/context?leafId=`，它会把整支叶子画出来并把 `loadedEarlierRef` 设为 false。接下来的空闲 `loadSession` 会用同一叶子的 `limit=50` 尾窗重画；聚焦对账的 `replace: true` 会用 `replaceFetchLimit`（最大 200）重画同一叶子。这是本任务要的重画，不要为了保住 `/context` 的全文去跳过 `loadSession`。

`handleSend` 里现有的 `const currentLeafId = activeLeafIdRef.current` 改为：

```ts
const currentLeafId = realEntryId(activeLeafIdRef.current);
```

pending 记录和 `sendAgentCommand` 的 `leafId` 都继续用这个 `currentLeafId`。只在已有会话、`await sendAgentCommand(...)` 成功之后：

```ts
branchLeafPinRef.current = null;
invalidateCachedSession(session.id);
```

发送过程中的 reload 可能又把侧枝写进缓存。清 pin 时再作废一次，避免下一次不带 `leafId` 的快路径读到侧枝。

`catch` 里不要清 pin。新建会话的 `POST /api/agent/new` 分支没有 pin，不要清。

挂载 effect 里，在 `sessionIdRef.current = session.id` 之前：

```ts
if (sessionIdRef.current !== session.id) {
  branchLeafPinRef.current = null;
}
```

`sessionIdRef` 的初值已经是 `session?.id ?? null`，第一次挂载不会误清。同一个 session 因为 effect 依赖变化而重跑时 pin 还在，`loadSession` 会带上 `leafId`。

`handleAgentEvent` 里 `prompt_admitted` 只保留现有的 `setRunStartedAt(Date.now())`。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/session-load-url.test.mjs
```

预期：PASS。原有 “mount 不含 `tail=`” 之类的断言仍然通过，因为没传 `leafId` 时查询串里没有 `leafId=`。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 4: 悬空符号链接不能通过 `isNewPathWithinRoots`

**Files:**

- Modify: `lib/path-security.ts`（`isNewPathWithinRoots`）
- Test: `lib/path-security.test.mjs`

不要改 `isExistingPathWithinRoots` 的函数体。指向根外的已存在目录链接仍然靠 `realpath` 拒绝。

- [x] **步骤 1：写失败测试**

`lib/path-security.test.mjs` 的 import 增加 `lstatSync`（`node:fs`）和 `isNewPathWithinRoots`。不要改现有 “follows symlinks out of an allowed root” 测试的函数体。追加：

```js
test("isNewPathWithinRoots rejects a dangling symlink at the last segment", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-dangling-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  const link = join(root, "escape.txt");
  symlinkSync(join(outside, "missing.txt"), link);
  try {
    assert.equal(isNewPathWithinRoots(link, [root]), false);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(isNewPathWithinRoots(join(root, "brand-new.txt"), [root]), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a new file through an existing directory symlink that points outside stays rejected", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-dirlink-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");
  symlinkSync(outside, join(root, "linked"));
  try {
    assert.equal(isExistingPathWithinRoots(join(root, "linked", "secret.txt"), [root]), false);
    assert.equal(isNewPathWithinRoots(join(root, "linked", "new.txt"), [root]), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
```

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/path-security.test.mjs
```

预期：FAIL，`isNewPathWithinRoots(link, [root])` 今天是 `true`，断言期望 `false`。目录链接那条在今天的 `realpath` 逻辑下可以通过；整文件仍因悬空链接失败。

- [x] **步骤 3：最小实现**

`lib/path-security.ts` 的 fs import 改为：

```ts
import { existsSync, lstatSync, realpathSync } from "fs";
```

`isNewPathWithinRoots` 在词法检查通过之后、向上走父目录之前：

```ts
export function isNewPathWithinRoots(target: string, allowedRoots: Iterable<string>): boolean {
  if (!isPathWithinRoots(target, allowedRoots)) return false;

  try {
    if (lstatSync(target).isSymbolicLink()) return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") return false;
  }

  let cursor = target;
  for (let depth = 0; depth < 64; depth++) {
    if (isExistingPathWithinRoots(cursor, allowedRoots)) return true;
    if (existsSync(cursor)) return false;
    const parent = path.join(cursor, "..");
    if (parent === cursor) return false;
    cursor = parent;
  }
  return false;
}
```

只对调用方传入的整段路径做 `lstat`。父目录里已经存在、并且指向根外的目录链接，仍由循环里的 `isExistingPathWithinRoots` 拒绝。不要对悬空链接 `unlink`。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/path-security.test.mjs
```

预期：PASS。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 5: 用户路径写入使用 `O_NOFOLLOW`，上传目录名是链接则拒绝

**Files:**

- Create: `lib/safe-write.ts`
- Create: `lib/safe-write.test.mjs`
- Modify: `app/api/file-tree/write/route.ts`
- Modify: `app/api/files/[...path]/route.ts`（`PUT` 与 `POST` `type=upload`）
- Modify: `lib/image-uploads.ts`

不改鉴权、Host、CSP。不改 `file-tree/mkdir`、`soul`、`harness`。父目录 `mkdirSync` 只在 `file-tree/write` 里保留；最后一段的写入改走新函数。

- [x] **步骤 1：写失败测试**

新建 `lib/safe-write.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { isNewPathWithinRoots } = await import("./path-security.ts");
const { writeFileNoFollow } = await import("./safe-write.ts");
const { saveBase64Images } = await import("./image-uploads.ts");

function tree() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-nofollow-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  return { base, root, outside };
}

test("dangling symlink is not an allowed new path and writeFileNoFollow does not create the outside target", () => {
  const { base, root, outside } = tree();
  const outsideFile = join(outside, "pwned.txt");
  const link = join(root, "dangling.txt");
  symlinkSync(outsideFile, link);
  try {
    assert.equal(isNewPathWithinRoots(link, [root]), false);
    assert.throws(
      () => writeFileNoFollow(link, "owned"),
      (error) => error && error.code === "ELOOP",
    );
    assert.equal(existsSync(outsideFile), false);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("writeFileNoFollow does not follow a symlink whose target already exists inside the root", () => {
  const { base, root } = tree();
  const real = join(root, "real.txt");
  const alias = join(root, "alias.txt");
  writeFileSync(real, "kept");
  symlinkSync(real, alias);
  try {
    assert.throws(
      () => writeFileNoFollow(alias, "changed"),
      (error) => error && error.code === "ELOOP",
    );
    assert.equal(readFileSync(real, "utf8"), "kept");
    assert.equal(lstatSync(alias).isSymbolicLink(), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("writeFileNoFollow creates a regular file and exclusive mode does not truncate it", () => {
  const { base, root } = tree();
  const file = join(root, "new.txt");
  try {
    writeFileNoFollow(file, "ok");
    assert.equal(readFileSync(file, "utf8"), "ok");
    assert.throws(
      () => writeFileNoFollow(file, "second", { exclusive: true }),
      (error) => error && error.code === "EEXIST",
    );
    assert.equal(readFileSync(file, "utf8"), "ok");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a symlinked .annovibe-uploads directory is refused and not unlinked", () => {
  const { base, root, outside } = tree();
  const link = join(root, ".annovibe-uploads");
  symlinkSync(outside, link);
  try {
    assert.throws(() => saveBase64Images(root, [{
      data: Buffer.from("hi").toString("base64"),
      mimeType: "image/png",
      name: "pic.png",
    }]));
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
```

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/safe-write.test.mjs
```

预期：FAIL，`Cannot find module` 指向 `./safe-write.ts`。

- [x] **步骤 3：最小实现**

新建 `lib/safe-write.ts`：

```ts
import { closeSync, constants, lstatSync, openSync, writeSync } from "fs";

function loopError(filePath: string): NodeJS.ErrnoException {
  const error = new Error(`ELOOP: refusing to follow symlink ${filePath}`) as NodeJS.ErrnoException;
  error.code = "ELOOP";
  return error;
}

/**
 * 最后一段是符号链接时不创建、不覆盖目标。
 * Linux 上 O_NOFOLLOW 对最后一段链接返回 ELOOP，用来堵住 lstat 和 open 之间的替换。
 */
export function writeFileNoFollow(
  filePath: string,
  data: string | Buffer,
  options?: { exclusive?: boolean; mode?: number },
): void {
  try {
    if (lstatSync(filePath).isSymbolicLink()) throw loopError(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP") throw error;
    if (code !== "ENOENT") throw error;
  }

  const flags = constants.O_WRONLY
    | constants.O_CREAT
    | constants.O_NOFOLLOW
    | (options?.exclusive ? constants.O_EXCL : constants.O_TRUNC);
  const fd = openSync(filePath, flags, options?.mode ?? 0o666);
  try {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    let offset = 0;
    while (offset < buf.length) {
      const written = writeSync(fd, buf, offset, buf.length - offset);
      if (written <= 0) {
        const error = new Error("short write") as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      }
      offset += written;
    }
  } finally {
    closeSync(fd);
  }
}
```

`lib/image-uploads.ts` 增加：

```ts
import { writeFileNoFollow } from "./safe-write";
```

`ensureUploadsDir` 换成：

```ts
function ensureUploadsDir(cwd: string): string {
  const dir = uploadsDirForCwd(cwd);
  try {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink()) {
      const error = new Error("Refusing to use a symlinked upload directory") as NodeJS.ErrnoException;
      error.code = "ELOOP";
      throw error;
    }
    if (!st.isDirectory()) {
      const error = new Error("Upload directory is not a directory") as NodeJS.ErrnoException;
      error.code = "ENOTDIR";
      throw error;
    }
    return dir;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
```

ENOENT 才 `mkdirSync`。不要 `unlink` 用户的链接。

`saveBase64Images` 里的 `fs.writeFileSync(target, buffer, { flag: "wx" })` 换成：

```ts
writeFileNoFollow(target, buffer, { exclusive: true });
```

`EEXIST` 仍 `continue`。`ELOOP` 不是 `EEXIST`，跳出循环并抛出。不要 unlink。

`app/api/file-tree/write/route.ts` 引入 `writeFileNoFollow`，把 `fs.writeFileSync(filePath, body.content ?? "", "utf-8")` 换成：

```ts
writeFileNoFollow(filePath, body.content ?? "");
```

父目录的 `fs.mkdirSync(dir, { recursive: true })` 保留。现有的 write `catch` 已经用 `apiErrorResponse(..., { status: 403 })`，`ELOOP` 会变成通用 403，不会把路径放进响应。

`app/api/files/[...path]/route.ts` 的 `PUT` 把 `fs.writeFileSync(filePath, body.content, "utf-8")` 换成：

```ts
try {
  writeFileNoFollow(filePath, body.content);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === "ELOOP") {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  throw error;
}
```

`POST` 上传循环里的 `fs.writeFileSync(target.path, buffer, { flag: "wx" })` 换成：

```ts
writeFileNoFollow(target.path, buffer, { exclusive: true });
```

`EEXIST` 的 `continue` 保留。外层 catch 今天已经把非权限错误收成 `"Could not save file"`，不要把 `error.message` 放进 `failed[].error`。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/safe-write.test.mjs
```

预期：PASS。然后再跑 Task 4 的文件，确认已有“指向现存文件的链接”测试仍通过：

```bash
node --experimental-strip-types --test lib/path-security.test.mjs
```

预期：PASS。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 6: 同一块 SSE 里的下一条事件读到上一条的补丁

**Files:**

- Modify: `lib/agent-event-model.ts`
- Modify: `lib/agent-event-model.test.mjs`
- Modify: `hooks/useAgentSession.ts`（`applyAgentEventPatch`）

`lib/sse-reader.ts` 的 `consumeSSEStream` 对一个 TCP 块 `split("\n")` 后同步调用 `processLine` → `onEvent`。`handleAgentEvent` 在返回前必须已经把补丁写进 `eventStateRef`。渲染期那段赋值保留：

```ts
eventStateRef.current = {
  runtime: agentRunning ? "running" : "idle",
  phase: agentPhase,
  retry: retryInfo,
  isCompacting,
  compactError,
  error: agentError,
  queued: queuedMessages,
};
```

不要改 delta-only 的线上格式。不要改 “threaded 状态已经是 idle 时，`message_end` 不能重新打开 spinner” 的规则。`reduceAgentEvent` 的 `message_end` 分支保持原样。

- [x] **步骤 1：写失败测试**

`lib/agent-event-model.test.mjs` 的 import 加上 `threadAgentEventState`。追加：

```js
test("null patch fields stick and omitted fields stay", () => {
  const next = threadAgentEventState(
    { ...idle, error: "x", retry: { attempt: 1, maxAttempts: 2 } },
    { error: null, retry: null },
  );
  assert.equal(next.error, null);
  assert.equal(next.retry, null);
  assert.equal(next.runtime, "idle");
});

test("message_update then message_end in one chunk resets when the patch is threaded", () => {
  const first = reduce(idle, {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "x" },
  });
  assert.equal(first.patch.runtime, "running");
  const mid = threadAgentEventState(idle, first.patch);
  const message = { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 7 };
  const second = reduce(mid, { type: "message_end", message, __entryId: "e2" });
  assert.deepEqual(second.streamAction, { type: "reset" });
  assert.equal(second.effects[0].type, "completed-message");
});

test("a message_end threaded onto idle still does not reset", () => {
  const message = { role: "assistant", content: [], timestamp: 8 };
  const first = reduce(idle, { type: "message_end", message });
  const mid = threadAgentEventState(idle, first.patch);
  assert.equal(mid.runtime, "idle");
  assert.equal(first.streamAction, undefined);
  const second = reduce(mid, { type: "message_end", message });
  assert.equal(second.streamAction, undefined);
});
```

文件里已有的 “stale message_end after the run finished” 测试不要删。

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/agent-event-model.test.mjs
```

预期：FAIL，`threadAgentEventState is not a function`。

- [x] **步骤 3：最小实现**

`lib/agent-event-model.ts` 在 `reduceAgentEvent` 前面导出：

```ts
/** 把一条事件的 patch 收进下一条事件要读的状态。缺省字段保留，显式 null 覆盖。 */
export function threadAgentEventState(
  state: AgentEventState,
  patch: Partial<AgentEventState>,
): AgentEventState {
  return { ...state, ...patch };
}
```

`hooks/useAgentSession.ts` 从 `@/lib/agent-event-model` 的 import 加上 `threadAgentEventState`。`applyAgentEventPatch` 第一行先写 ref，再做现有的 `setState`。`!== undefined` 判断保持不变，这样 `null` 会进入 React state：

```ts
const applyAgentEventPatch = useCallback((patch: Partial<AgentEventState>) => {
  eventStateRef.current = threadAgentEventState(eventStateRef.current, patch);
  if (patch.runtime !== undefined) {
    const running = patch.runtime === "running";
    agentRunningRef.current = running;
    setAgentRunning(running);
  }
  if (patch.phase !== undefined) setAgentPhase(patch.phase);
  if (patch.retry !== undefined) setRetryInfo(patch.retry);
  if (patch.isCompacting !== undefined) setIsCompacting(patch.isCompacting);
  if (patch.compactError !== undefined) setCompactError(patch.compactError);
  if (patch.error !== undefined) setAgentError(patch.error);
  if (patch.queued !== undefined) setQueuedMessages(patch.queued);
}, []);
```

`handleAgentEvent` 继续 `reduceAgentEvent(eventStateRef.current, event, ...)` 然后 `applyAgentEventPatch(result.patch)`。不要在 hook 里再写一套 running/idle 规则。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/agent-event-model.test.mjs
```

预期：PASS。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 7: 乐观用户气泡写入占位 entry id，fork / navigate 不发送它

**Files:**

- Modify: `lib/session-window.ts`
- Modify: `lib/session-window.test.mjs`
- Modify: `hooks/useAgentSession.ts`（`handleSend`、`acceptCompletedMessage`、`handleFork`）
- Modify: `components/MessageList.tsx`

占位前缀是 `pending:`。`realEntryId` 对它返回 null，`:extra:` 仍剥掉后缀。完成同步走现有的 `loadSession(..., { replace: true })`，replace 分支把 `entryIdsRef` 换成文件里的 id，占位符随之消失。不要另写替换表。

`windowMessageCountRef` / `loadedMessagesCount` 仍然只数文件 id。占位符不增加这个计数。`handleSend` 今天不改 `windowMessageCountRef`，插入占位符时也不要改。失败回滚时也不要减它。

- [x] **步骤 1：写失败测试**

把 `lib/session-window.test.mjs` 顶部的 import 换成下面这一段（保留文件里其余测试）。占位符断言写在这个文件里。`leafId` 查询串的断言追加到 `lib/session-load-url.test.mjs`，因为 `leafIdForSessionFetch` 已经调用 `realEntryId`。

`lib/session-window.test.mjs`：

```js
const {
  appendUnseenPageEntries,
  prependOlderPageEntries,
  realEntryId,
  pendingEntryId,
  isPendingEntryId,
  withOptimisticUserEntry,
  withCompletedAssistantEntry,
  dropOptimisticUserEntry,
  fileEntryCount,
} = await import("./session-window.ts");

test("pending placeholder is not a real entry id and stays index-aligned", () => {
  assert.equal(pendingEntryId("local-1"), "pending:local-1");
  assert.equal(isPendingEntryId("pending:local-1"), true);
  assert.equal(isPendingEntryId("abc"), false);
  assert.equal(realEntryId("pending:local-1"), null);
  assert.equal(realEntryId("abc:extra:0"), "abc");
  assert.equal(realEntryId("abc"), "abc");

  const user = withOptimisticUserEntry(["m0"], ["e0"], "user", "local-1");
  assert.deepEqual(user.messages, ["m0", "user"]);
  assert.deepEqual(user.entryIds, ["e0", "pending:local-1"]);
  assert.equal(user.messages.length, user.entryIds.length);
  assert.equal(fileEntryCount(user.entryIds), 1);

  const done = withCompletedAssistantEntry(user.messages, user.entryIds, "assistant", "asst-1");
  assert.deepEqual(done.messages, ["m0", "user", "assistant"]);
  assert.deepEqual(done.entryIds, ["e0", "pending:local-1", "asst-1"]);
  assert.equal(done.messages.length, done.entryIds.length);
  assert.equal(realEntryId(done.entryIds[1]), null);
  assert.equal(realEntryId(done.entryIds[2]), "asst-1");
  assert.equal(fileEntryCount(done.entryIds), 2);
  assert.equal(fileEntryCount(["a", "a:extra:0", "pending:x"]), 2);

  const dropped = dropOptimisticUserEntry(done.messages, done.entryIds, "user", "local-1");
  assert.deepEqual(dropped.messages, ["m0", "assistant"]);
  assert.deepEqual(dropped.entryIds, ["e0", "asst-1"]);
  assert.equal(dropped.messages.length, dropped.entryIds.length);
});
```

`lib/session-load-url.test.mjs` 追加：

```js
test("a pending placeholder is omitted from the session leaf query", () => {
  assert.equal(leafIdForSessionFetch("pending:local-1"), null);
  const path = sessionFetchPath("abc", "replace", 50, "pending:local-1");
  assert.equal(path.includes("leafId="), false);
  assert.match(path, /limit=50/);
});
```

现有 `realEntryId strips projection extras` 测试保留。

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/session-window.test.mjs lib/session-load-url.test.mjs
```

预期：FAIL。`pendingEntryId` 不存在；在补上导出之前，`realEntryId("pending:local-1")` 今天会返回 `"pending:local-1"` 而不是 `null`。

- [x] **步骤 3：最小实现**

用下面这一段替换 `lib/session-window.ts` 里现有的 `realEntryId`。`isPendingEntryId` 写在 `realEntryId` 前面，`fileEntryCount` 写在 `realEntryId` 后面。不要保留旧的 `realEntryId`。

```ts
export const PENDING_ENTRY_ID_PREFIX = "pending:";

export function pendingEntryId(localId: string): string {
  return `${PENDING_ENTRY_ID_PREFIX}${localId}`;
}

export function isPendingEntryId(entryId: string | null | undefined): boolean {
  return typeof entryId === "string" && entryId.startsWith(PENDING_ENTRY_ID_PREFIX);
}

export function realEntryId(entryId: string | undefined | null): string | null {
  if (!entryId || isPendingEntryId(entryId)) return null;
  const idx = entryId.indexOf(":extra:");
  return idx >= 0 ? entryId.slice(0, idx) : entryId;
}

export function fileEntryCount(entryIds: readonly string[]): number {
  let count = 0;
  for (const id of entryIds) {
    if (realEntryId(id)) count += 1;
  }
  return count;
}

export function withOptimisticUserEntry<T>(
  messages: readonly T[],
  entryIds: readonly string[],
  message: T,
  localId: string,
): { messages: T[]; entryIds: string[] } {
  return {
    messages: [...messages, message],
    entryIds: [...entryIds, pendingEntryId(localId)],
  };
}

export function withCompletedAssistantEntry<T>(
  messages: readonly T[],
  entryIds: readonly string[],
  message: T,
  entryId: string | null,
): { messages: T[]; entryIds: string[] } {
  return {
    messages: [...messages, message],
    entryIds: entryId ? [...entryIds, entryId] : [...entryIds],
  };
}

export function dropOptimisticUserEntry<T>(
  messages: readonly T[],
  entryIds: readonly string[],
  message: T,
  localId: string,
): { messages: T[]; entryIds: string[] } {
  const placeholder = pendingEntryId(localId);
  return {
    messages: messages.filter((candidate) => candidate !== message),
    entryIds: entryIds.filter((id) => id !== placeholder),
  };
}
```

`hooks/useAgentSession.ts` 从 `@/lib/session-window` 再导入 `withOptimisticUserEntry`、`withCompletedAssistantEntry`、`dropOptimisticUserEntry`、`fileEntryCount`。`realEntryId` 已在 Task 3 导入。

`handleSend` 里现在是：

```ts
messagesRef.current = [...messagesRef.current, userMsg];
setMessages(messagesRef.current);
```

换成：

```ts
const aligned = withOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
messagesRef.current = aligned.messages;
entryIdsRef.current = aligned.entryIds;
setMessages(aligned.messages);
setEntryIds(aligned.entryIds);
```

不要改 `windowMessageCountRef`。

`catch` 里现在的 `messagesRef.current = messagesRef.current.filter(...)` 换成：

```ts
const rolled = dropOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
messagesRef.current = rolled.messages;
entryIdsRef.current = rolled.entryIds;
setMessages(rolled.messages);
setEntryIds(rolled.entryIds);
```

409 和普通失败都走这段，因为这段在 409 的 `return` 之前。

`acceptCompletedMessage` 里，当消息还不在列表中时，用同一个 helper 追加助手消息和助手 entry id，占位符留在用户那一行：

```ts
if (!messagesRef.current.some((message) => messagesMatch(message, normalized))) {
  const assistantId = entryId && !entryIdsRef.current.includes(entryId) ? entryId : null;
  const next = withCompletedAssistantEntry(
    messagesRef.current,
    entryIdsRef.current,
    normalized,
    assistantId,
  );
  messagesRef.current = next.messages;
  entryIdsRef.current = next.entryIds;
  setMessages(next.messages);
  setEntryIds(next.entryIds);
  const fileCount = fileEntryCount(next.entryIds);
  windowMessageCountRef.current = fileCount;
  setLoadedMessagesCount(fileCount);
} else if (entryId && !entryIdsRef.current.includes(entryId)) {
  const nextIds = [...entryIdsRef.current, entryId];
  entryIdsRef.current = nextIds;
  const fileCount = fileEntryCount(nextIds);
  windowMessageCountRef.current = fileCount;
  setEntryIds(nextIds);
  setLoadedMessagesCount(fileCount);
}
```

删掉这个回调里原来分别 `push` 消息和 id 的两段，避免助手 id 被追加两次。函数开头对 `entryIdsRef.current.includes(entryId)` 的提前返回保留。

`handleFork` 开头：

```ts
const handleFork = useCallback(async (entryId: string) => {
  const sid = sessionIdRef.current;
  const target = realEntryId(entryId);
  if (!sid || !target) return;
  setForkingEntryId(target);
  try {
    const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
      type: "fork",
      entryId: target,
    });
    const { cancelled, newSessionId } = result ?? {};
    if (!cancelled && newSessionId) {
      onSessionForked?.(newSessionId);
    }
  } catch (e) {
    console.error("Fork failed:", e);
  } finally {
    setForkingEntryId(null);
  }
}, [onSessionForked]);
```

`handleNavigate` 在 Task 3 已经在 `realEntryId` 返回 null 时 return，不要再发请求。

`components/MessageList.tsx` 的 map 里，把：

```tsx
const projectedEntryId = entryIds[idx];
const entryId = realEntryId(projectedEntryId) ?? projectedEntryId;
```

换成：

```tsx
const projectedEntryId = entryIds[idx];
const entryId = realEntryId(projectedEntryId) ?? undefined;
```

上一则助手 id：

```tsx
const prevAssistantEntryId =
  msg.role === "user" && idx > 0 && messages[idx - 1].role === "assistant"
    ? (realEntryId(entryIds[idx - 1]) ?? undefined)
    : undefined;
```

`MessageView` 的回调：

```tsx
onFork={agentRunning || isNew || !entryId || (idx === 0 && msg.role === "user") ? undefined : onFork}
onNavigate={agentRunning || !entryId ? undefined : onNavigate}
```

`entryId={entryId}` 继续传这个变量。占位行的 `entryId` 是 `undefined`，`MessageView` 里 `canFork = !!entryId && !!onFork` 为 false。`rowKey` 仍用 `projectedEntryId ?? \`i${idx}\``，占位 id 可以当 React key，只是不能当 SDK id。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/session-window.test.mjs lib/session-load-url.test.mjs
```

预期：PASS。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 8: 当前项目搜索的字节上限、条目时间预算、列目录不跟随链接

**Files:**

- Modify: `lib/search-budget.ts`
- Modify: `lib/search-budget.test.mjs`
- Create: `lib/session-list-guard.ts`
- Create: `lib/session-list-guard.test.mjs`
- Modify: `lib/session-reader.ts`（`listAllSessions`、`listSessionsFast`）
- Modify: `app/api/search/route.ts`

搜索用的是 `listAllSessions`，不是 `lib/session-index-watch.ts`。不要改 index watch。不要改 `getSessionEntries`：它仍读完整份 JSONL。时间预算加在路由拿到 entries 之后的循环上。字节上限让超过 20MB 的当前项目会话在调用 `getSessionEntries` 之前就被跳过。

- [x] **步骤 1：写失败测试**

`lib/search-budget.test.mjs` 的 import 改为：

```js
const {
  MAX_SEARCH_MS,
  MAX_SEARCH_SESSIONS,
  MAX_SEARCH_FILE_BYTES,
  shouldStopSearch,
  shouldSkipSearchFile,
  takeEntriesWithinSearchBudget,
} = await import("./search-budget.ts");
```

追加：

```js
test("current scope uses the same byte cap as all-scope", () => {
  const over = MAX_SEARCH_FILE_BYTES + 1;
  assert.equal(shouldSkipSearchFile({ scope: "current", sizeBytes: over }), true);
  assert.equal(shouldSkipSearchFile({ scope: "all", sizeBytes: over }), true);
  assert.equal(shouldSkipSearchFile({ scope: "current", sizeBytes: MAX_SEARCH_FILE_BYTES }), false);
  assert.equal(shouldSkipSearchFile({ scope: "all", sizeBytes: 0 }), false);
});

test("the time budget is checked per entry, not only before the next session", () => {
  let calls = 0;
  const stopped = takeEntriesWithinSearchBudget(["a", "b", "c"], {
    startedAt: 1_000,
    now: () => (calls++ === 0 ? 1_000 : 1_000 + MAX_SEARCH_MS),
    scannedSessions: 0,
  });
  assert.deepEqual(stopped.entries, ["a"]);
  assert.equal(stopped.stopped, true);

  const all = takeEntriesWithinSearchBudget(["a", "b"], {
    startedAt: 1_000,
    now: () => 1_000,
    scannedSessions: 0,
  });
  assert.deepEqual(all.entries, ["a", "b"]);
  assert.equal(all.stopped, false);
});
```

新建 `lib/session-list-guard.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { isSessionChildDirectory, isSessionFileInsideRoot } = await import("./session-list-guard.ts");

test("session listing does not follow a symlink directory or an outside jsonl symlink", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-sessions-")));
  const sessions = join(base, "sessions");
  const outside = join(base, "outside");
  const realDir = join(sessions, "real");
  mkdirSync(realDir, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.jsonl"), "{\"type\":\"session\"}\n");
  writeFileSync(join(realDir, "ok.jsonl"), "{\"type\":\"session\"}\n");
  symlinkSync(outside, join(sessions, "escape-dir"));
  symlinkSync(join(outside, "secret.jsonl"), join(realDir, "evil.jsonl"));
  try {
    assert.equal(isSessionChildDirectory(sessions, realDir), true);
    assert.equal(isSessionChildDirectory(sessions, join(sessions, "escape-dir")), false);
    assert.equal(lstatSync(join(sessions, "escape-dir")).isSymbolicLink(), true);
    assert.equal(isSessionFileInsideRoot(sessions, join(realDir, "ok.jsonl")), true);
    assert.equal(isSessionFileInsideRoot(sessions, join(realDir, "evil.jsonl")), false);
    assert.equal(isSessionFileInsideRoot(sessions, join(realDir, "missing.jsonl")), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
```

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/search-budget.test.mjs lib/session-list-guard.test.mjs
```

预期：FAIL，`shouldSkipSearchFile is not a function`，以及 `Cannot find module './session-list-guard.ts'`。

- [x] **步骤 3：最小实现**

`lib/search-budget.ts` 末尾：

```ts
export function shouldSkipSearchFile(input: {
  scope: "current" | "all";
  sizeBytes: number;
  maxBytes?: number;
}): boolean {
  if (input.scope !== "current" && input.scope !== "all") return true;
  const maxBytes = input.maxBytes ?? MAX_SEARCH_FILE_BYTES;
  return input.sizeBytes > maxBytes;
}

export function takeEntriesWithinSearchBudget<T>(
  entries: readonly T[],
  input: {
    startedAt: number;
    now: () => number;
    scannedSessions: number;
    maxMs?: number;
    maxSessions?: number;
  },
): { entries: T[]; stopped: boolean } {
  const taken: T[] = [];
  for (const entry of entries) {
    if (shouldStopSearch({
      startedAt: input.startedAt,
      now: input.now(),
      scannedSessions: input.scannedSessions,
      maxMs: input.maxMs,
      maxSessions: input.maxSessions,
    })) {
      return { entries: taken, stopped: true };
    }
    taken.push(entry);
  }
  return { entries: taken, stopped: false };
}
```

`scope === "current"` 和 `"all"` 走同一个 `sizeBytes > maxBytes`。不要写 `if (scope === "current") return false`。

新建 `lib/session-list-guard.ts`：

```ts
import { lstatSync, realpathSync } from "fs";
import { isPathWithinRoots } from "./path-security";

export function isSessionChildDirectory(sessionsRoot: string, childPath: string): boolean {
  try {
    const st = lstatSync(childPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    return isPathWithinRoots(realpathSync(childPath), [realpathSync(sessionsRoot)]);
  } catch {
    return false;
  }
}

export function isSessionFileInsideRoot(sessionsRoot: string, filePath: string): boolean {
  try {
    const st = lstatSync(filePath);
    const real = realpathSync(filePath);
    if (st.isSymbolicLink()) {
      const target = lstatSync(real);
      if (!target.isFile() || target.isSymbolicLink()) return false;
      return isPathWithinRoots(real, [realpathSync(sessionsRoot)]);
    }
    if (!st.isFile()) return false;
    return isPathWithinRoots(real, [realpathSync(sessionsRoot)]);
  } catch {
    return false;
  }
}
```

`lstat` 对符号链接目录的 `isDirectory()` 为 false，所以上面的 `isSymbolicLink()` 判断和 `!isDirectory()` 一起拒绝它。指向会话根外的 jsonl 链接，`realpath` 不在根内，返回 false，调用方不要 `open` 它。

`lib/session-reader.ts`：

import 去掉只用在列目录上的 `existsSync` 和 `statSync`（`openSync` / `readSync` / `closeSync` / `fstatSync` / `readdirSync` 还在用）。增加：

```ts
import { isSessionChildDirectory, isSessionFileInsideRoot } from "./session-list-guard";
```

`listSessionsFast` 的目录循环换成：

```ts
function listSessionsFast(dirs: string[], opts: ListSessionsOptions = {}): SessionInfo[] {
  const sessionsRoot = getSessionsDir();
  const files: string[] = [];
  for (const dir of dirs) {
    if (!isSessionChildDirectory(sessionsRoot, dir)) continue;
    try {
      for (const entry of readdirSync(dir)) {
        if (!entry.endsWith(".jsonl")) continue;
        const candidate = join(dir, entry);
        if (!isSessionFileInsideRoot(sessionsRoot, candidate)) continue;
        files.push(candidate);
      }
    } catch {
      // skip inaccessible directories
    }
  }
  // 后面的投影缓存循环不动
```

删掉 `if (!existsSync(dir)) continue;`。`existsSync` 会跟随链接。

`listAllSessions`：

```ts
export async function listAllSessions(opts: ListSessionsOptions = {}): Promise<SessionInfo[]> {
  const sessionsDir = getSessionsDir();
  const dirs: string[] = [];
  try {
    for (const entry of readdirSync(sessionsDir)) {
      const full = join(sessionsDir, entry);
      if (isSessionChildDirectory(sessionsDir, full)) dirs.push(full);
    }
  } catch { /* sessions dir missing */ }
  return listSessionsFast(dirs, opts);
}
```

删掉 `statSync(full).isDirectory()`。

`app/api/search/route.ts` 从 `@/lib/search-budget` 导入 `shouldStopSearch`、`shouldSkipSearchFile`、`takeEntriesWithinSearchBudget`。路由不再直接读 `MAX_SEARCH_FILE_BYTES`，把它从 import 里去掉。会话循环里，删掉 `if (scope !== "current") { stat ... }` 整段，改成对两种 scope 都统计大小：

```ts
let sizeBytes = 0;
try {
  sizeBytes = statSync(session.path).size;
} catch {
  continue;
}
if (shouldSkipSearchFile({ scope, sizeBytes })) {
  skippedLarge += 1;
  continue;
}

scannedSessions += 1;
const matches: SearchMatch[] = [];
let sessionMatchCount = 0;

try {
  const entries = getSessionEntries(session.path);
  const scanned = takeEntriesWithinSearchBudget(entries, {
    startedAt,
    now: () => Date.now(),
    scannedSessions,
  });
  if (scanned.stopped) truncated = true;
  for (const entry of scanned.entries) {
    const visible = extractVisibleText(entry);
    if (!visible?.text) continue;
    if (!visible.text.toLowerCase().includes(query.toLowerCase())) continue;

    sessionMatchCount += 1;
    if (matches.length < MAX_MATCHES_PER_SESSION && totalMatches < MAX_RESULTS) {
      matches.push({
        entryId: entry.id,
        role: visible.role,
        timestamp: entry.timestamp,
        snippet: buildSnippet(visible.text, query),
      });
      totalMatches += 1;
    } else {
      truncated = true;
    }
  }
} catch {
  continue;
}
```

会话之间的 `shouldStopSearch` 保留。条目循环里的预算由 `takeEntriesWithinSearchBudget` 负责，不要在路由里再复制一份时间判断。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/search-budget.test.mjs lib/session-list-guard.test.mjs
```

预期：PASS。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 9: 外部应用路径走 realpath，子进程环境去掉凭证变量

**Files:**

- Create: `lib/external-app-guard.ts`
- Create: `lib/external-app-guard.test.mjs`
- Modify: `lib/external-app-manager.ts`（`assertProjectFile`、两处 `spawn` 的 `env`）

`isExistingFilePathAllowed` 在 `lib/file-access.ts`，内部是 `realpath`。测试会因此加载 session reader；这和现有 `session-tail` 测试加载 pi SDK 一样，可以接受。不要只用 `path.relative`。

凭证名单来自现有代码，不是一张只剩三个变量的白名单：

| 变量 | 出处 |
|---|---|
| `ANNOVIBE_INTERNAL_TOKEN` | `lib/api-auth.ts` |
| `ANNOVIBE_AUTH_SECRET` | `lib/auth-token.ts` |
| `PIDEX_AUTH_SECRET` | `lib/auth-token.ts` |
| `ANNOVIBE_GATEWAY_TOKEN` | `lib/im/gateway-auth.ts` |
| `ANNOVIBE_PASSWORD` | `bin/pi-web.js` |
| `PIDEX_PASSWORD` | `bin/pi-web.js` |

`PATH`、`HOME`、`R_HOME`、`ANNOVIBE_HOSTNAME` 留在环境里。`kernel.env` 在擦除之后覆盖，这样 R 的 `PATH` 仍生效。`extra` 里如果再带 token，也删掉。

- [x] **步骤 1：写失败测试**

新建 `lib/external-app-guard.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  EXTERNAL_APP_OUTSIDE_MESSAGE,
  ExternalAppInputError,
  assertExternalAppPaths,
  scrubExternalAppEnv,
} = await import("./external-app-guard.ts");

test("a symlink to a file outside the project is rejected", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-app-")));
  const project = join(base, "project");
  const outside = join(base, "outside");
  mkdirSync(project);
  mkdirSync(outside);
  const secret = join(outside, "secret.rds");
  writeFileSync(secret, "nope");
  writeFileSync(join(project, "inside.rds"), "ok");
  const link = join(project, "data.rds");
  symlinkSync(secret, link);
  try {
    assert.throws(
      () => assertExternalAppPaths(project, link),
      (error) => {
        assert.equal(error instanceof ExternalAppInputError, true);
        assert.equal(error.status, 403);
        assert.equal(error.message, EXTERNAL_APP_OUTSIDE_MESSAGE);
        assert.equal(error.message.includes(outside), false);
        return true;
      },
    );
    const ok = assertExternalAppPaths(project, join(project, "inside.rds"));
    assert.equal(ok.filePath, realpathSync(join(project, "inside.rds")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("scrubExternalAppEnv removes credential variables and keeps PATH", () => {
  const env = scrubExternalAppEnv(
    {
      PATH: "/usr/bin",
      HOME: "/home/me",
      R_HOME: "/usr/lib/R",
      ANNOVIBE_HOSTNAME: "box",
      ANNOVIBE_INTERNAL_TOKEN: "sekret",
      ANNOVIBE_AUTH_SECRET: "a",
      PIDEX_AUTH_SECRET: "b",
      ANNOVIBE_GATEWAY_TOKEN: "c",
      ANNOVIBE_PASSWORD: "d",
      PIDEX_PASSWORD: "e",
    },
    {
      PATH: "/usr/bin:/opt/r",
      ANNOVIBE_APP_ID: "app1",
      ANNOVIBE_INTERNAL_TOKEN: "nope",
    },
  );
  assert.equal(env.PATH, "/usr/bin:/opt/r");
  assert.equal(env.HOME, "/home/me");
  assert.equal(env.R_HOME, "/usr/lib/R");
  assert.equal(env.ANNOVIBE_HOSTNAME, "box");
  assert.equal(env.ANNOVIBE_APP_ID, "app1");
  assert.equal(Object.prototype.hasOwnProperty.call(env, "ANNOVIBE_INTERNAL_TOKEN"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "ANNOVIBE_AUTH_SECRET"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "PIDEX_AUTH_SECRET"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "ANNOVIBE_GATEWAY_TOKEN"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "ANNOVIBE_PASSWORD"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "PIDEX_PASSWORD"), false);
});
```

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/external-app-guard.test.mjs
```

预期：FAIL，`Cannot find module './external-app-guard.ts'`。

- [x] **步骤 3：最小实现**

新建 `lib/external-app-guard.ts`：

```ts
import { lstatSync, realpathSync } from "fs";
import { resolve } from "path";
import { isExistingFilePathAllowed } from "./file-access";

export class ExternalAppInputError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ExternalAppInputError";
    this.status = status;
  }
}

export const EXTERNAL_APP_OUTSIDE_MESSAGE = "File must be inside the active project.";
export const EXTERNAL_APP_NOT_FOUND_MESSAGE = "File not found.";

export const EXTERNAL_APP_ENV_DENY = [
  "ANNOVIBE_INTERNAL_TOKEN",
  "ANNOVIBE_AUTH_SECRET",
  "PIDEX_AUTH_SECRET",
  "ANNOVIBE_GATEWAY_TOKEN",
  "ANNOVIBE_PASSWORD",
  "PIDEX_PASSWORD",
] as const;

export function assertExternalAppPaths(
  cwdInput: string,
  filePathInput: string,
): { cwd: string; filePath: string } {
  const cwd = resolve(cwdInput);
  const filePath = resolve(filePathInput);
  if (!isExistingFilePathAllowed(cwd, [cwd])) {
    throw new ExternalAppInputError(403, EXTERNAL_APP_OUTSIDE_MESSAGE);
  }
  try {
    const st = lstatSync(filePath);
    if (!st.isFile() && !st.isSymbolicLink()) {
      throw new ExternalAppInputError(404, EXTERNAL_APP_NOT_FOUND_MESSAGE);
    }
  } catch (error) {
    if (error instanceof ExternalAppInputError) throw error;
    throw new ExternalAppInputError(404, EXTERNAL_APP_NOT_FOUND_MESSAGE);
  }
  if (!isExistingFilePathAllowed(filePath, [cwd])) {
    throw new ExternalAppInputError(403, EXTERNAL_APP_OUTSIDE_MESSAGE);
  }
  const realFile = realpathSync(filePath);
  if (!lstatSync(realFile).isFile()) {
    throw new ExternalAppInputError(404, EXTERNAL_APP_NOT_FOUND_MESSAGE);
  }
  return { cwd: realpathSync(cwd), filePath: realFile };
}

export function scrubExternalAppEnv(
  parent: NodeJS.ProcessEnv,
  extra: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const deny = new Set<string>(EXTERNAL_APP_ENV_DENY);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(parent)) {
    if (value === undefined || deny.has(key)) continue;
    env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || deny.has(key)) continue;
    env[key] = value;
  }
  return env;
}
```

`lib/external-app-manager.ts` 引入 `ExternalAppInputError`、`assertExternalAppPaths`、`scrubExternalAppEnv`。`assertProjectFile` 换成：

```ts
function assertProjectFile(
  appType: ExternalAppType,
  cwdInput: string,
  filePathInput: string,
): { cwd: string; filePath: string } {
  if (!hasAllowedExtension(appType, filePathInput)) {
    throw new ExternalAppInputError(
      400,
      `Only ${extensionLabelForApp(appType)} files can be opened with ${titleForApp(appType)}.`,
    );
  }
  return assertExternalAppPaths(cwdInput, filePathInput);
}
```

删掉 `path.relative` 和 `statSync(filePath).isFile()` 那段。扩展名仍看用户给出的路径（`data.rds`），realpath 再决定字节在不在项目里。若 `relative` 不再被使用，从 import 里去掉它。`existsSync` 若只被 `resolveH5adexpCommand` / `localStexpPackageDir` 使用则保留。

`spawnExternalApp` 的 stexp `env`：

```ts
env: scrubExternalAppEnv(process.env, {
  ...kernel.env,
  ANNOVIBE_APP_ID: app.id,
  ANNOVIBE_STEXP_PATH: app.filePath,
  ANNOVIBE_RDS_PATH: app.filePath,
}),
```

h5adexp `env`：

```ts
env: scrubExternalAppEnv(process.env, {
  H5ADEXP_HOME: runtimeHome,
  ANNOVIBE_APP_ID: app.id,
}),
```

两处都不要再写 `...process.env`。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/external-app-guard.test.mjs
```

预期：PASS。

- [x] **步骤 5：类型检查**

```bash
node_modules/.bin/tsc --noEmit
```

预期：退出码 0。

---

### Task 10: 五处路由不再返回运行时错误原文

**Files:**

- Modify: `lib/api-error-message.ts`
- Modify: `lib/api-error-message.test.mjs`
- Modify: `app/api/models-config/discover/route.ts`
- Modify: `app/api/models-config/test/route.ts`
- Modify: `app/api/debug-models/route.ts`
- Modify: `app/api/apps/route.ts`
- Modify: `app/api/apps/[id]/[[...path]]/route.ts`

`resolveApiErrorMessage` 在 `expose !== true` 且 status >= 500 时已经返回 `"Internal server error"`。catch 走 `apiErrorResponse(error, { context, status: 500 })`，不要传 `expose: true`，不要把 `errorDetail(error)` 放进 JSON。

`expose: true` 只用于本仓库写死的句子：`ExternalAppInputError.message`，以及模型测试里那句 Responses API 提示。校验用的 `"providerName is required"` 这类 400 固定句子保持原样，它们不是捕获到的运行时异常。

- [x] **步骤 1：写失败测试**

`lib/api-error-message.test.mjs` 的 import 加上 `publicModelTestError`、`MODEL_TEST_FAILED`、`MODEL_TEST_RESPONSES_API_MISMATCH`、`debugModelFailure`、`appProxyUnavailableMessage`。追加：

```js
test("model test and debug catalog errors are fixed sentences", () => {
  const leaked = "ENOENT: no such file or directory, open '/secret/models.json'";
  assert.equal(publicModelTestError(leaked), MODEL_TEST_FAILED);
  assert.equal(publicModelTestError(leaked).includes("/secret"), false);
  assert.equal(
    publicModelTestError("Stream ended without finish_reason: upstream"),
    MODEL_TEST_RESPONSES_API_MISMATCH,
  );
  assert.equal(debugModelFailure("runtime"), "Model catalog could not be loaded");
  assert.equal(debugModelFailure("compat"), "Model catalog fallback could not be loaded");
  assert.equal(debugModelFailure("runtime").includes("Error"), false);
  assert.equal(appProxyUnavailableMessage(), "The app is not reachable yet.");
});
```

- [x] **步骤 2：跑测试，确认失败**

```bash
node --experimental-strip-types --test lib/api-error-message.test.mjs
```

预期：FAIL，`publicModelTestError is not a function`。

- [x] **步骤 3：最小实现**

`lib/api-error-message.ts` 末尾：

```ts
export const MODEL_TEST_FAILED = "Model test failed";

export const MODEL_TEST_RESPONSES_API_MISMATCH =
  "Stream ended without finish_reason. This usually means the model is configured as openai-completions, but the upstream returns OpenAI Responses API events. Set the provider API or this model's API override to openai-responses.";

export function publicModelTestError(raw: string): string {
  if (raw.includes("Stream ended without finish_reason")) return MODEL_TEST_RESPONSES_API_MISMATCH;
  return MODEL_TEST_FAILED;
}

export function debugModelFailure(kind: "runtime" | "compat"): string {
  if (kind === "compat") return "Model catalog fallback could not be loaded";
  return "Model catalog could not be loaded";
}

export function appProxyUnavailableMessage(): string {
  return "The app is not reachable yet.";
}
```

`app/api/models-config/discover/route.ts`：删掉 `errorDetail` import 和 `errorMessage`。catch 改为：

```ts
} catch (error) {
  return apiErrorResponse(error, { context: "POST /api/models-config/discover", status: 500 });
}
```

从 `@/lib/api-error` 引入 `apiErrorResponse`。400 `"Base URL is required"` 不动。

`app/api/models-config/test/route.ts`：删掉本地的 `explainModelConfigError` 对原文的回传。import `publicModelTestError`。`errorMessage` 删除。这些位置改成固定句子：

```ts
if (loadError) {
  return NextResponse.json({ ok: false, error: publicModelTestError(loadError) });
}
```

```ts
const rawError = message.errorMessage ?? (controller.signal.aborted ? "Test timed out" : "Model returned an error");
return NextResponse.json({
  ok: false,
  error: publicModelTestError(rawError),
  latencyMs,
  status,
});
```

`"Test timed out"` 和 `"Model returned an error"` 不含 `finish_reason`，`publicModelTestError` 会收成 `MODEL_TEST_FAILED`。用户仍能从 `ok: false` 看到失败。`Model not found` / `No API key found` 这两句是路由自己用请求字段拼的，保留。

catch：

```ts
} catch (error) {
  return apiErrorResponse(error, { context: "POST /api/models-config/test", status: 500 });
}
```

不要再 import `errorDetail`。UI 在 `!res.ok` 时读 `d.error`，通用 500 的正文是 `"Internal server error"`。

`app/api/debug-models/route.ts` 的两处 `errors.push("..." + String(e))` 换成：

```ts
} catch (e) {
  console.error("[api] GET /api/debug-models ModelRuntime failed", e);
  errors.push(debugModelFailure("runtime"));
  try {
    // 现有的 getProviders / getModels 回退保留
  } catch (e2) {
    console.error("[api] GET /api/debug-models compat fallback failed", e2);
    errors.push(debugModelFailure("compat"));
  }
}
```

回退成功时现有的 `"Compat fallback used (getModels/getProviders)"` 是固定句子，保留。不要把 `String(e)` 放进 `errors`。

`app/api/apps/route.ts` 的 POST catch。从 `@/lib/external-app-guard` 引入 `ExternalAppInputError`：

```ts
} catch (error) {
  if (error instanceof ProjectAccessDeniedError) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  if (error instanceof ExternalAppInputError) {
    return apiErrorResponse(error, {
      context: "POST /api/apps",
      status: error.status,
      expose: true,
    });
  }
  return apiErrorResponse(error, { context: "POST /api/apps" });
}
```

`ExternalAppInputError.message` 只可能是 Task 9 的固定句子或扩展名那句模板，里面没有文件系统路径。其它异常不再 `expose: true`。

`app/api/apps/[id]/[[...path]]/route.ts` 删掉 `errorDetail` import。上游 `fetch` 失败的分支：

```ts
console.error("[api] /api/apps/[id] upstream failed", error);
return appUnavailable(app, appProxyUnavailableMessage());
```

从 `@/lib/api-error-message` 引入 `appProxyUnavailableMessage`。`app.error ?? \`${app.title} is still starting.\`` 那一处不是 `errorDetail`，本任务不改。

- [x] **步骤 4：再跑，预期通过**

```bash
node --experimental-strip-types --test lib/api-error-message.test.mjs
```

预期：PASS。文件里原有的 “5xx never exposes the raw message” 也要通过。

- [x] **步骤 5：类型检查，并跑全部 lib 测试**

```bash
node_modules/.bin/tsc --noEmit
npm test
```

预期：`tsc` 退出码 0，`npm test` 通过。不要跑 `next build`，不要跑 `npm run smoke:ui`。

---

## 做完之后

按任务顺序，每项的 `node --experimental-strip-types --test ...` 都已经通过。最后再跑一次：

```bash
node_modules/.bin/tsc --noEmit
npm test
```

实现覆盖会话加载、SSE 归约、文件写入和 API 错误。收尾时用仓库的 code-reviewer 子代理看这份 diff。不要提交。
