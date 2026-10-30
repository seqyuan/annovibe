# 剩余缺陷修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修好七处 0.8.150 没有覆盖的缺陷：运行计时保留排队等待，steer / follow-up 和 `entryIds` 下标对齐，离开会话再回来仍停在选中的分支叶子，搜索在读文件过程中耗尽时间预算就停，未受信任的客户端不能用 `X-Forwarded-Host` 决定 Origin，项目 IM 的浏览器 JSON 不再带完整 gateway token，用户路径的 mkdir 不跟随最后一段符号链接。

**Architecture:** 能脱离 React 和 Next 决定的规则做成纯函数，用 Node 测试运行器锁住。Hook 和路由只调用这些函数。搜索用单独的分块 JSONL 读取器，读到一半的结果不写入 `getSessionEntries` 的 LRU。创建目录时先 `lstat`，缺失的最后一段用 `mkdir`（不带 `recursive`），再用 `open(O_RDONLY|O_NOFOLLOW)` 和 `fstat` 确认结果是目录。

**Tech Stack:** TypeScript、Node 内置测试运行器、Next.js 路由处理函数。不加依赖。

单文件测试与 `package.json` 的 `npm test` 相同，必须带类型剥离，否则 `.ts` 导入会失败：

```bash
node --experimental-strip-types --test lib/某个.test.mjs
```

`npm test` 等价于 `node --experimental-strip-types --test "lib/**/*.test.mjs"`。类型检查：

```bash
node_modules/.bin/tsc --noEmit
```

不要在这个工作区运行 `next build` 或 `npm run smoke:ui`。不要提交，不要改版本号，不要改 `CHANGELOG.md`，不要打 tag。不要改 `docs/plans/2026-10-29-remaining-work-plan.md`。不要做 W10–W12 的死代码清理，不要重做 0.8.150 已经落地的叶子 pin 规则、悬空链接拒绝、`writeFileNoFollow`、SSE 状态串接、普通发送的 `pending:` id、搜索字节上限、外部应用 realpath、通用 API 错误。

测试会加载的新相对导入必须带 `.ts` 后缀。Hook 和路由里的 `@/` 导入保持现在的写法，不要给无关模块补后缀。

---

## 文件地图

| 文件 | 责任 |
|---|---|
| `lib/run-timer.ts` | `nextRunStartedAt`：时钟未走时才开始，`agent_start` 不覆盖 `prompt_admitted` |
| `lib/run-timer.test.mjs` | 上面的序列，以及 hook 开头不碰 `branchLeafPinRef` |
| `hooks/useAgentSession.ts` | 计时、steer / follow-up 对齐、挂载时恢复 pin、成功加载时把 pin 写入缓存 |
| `lib/queued-user-alignment.test.mjs` | 两个 handler 调用现有的 `withOptimisticUserEntry` / `dropOptimisticUserEntry` |
| `lib/session-load-url.ts` | `decideBranchLeafPinRestore` |
| `lib/branch-leaf-pin.test.mjs` | 恢复决策：重挂载、换会话、文件尖、`pending:` / `:extra:` |
| `lib/session-message-cache.ts` | `CachedSessionEntry.branchLeafPin` |
| `lib/session-message-cache.test.mjs` | `prependCachedMessages` 展开时保留 pin |
| `lib/search-session-read.ts` | 按块读 JSONL，下一次 `read` 之前检查时间预算 |
| `lib/search-session-read.test.mjs` | 时钟到期后不再读；不改文件；不把半份解析放进 entries LRU |
| `app/api/search/route.ts` | 字节上限之后改调 `readSearchSessionFile` |
| `lib/request-security.ts` | `getRequestOrigin` 只在 `ANNOVIBE_TRUST_PROXY_HEADERS` 为真时采用转发头 |
| `lib/request-security.test.mjs` | 信任 / 不信任两种模式；Host 允许列表仍只看 `Host` |
| `lib/im/gateway-public.ts` | `publicGatewayTokenView` |
| `lib/im/gateway-public.test.mjs` | 响应形状不含完整 token；路由和设置面板不再读 `gatewayToken` |
| `app/api/im/project/route.ts` | GET 和 PATCH 使用上面的视图 |
| `components/ProjectImPanel.tsx` | 设置页显示 8 字符前缀 |
| `lib/safe-write.ts` | `mkdirNoFollow` |
| `lib/safe-write.test.mjs` | 最后一段和中间段符号链接返回 `ELOOP`，根外不出现新目录 |
| `app/api/file-tree/write/route.ts` | 父目录走 `mkdirNoFollow` |
| `app/api/file-tree/mkdir/route.ts` | 目标目录走 `mkdirNoFollow`；已有符号链接返回 403，不删除 |

---

### Task 1: 运行计时在已经开始之后不再被 `agent_start` 归零

**Files:**

- Create: `lib/run-timer.ts`
- Create: `lib/run-timer.test.mjs`
- Modify: `hooks/useAgentSession.ts`（`handleAgentEvent` 开头，约 1136–1143 行；文件顶部补一行导入）

`prompt_admitted` 把 `runStartedAt` 设成当前时间之后，下一条 `agent_start` 又执行 `setRunStartedAt(Date.now())`，排队等待被吃掉。`agent_settled`，以及 `willRetry !== true` 的 `agent_end`，继续把时钟清掉。这两类事件不修改 `branchLeafPinRef`。

纯函数放在新文件里，零导入。`useAgentSession.ts` 不能被 `node:test` 加载。

- [x] **Step 1: Write the failing test**

创建 `lib/run-timer.test.mjs`：

```javascript
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { nextRunStartedAt } = await import("./run-timer.ts");

test("prompt_admitted starts a null clock and a later agent_start keeps it", () => {
  const admitted = nextRunStartedAt(null, { type: "prompt_admitted" }, 1_000);
  assert.equal(admitted, 1_000);
  const started = nextRunStartedAt(admitted, { type: "agent_start" }, 5_000);
  assert.equal(started, 1_000);
});

test("agent_start starts the clock when nothing has started it", () => {
  assert.equal(nextRunStartedAt(null, { type: "agent_start" }, 2_000), 2_000);
});

test("agent_settled and a final agent_end clear the clock", () => {
  assert.equal(nextRunStartedAt(1_000, { type: "agent_settled" }, 9_000), null);
  assert.equal(nextRunStartedAt(1_000, { type: "agent_end", willRetry: false }, 9_000), null);
  assert.equal(nextRunStartedAt(1_000, { type: "agent_end" }, 9_000), null);
  assert.equal(nextRunStartedAt(null, { type: "agent_settled" }, 9_000), null);
});

test("a retrying agent_end and unrelated events leave the clock alone", () => {
  assert.equal(nextRunStartedAt(1_000, { type: "agent_end", willRetry: true }, 9_000), 1_000);
  assert.equal(nextRunStartedAt(1_000, { type: "message_update" }, 9_000), 1_000);
  assert.equal(nextRunStartedAt(null, { type: "message_update" }, 9_000), null);
});

test("the hook applies the helper with a functional update and does not clear the leaf pin", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const hook = readFileSync(join(root, "hooks/useAgentSession.ts"), "utf8");
  const start = hook.indexOf("const handleAgentEvent = useCallback");
  const end = hook.indexOf("const sid = sessionIdRef.current;", start);
  const head = hook.slice(start, end);
  assert.match(head, /setRunStartedAt\(\(current\) => nextRunStartedAt\(/);
  assert.equal(head.includes("branchLeafPinRef"), false);
  assert.equal(head.includes('setRunStartedAt(Date.now())'), false);
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test lib/run-timer.test.mjs`

Expected: FAIL。`Cannot find module` 指向 `lib/run-timer.ts`（文件还不存在，测试文件加载失败）。

- [x] **Step 3: Write minimal implementation**

创建 `lib/run-timer.ts`：

```typescript
export function nextRunStartedAt(
  current: number | null,
  event: { type: string; willRetry?: unknown },
  now: number,
): number | null {
  if (event.type === "prompt_admitted" || event.type === "agent_start") {
    return current ?? now;
  }
  if (
    event.type === "agent_settled"
    || (event.type === "agent_end" && event.willRetry !== true)
  ) {
    return null;
  }
  return current;
}
```

在 `hooks/useAgentSession.ts` 的导入区，紧挨 `reduceAgentEvent` 那组导入之后加：

```typescript
import { nextRunStartedAt } from "@/lib/run-timer";
```

把 `handleAgentEvent` 开头的这一段：

```typescript
    if (event.type === "prompt_admitted" || event.type === "agent_start") {
      setRunStartedAt(Date.now());
    } else if (
      event.type === "agent_settled"
      || (event.type === "agent_end" && event.willRetry !== true)
    ) {
      setRunStartedAt(null);
    }
```

换成函数式更新。两次 `setRunStartedAt` 若在同一次渲染提交前发生，React 会把 updater 串起来；直接 `setRunStartedAt(Date.now())` 会让后一次用 `null` 覆盖前一次：

```typescript
    setRunStartedAt((current) => nextRunStartedAt(
      current,
      { type: event.type, willRetry: event.willRetry },
      Date.now(),
    ));
```

不要在这个回调里给 `branchLeafPinRef` 赋值。不要改挂载 effect 里 1790、1801、1817、1832 行附近另几处 `setRunStartedAt`：那些是换会话和恢复运行中快照，不是这次的队列计时。

- [x] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test lib/run-timer.test.mjs`

Expected: PASS（5 个测试）。

- [x] **Step 5: Typecheck**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 退出码 0。

---

### Task 2: steer 和 follow-up 插入 `pending:` id，失败时连气泡一起撤掉

**Files:**

- Create: `lib/queued-user-alignment.test.mjs`
- Modify: `hooks/useAgentSession.ts`（`handleSteer` 约 1651 行，`handleFollowUp` 约 1693 行）

`withOptimisticUserEntry` 和 `dropOptimisticUserEntry` 已经在 `lib/session-window.ts`，并且 `lib/session-window.test.mjs` 已经覆盖下标对齐、`realEntryId("pending:…") === null`、`fileEntryCount` 不把占位符算进文件条目。本任务不复制这套规则，也不给 helper 加新分支。Hook 顶部第 67 行已经导入这两个函数。

现在两个 handler 只执行 `messagesRef.current = [...messagesRef.current, userMsg]`。失败时 `handleSteer` / `handleFollowUp` 删了 `pendingLocalMessagesRef` 的条目，气泡还留在 `messagesRef`。插入时不要写 `windowMessageCountRef`。

- [x] **Step 1: Write the failing test**

创建 `lib/queued-user-alignment.test.mjs`：

```javascript
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function functionBody(source, startName, endName) {
  const start = source.indexOf(`const ${startName} = useCallback`);
  const end = source.indexOf(`const ${endName} = useCallback`);
  assert.ok(start !== -1 && end > start, `${startName} slice`);
  return source.slice(start, end);
}

test("steer and follow-up keep a pending entry id and roll the bubble back", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const source = readFileSync(join(root, "hooks/useAgentSession.ts"), "utf8");
  const slices = [
    functionBody(source, "handleSteer", "handleFollowUp"),
    functionBody(source, "handleFollowUp", "handleAbortCompaction"),
  ];
  for (const body of slices) {
    assert.match(body, /withOptimisticUserEntry\(messagesRef\.current, entryIdsRef\.current, userMsg, localId\)/);
    assert.match(body, /entryIdsRef\.current = aligned\.entryIds/);
    assert.match(body, /setEntryIds\(aligned\.entryIds\)/);
    assert.match(body, /dropOptimisticUserEntry\(messagesRef\.current, entryIdsRef\.current, userMsg, localId\)/);
    assert.match(body, /messagesRef\.current = rolled\.messages/);
    assert.match(body, /entryIdsRef\.current = rolled\.entryIds/);
    assert.match(body, /setMessages\(rolled\.messages\)/);
    assert.match(body, /setEntryIds\(rolled\.entryIds\)/);
    assert.match(body, /pendingLocalMessagesRef\.current\.delete\(localId\)/);
    assert.equal(body.includes("[...messagesRef.current, userMsg]"), false);
    assert.equal(body.includes("windowMessageCountRef"), false);
  }
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test lib/queued-user-alignment.test.mjs`

Expected: FAIL。`handleSteer` 的函数体匹配不到 `withOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId)`。

- [x] **Step 3: Write minimal implementation**

`dropOptimisticUserEntry` 用 `!==` 比较消息对象。失败路径必须传入同一个 `userMsg`，不要重新构造一条用户消息。

把 `handleSteer` 里 `pendingLocalMessagesRef.current.set(...)` 之后、`try` 之前的两行：

```typescript
    messagesRef.current = [...messagesRef.current, userMsg];
    setMessages(messagesRef.current);
```

换成：

```typescript
    const aligned = withOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
    messagesRef.current = aligned.messages;
    entryIdsRef.current = aligned.entryIds;
    setMessages(aligned.messages);
    setEntryIds(aligned.entryIds);
```

把 `handleSteer` 的 `catch` 换成：

```typescript
    } catch (e) {
      pendingLocalMessagesRef.current.delete(localId);
      const rolled = dropOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
      messagesRef.current = rolled.messages;
      entryIdsRef.current = rolled.entryIds;
      setMessages(rolled.messages);
      setEntryIds(rolled.entryIds);
      console.error("Failed to steer:", e);
    }
```

对 `handleFollowUp` 做同样的替换。成功路径的 `sendAgentCommand` 载荷保持原样：steer 仍是 `type: "steer"`，follow-up 仍是 `type: "follow_up"`。用户气泡文案保持原样（steer 带 `[steer]` 前缀）。不要在这两个回调里读写 `windowMessageCountRef` 或 `setLoadedMessagesCount`。

- [x] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test lib/queued-user-alignment.test.mjs`

Expected: PASS。

再跑已有 helper 测试，确认没有改规则：

Run: `node --experimental-strip-types --test lib/session-window.test.mjs`

Expected: PASS。

- [x] **Step 5: Typecheck**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 退出码 0。

---

### Task 3: 选中的分支叶子在离开会话再回来之后仍然有效

**Files:**

- Modify: `lib/session-load-url.ts`
- Create: `lib/branch-leaf-pin.test.mjs`
- Modify: `lib/session-message-cache.ts`（`CachedSessionEntry`）
- Modify: `lib/session-message-cache.test.mjs`
- Modify: `hooks/useAgentSession.ts`（挂载 effect 约 1768 行；`loadSession` 的 `adoptSessionLeaf` 之后；三处 `setCachedSession`；`loadContext` 的 `setCachedSession`）

`branchLeafPinRef` 初始值是 `null`。`sessionIdRef` 初始值是 `session?.id ?? null`（约 357 行）。组件按同一个会话 id 重新挂载时，两个 ref 都是新的，但 `sessionIdRef.current !== session.id` 为假，现有 effect 不会把 pin 从别处找回来。同一轮挂载里的聚焦刷新已经用 ref 保住了叶子，这次要补的是跨挂载。

`decideBranchLeafPinRestore` 的优先级：

1. 会话 id 没变，并且当前 ref 里有 `realEntryId` 能留下的 id：沿用这个 ref。这样 `handleNavigate` 在 `invalidateCachedSession` 之后、`loadContext` 写回缓存之前，effect 重跑不会把刚点的叶子清掉。
2. 否则只读**这个会话**的缓存。`previous` ref 里另一个会话的 id 不返回。
3. 缓存的 `followsFileTip === true` 且 pin 经 `realEntryId` 之后是 `null`：返回 `null`，表示跟随文件尖。
4. `pending:` 得到 `null`。`side:extra:1` 得到 `side`。

成功发送里这两行保持现在的顺序，不要对调，也不要删：

```typescript
        branchLeafPinRef.current = null;
        invalidateCachedSession(session.id);
```

- [x] **Step 1: Write the failing test**

创建 `lib/branch-leaf-pin.test.mjs`：

```javascript
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { decideBranchLeafPinRestore } = await import("./session-load-url.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("a remount of the same session restores the cached pin when the ref is fresh", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: null,
    cached: { branchLeafPin: "side", followsFileTip: false },
  }), "side");
});

test("the same mount keeps a live pin while the cache is still empty", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: "leaf-live",
    cached: null,
  }), "leaf-live");
});

test("switching sessions restores that session cache, not the previous ref", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: "leaf-a",
    cached: { branchLeafPin: "leaf-b", followsFileTip: false },
  }), "leaf-b");
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: "leaf-a",
    cached: null,
  }), null);
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: "side:extra:1",
    cached: null,
  }), null);
});

test("followsFileTip with a null pin follows the file tip", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: null,
    cached: { branchLeafPin: null, followsFileTip: true },
  }), null);
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: "leaf-a",
    cached: { branchLeafPin: null, followsFileTip: true },
  }), null);
});

test("pending and :extra: ids are not stored as the pin", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: null,
    cached: { branchLeafPin: "pending:local-1", followsFileTip: false },
  }), null);
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: null,
    cached: { branchLeafPin: "side:extra:1", followsFileTip: false },
  }), "side");
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: false,
    currentRefPin: "pending:local-1",
    cached: { branchLeafPin: "side", followsFileTip: false },
  }), "side");
});

test("a real cached pin is kept when followsFileTip is also set", () => {
  assert.equal(decideBranchLeafPinRestore({
    sessionChanged: true,
    currentRefPin: null,
    cached: { branchLeafPin: "side", followsFileTip: true },
  }), "side");
});

test("the mount effect restores this session cache before loadSession", () => {
  const hook = readFileSync(join(root, "hooks/useAgentSession.ts"), "utf8");
  const mountStart = hook.indexOf("// Load session on mount");
  const mountEnd = hook.indexOf("Keep the per-session stream alive");
  const mount = hook.slice(mountStart, mountEnd);
  const restoreAt = mount.indexOf("decideBranchLeafPinRestore");
  const loadAt = mount.indexOf("loadSession(session.id");
  assert.ok(restoreAt !== -1 && loadAt !== -1 && restoreAt < loadAt);
  assert.match(mount, /sessionChanged: sessionIdRef\.current !== session\.id/);
  assert.match(mount, /currentRefPin: branchLeafPinRef\.current/);
  assert.match(mount, /cached: getCachedSession\(session\.id\)/);
  assert.equal(mount.includes("branchLeafPinRef.current = null"), false);
  assert.match(hook, /branchLeafPinRef\.current = null;\s*invalidateCachedSession\(session\.id\)/);
});

test("cache writes keep branchLeafPin next to followsFileTip", () => {
  const cache = readFileSync(join(root, "lib/session-message-cache.ts"), "utf8");
  assert.match(cache, /branchLeafPin: string \| null;/);
  const hook = readFileSync(join(root, "hooks/useAgentSession.ts"), "utf8");
  assert.match(hook, /branchLeafPin: adopted\.nextPin/);
  assert.match(hook, /branchLeafPin: pin/);
});
```

在 `lib/session-message-cache.test.mjs` 末尾追加。这一条在字段声明之前就会通过，因为 `setCachedSession` 和 `prependCachedMessages` 已经展开条目；它用来锁住以后有人重写 `prepend` 时不要丢掉 pin：

```javascript
test("prependCachedMessages keeps branchLeafPin on the same entry", () => {
  const sessionId = "prepend-keeps-pin";
  setCachedSession(sessionId, {
    sessionId,
    leafId: "side",
    branchLeafPin: "side",
    followsFileTip: false,
    messages: [{ role: "user", content: "newer", timestamp: 2 }],
    entryIds: ["b"],
    totalMessages: 2,
    hasMore: true,
    loadedMessagesCount: 1,
    loadedEarlier: false,
  });
  prependCachedMessages(
    sessionId,
    [{ role: "user", content: "older", timestamp: 1 }],
    ["a"],
    false,
    2,
  );
  const cached = getCachedSession(sessionId);
  assert.ok(cached);
  assert.equal(cached.branchLeafPin, "side");
  assert.equal(cached.followsFileTip, false);
  assert.deepEqual(cached.entryIds, ["a", "b"]);
  invalidateCachedSession(sessionId);
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test lib/branch-leaf-pin.test.mjs`

Expected: FAIL。`./session-load-url.ts` 没有导出 `decideBranchLeafPinRestore`。

- [x] **Step 3: Write minimal implementation**

在 `lib/session-load-url.ts` 末尾追加。文件已经 `import { realEntryId } from "./session-window.ts"`。

```typescript
export interface BranchLeafPinSnapshot {
  branchLeafPin?: string | null;
  followsFileTip?: boolean;
}

/**
 * 同一个会话重新挂载时 sessionIdRef 已经等于 session.id，leaf ref 仍是 null。
 * 会话没变且 ref 里有真实 id 时沿用 ref；否则只读该会话缓存。
 * followsFileTip 且 pin 为空表示跟随文件尖。
 */
export function decideBranchLeafPinRestore(input: {
  sessionChanged: boolean;
  currentRefPin: string | null;
  cached: BranchLeafPinSnapshot | null | undefined;
}): string | null {
  const livePin = realEntryId(input.currentRefPin);
  if (!input.sessionChanged && livePin) return livePin;
  const cachedPin = realEntryId(input.cached?.branchLeafPin ?? null);
  if (input.cached?.followsFileTip === true && cachedPin === null) return null;
  return cachedPin;
}
```

在 `lib/session-message-cache.ts` 的 `followsFileTip` 字段后面加上：

```typescript
  /**
   * 用户点选的叶子。null 表示跟随文件尖。
   * followsFileTip === true 且此字段为 null 时，空闲刷新继续跟随文件尖。
   * 调用方必须先用 realEntryId，不能存放 pending: 或 :extra: id。
   */
  branchLeafPin: string | null;
```

`prependCachedMessages` 继续 `...entry` 展开，不要改它的对象字面量。

`hooks/useAgentSession.ts` 把现有的：

```typescript
import { adoptSessionLeaf, decideLeafReload, decideSessionLoadMerge, sessionFetchPath } from "@/lib/session-load-url";
```

换成：

```typescript
import { adoptSessionLeaf, decideBranchLeafPinRestore, decideLeafReload, decideSessionLoadMerge, sessionFetchPath } from "@/lib/session-load-url";
```

挂载 effect 里，删掉按会话 id 把 pin 置空的分支，改成在 `loadSession` 之前恢复。`if (session)` 块的开头变成：

```typescript
    if (session) {
      branchLeafPinRef.current = decideBranchLeafPinRestore({
        sessionChanged: sessionIdRef.current !== session.id,
        currentRefPin: branchLeafPinRef.current,
        cached: getCachedSession(session.id),
      });
      sessionIdRef.current = session.id;
```

后面的 “Skip full reload for sessions just created by handleSend” 提前返回保持原样。恢复发生在那个提前返回之前，也发生在 `void (async () => { const agentState = await loadSession(...)` 之前。

`loadSession` 里 `adoptSessionLeaf` 赋值之后，保留 pin 的提前返回要写回缓存：

```typescript
      branchLeafPinRef.current = adopted.nextPin;
      if (!adopted.replaceMessages) {
        const kept = getCachedSession(sid);
        if (kept) {
          setCachedSession(sid, {
            ...kept,
            branchLeafPin: adopted.nextPin,
            followsFileTip: false,
          });
        }
        return d.agentState ?? null;
      }
```

`keep-append` 且 `next.appended === 0` 的 `setCachedSession` 在展开后面写上 pin：

```typescript
            setCachedSession(sid, {
              ...cachedWindow,
              totalMessages: total,
              hasMore: clientHasMore,
              loadedEarlier: loadedEarlierRef.current,
              branchLeafPin: adopted.nextPin,
              followsFileTip: requestLeafId === null,
            });
```

`keep-append` 且 `next.appended > 0` 的 `setCachedSession` 换成：

```typescript
          setCachedSession(sid, {
            sessionId: sid,
            leafId: adopted.leafId,
            branchLeafPin: adopted.nextPin,
            followsFileTip: requestLeafId === null,
            messages: next.messages,
            entryIds: next.entryIds,
            totalMessages: total,
            hasMore: clientHasMore,
            loadedMessagesCount: next.windowCount,
            loadedEarlier: loadedEarlierRef.current,
          });
```

`replace` 分支的 `setCachedSession` 换成：

```typescript
        setCachedSession(sid, {
          sessionId: sid,
          leafId: adopted.leafId,
          branchLeafPin: adopted.nextPin,
          followsFileTip: requestLeafId === null,
          messages: reused,
          entryIds: finalEntryIds,
          totalMessages: d.totalMessages ?? d.context.messages.length,
          hasMore: d.hasMore ?? false,
          loadedMessagesCount: windowCount,
          loadedEarlier: loadedEarlierRef.current,
        });
```

`loadContext` 在 `setCachedSession` 之前算出真实 id，并把缓存写成：

```typescript
      const pin = realEntryId(leafId);
      const len = fileEntryIds.length;
      setTotalMessages(len);
      setLoadedMessagesCount(len);
      setHasMoreMessages(false);
      windowMessageCountRef.current = len;
      loadedEarlierRef.current = false;
      setCachedSession(sid, {
        sessionId: sid,
        leafId: pin,
        branchLeafPin: pin,
        followsFileTip: pin === null,
        messages: reused,
        entryIds: fileEntryIds,
        totalMessages: len,
        hasMore: false,
        loadedMessagesCount: len,
        loadedEarlier: false,
      });
```

这替换 `loadContext` 里从 `const len = fileEntryIds.length` 到 `setCachedSession(...)` 结束的那一段。`handleNavigate` 和 `handleLeafChange` 已经把 `realEntryId` 的结果放进 ref，再 `await loadContext`。`loadContext` 的这次写入就是这两个 handler 的缓存写入。它们仍然先 `invalidateCachedSession`，避免旧窗口被当成新叶子的快照；不要在 invalidate 之后塞一份只有 pin、没有消息的空条目。

`adopted.nextPin` 和 `realEntryId(leafId)` 已经去掉 `pending:` 与 `:extra:`。缓存字段直接存这两个值。

- [x] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test lib/branch-leaf-pin.test.mjs lib/session-message-cache.test.mjs lib/session-load-url.test.mjs`

Expected: PASS。

- [x] **Step 5: Typecheck**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 退出码 0。`setCachedSession` 的每个对象字面量都要带 `branchLeafPin`，漏一处 tsc 会报缺字段。

---

### Task 4: 搜索在读 JSONL 的过程中耗尽时间预算就停止

**Files:**

- Create: `lib/search-session-read.ts`
- Create: `lib/search-session-read.test.mjs`
- Modify: `app/api/search/route.ts`

`getSessionEntries`（`lib/session-entries-cache.ts`）在缓存未命中时调用 `SessionManager.open(filePath).getEntries()`。SDK 的 `loadEntriesFromFile` 把文件读完，并且在文件末尾没有换行时 `appendFileSync` 补一个换行。缓存键是 realpath + mtime + size，存进去的数组会被 `/context`、`/media`、`/shadowed` 当成整份解析。搜索不能给 `getSessionEntries` 加停止回调，也不能把读到一半的数组放进这个 LRU。

`takeEntriesWithinSearchBudget` 留在 `lib/search-budget.ts`，现有测试继续用它。路由不再调用它。

目录 `lstat` 守卫在 `lib/session-list-guard.ts` 的 `isSessionChildDirectory` / `isSessionFileInsideRoot`，由 `listAllSessions` → `listSessionsFast` 使用。搜索路由继续调用 `listAllSessions`。字节上限继续在路由里用 `statSync` 的 size 和 `shouldSkipSearchFile`，两个 scope 都走。不要改 `lib/session-list-guard.ts` 和 `lib/session-reader.ts`。

- [x] **Step 1: Write the failing test**

创建 `lib/search-session-read.test.mjs`：

```javascript
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { MAX_SEARCH_MS } = await import("./search-budget.ts");
const {
  consumeJsonlChunksUntilBudget,
  readSearchSessionFile,
} = await import("./search-session-read.ts");
const {
  clearSessionEntriesCacheForTests,
  getSessionEntries,
} = await import("./session-entries-cache.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function line(id, text) {
  return JSON.stringify({
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:01.000Z",
    message: { role: "user", content: text, timestamp: 1 },
  }) + "\n";
}

test("the reader stops calling read after the clock expires", () => {
  let reads = 0;
  let nowCalls = 0;
  const chunks = [line("m1", "one"), line("m2", "two"), line("m3", "three")];
  const result = consumeJsonlChunksUntilBudget({
    read: () => {
      const next = chunks[reads];
      reads += 1;
      return next ? Buffer.from(next) : null;
    },
    startedAt: 1_000,
    now: () => {
      nowCalls += 1;
      return nowCalls === 1 ? 1_000 : 1_000 + MAX_SEARCH_MS;
    },
    scannedSessions: 0,
  });
  assert.equal(reads, 1);
  assert.equal(result.stopped, true);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].id, "m1");
});

test("an already expired budget does not read", () => {
  let reads = 0;
  const result = consumeJsonlChunksUntilBudget({
    read: () => {
      reads += 1;
      return Buffer.from(line("m1", "one"));
    },
    startedAt: 1_000,
    now: () => 1_000 + MAX_SEARCH_MS,
    scannedSessions: 0,
  });
  assert.equal(reads, 0);
  assert.deepEqual(result.entries, []);
  assert.equal(result.stopped, true);
});

test("a line split across chunks is one entry when the budget holds", () => {
  const raw = line("m1", "hello");
  const mid = Math.floor(raw.length / 2);
  const chunks = [Buffer.from(raw.slice(0, mid)), Buffer.from(raw.slice(mid))];
  let index = 0;
  const result = consumeJsonlChunksUntilBudget({
    read: () => chunks[index++] ?? null,
    startedAt: 0,
    now: () => 0,
    scannedSessions: 0,
  });
  assert.equal(result.stopped, false);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].id, "m1");
});

test("reading a file does not rewrite it and an aborted read is not a full cache entry", () => {
  clearSessionEntriesCacheForTests();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-search-read-"));
  try {
    const header = JSON.stringify({
      type: "session",
      version: 3,
      id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: dir,
    });
    const m1 = JSON.stringify({
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: "2026-01-01T00:00:01.000Z",
      message: { role: "user", content: "one", timestamp: 1 },
    });
    const m2 = JSON.stringify({
      type: "message",
      id: "m2",
      parentId: "m1",
      timestamp: "2026-01-01T00:00:02.000Z",
      message: { role: "user", content: "two", timestamp: 2 },
    });
    const m3 = JSON.stringify({
      type: "message",
      id: "m3",
      parentId: "m2",
      timestamp: "2026-01-01T00:00:03.000Z",
      message: { role: "user", content: "three", timestamp: 3 },
    });
    const file = join(dir, "s.jsonl");
    const body = [header, m1, m2, m3].join("\n");
    writeFileSync(file, body);
    const before = readFileSync(file);
    assert.notEqual(before[before.length - 1], 0x0a);

    const fullRead = readSearchSessionFile(file, {
      startedAt: 0,
      now: () => 0,
      scannedSessions: 0,
    });
    assert.equal(fullRead.stopped, false);
    assert.equal(fullRead.entries.at(-1)?.id, "m3");
    assert.deepEqual(readFileSync(file), before);

    // 清掉完整读取可能留下的缓存，让下面的 getSessionEntries 只反映这次中止读取。
    clearSessionEntriesCacheForTests();
    let checks = 0;
    const firstLineBytes = Buffer.byteLength(`${header}\n`);
    const stopped = readSearchSessionFile(file, {
      startedAt: 1_000,
      now: () => (checks++ === 0 ? 1_000 : 1_000 + MAX_SEARCH_MS),
      scannedSessions: 0,
    }, { chunkBytes: firstLineBytes });
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.entries.length, 1);
    assert.equal(stopped.entries[0].type, "session");
    assert.deepEqual(readFileSync(file), before);

    // 这里不要 clear。半份解析若被写进 entries LRU，得到的长度是 1 而不是 3。
    // getSessionEntries 可能给没有结尾换行的文件补换行，所以字节比较放在它前面。
    const full = getSessionEntries(file);
    assert.equal(full.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearSessionEntriesCacheForTests();
  }
});

test("search keeps the byte cap and the session-list lstat guard, and does not parse through the entries cache", () => {
  const route = readFileSync(join(root, "app/api/search/route.ts"), "utf8");
  const reader = readFileSync(join(root, "lib/search-session-read.ts"), "utf8");
  const list = readFileSync(join(root, "lib/session-reader.ts"), "utf8");
  assert.equal(route.includes("getSessionEntries"), false);
  assert.equal(route.includes("takeEntriesWithinSearchBudget"), false);
  assert.match(route, /shouldSkipSearchFile/);
  assert.match(route, /listAllSessions/);
  assert.ok(route.indexOf("shouldSkipSearchFile") < route.indexOf("readSearchSessionFile"));
  assert.match(reader, /consumeJsonlChunksUntilBudget/);
  assert.match(reader, /readSync/);
  assert.equal(reader.includes("readFileSync"), false);
  assert.equal(reader.includes("getSessionEntries"), false);
  assert.equal(reader.includes("SessionManager"), false);
  assert.equal(reader.includes("loadEntriesFromFile"), false);
  assert.match(list, /isSessionChildDirectory/);
  assert.match(list, /isSessionFileInsideRoot/);
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test lib/search-session-read.test.mjs`

Expected: FAIL。`Cannot find module` 指向 `lib/search-session-read.ts`。

- [x] **Step 3: Write minimal implementation**

创建 `lib/search-session-read.ts`：

```typescript
import { closeSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { shouldStopSearch } from "./search-budget.ts";

export interface SearchJsonlEntry {
  type: string;
  id?: string;
  timestamp?: string;
  message?: unknown;
}

export interface SearchReadBudget {
  startedAt: number;
  now: () => number;
  scannedSessions: number;
  maxMs?: number;
  maxSessions?: number;
}

function pushParsedLine(entries: SearchJsonlEntry[], line: string): void {
  const text = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (!text.trim()) return;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const record = parsed as { type?: unknown };
    if (typeof record.type !== "string") return;
    entries.push(parsed as SearchJsonlEntry);
  } catch {
    // 坏行跳过。
  }
}

export function consumeJsonlChunksUntilBudget(input: SearchReadBudget & {
  read: () => Buffer | null;
}): { entries: SearchJsonlEntry[]; stopped: boolean } {
  const decoder = new StringDecoder("utf8");
  const entries: SearchJsonlEntry[] = [];
  let pending = "";
  while (true) {
    if (shouldStopSearch({
      startedAt: input.startedAt,
      now: input.now(),
      scannedSessions: input.scannedSessions,
      maxMs: input.maxMs,
      maxSessions: input.maxSessions,
    })) {
      return { entries, stopped: true };
    }
    const chunk = input.read();
    if (!chunk) {
      pending += decoder.end();
      pushParsedLine(entries, pending);
      return { entries, stopped: false };
    }
    pending += decoder.write(chunk);
    let lineStart = 0;
    let newlineIndex = pending.indexOf("\n", lineStart);
    while (newlineIndex !== -1) {
      pushParsedLine(entries, pending.slice(lineStart, newlineIndex));
      lineStart = newlineIndex + 1;
      newlineIndex = pending.indexOf("\n", lineStart);
    }
    pending = pending.slice(lineStart);
  }
}

export function readSearchSessionFile(
  filePath: string,
  budget: SearchReadBudget,
  options?: { chunkBytes?: number },
): { entries: SearchJsonlEntry[]; stopped: boolean } {
  const chunkBytes = options?.chunkBytes ?? 64 * 1024;
  const fd = openSync(filePath, "r");
  try {
    return consumeJsonlChunksUntilBudget({
      ...budget,
      read: () => {
        const buf = Buffer.allocUnsafe(chunkBytes);
        const n = readSync(fd, buf, 0, chunkBytes, null);
        if (n === 0) return null;
        return buf.subarray(0, n);
      },
    });
  } finally {
    closeSync(fd);
  }
}
```

时间检查在每次 `read()` 之前。已经读进当前块的完整行可以解析；预算用尽时不发出下一次 `read`，也不把尚未换行的 `pending` 当成一条记录。文件读完（`read` 返回 `null`）才把最后一段不带换行的 pending 解析掉。

`app/api/search/route.ts` 的导入改成：

```typescript
import { NextResponse } from "next/server";
import { statSync } from "fs";
import { listAllSessions } from "@/lib/session-reader";
import type { SessionEntry, SessionInfo } from "@/lib/types";
import type { TextContent } from "@/lib/types";
import { apiErrorResponse } from "@/lib/api-error";
import { shouldSkipSearchFile, shouldStopSearch } from "@/lib/search-budget";
import { readSearchSessionFile } from "@/lib/search-session-read";
```

循环里 `try` 的读取改成：

```typescript
      try {
        const scanned = readSearchSessionFile(session.path, {
          startedAt,
          now: () => Date.now(),
          scannedSessions,
        });
        if (scanned.stopped) truncated = true;
        for (const raw of scanned.entries) {
          const entry = raw as SessionEntry;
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

`scannedSessions += 1`、`shouldSkipSearchFile`、外层 `shouldStopSearch` 和 `listAllSessions` 保持原位。`session` 头行会被 `extractVisibleText` 跳过。

- [x] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test lib/search-session-read.test.mjs lib/search-budget.test.mjs lib/session-entries-cache.test.mjs`

Expected: PASS。

- [x] **Step 5: Typecheck**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 退出码 0。

---

### Task 5: Origin 只在显式信任代理时采用转发头

**Files:**

- Modify: `lib/request-security.ts`（`getRequestOrigin`，约 71–79 行）
- Modify: `lib/request-security.test.mjs`

`getRequestOrigin` 现在无条件优先使用 `X-Forwarded-Host` 和 `X-Forwarded-Proto`，这两个头客户端都能自己带。`isApiRequestHostAllowed` 已经只看 `Host`，不要改它，也不要加 CSP。

`X-Forwarded-Proto` 同样由客户端控制，和 Host 用同一个开关。不要从 `lib/auth.ts` 导入：那个模块会带上 bcrypt。判定式和 `lib/auth.ts` 的 `isProxyHeaderTrusted` 相同：`/^(1|true|yes|on)$/i`。未设置、空字符串、`0` 都不信任。信任时头不存在则回退到 `Host` 和请求 URL 的协议。

现有测试 `reverse-proxy forwarded host/proto participates in the origin check` 在不设置环境变量时期望转发头生效。它必须改成先设 `ANNOVIBE_TRUST_PROXY_HEADERS=1`。把所有会改这个环境变量的断言放进**同一个** `test()`，避免和未信任用例并行改 `process.env`。

- [x] **Step 1: Write the failing test**

在 `lib/request-security.test.mjs` 里删掉名为 `reverse-proxy forwarded host/proto participates in the origin check` 的整个 `test(...)`，换成：

```javascript
test("forwarded host and proto affect Origin only when the proxy flag is set", () => {
  const previous = process.env.ANNOVIBE_TRUST_PROXY_HEADERS;
  const restore = () => {
    if (previous === undefined) delete process.env.ANNOVIBE_TRUST_PROXY_HEADERS;
    else process.env.ANNOVIBE_TRUST_PROXY_HEADERS = previous;
  };
  try {
    delete process.env.ANNOVIBE_TRUST_PROXY_HEADERS;
    const spoofed = request("http://127.0.0.1:30141/api/models", {
      host: "127.0.0.1:30141",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "https",
      origin: "https://evil.example",
    });
    assert.equal(isApiRequestOriginAllowed(spoofed), false);

    const matchesHost = request("http://127.0.0.1:30141/api/models", {
      host: "127.0.0.1:30141",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "https",
      origin: "http://127.0.0.1:30141",
    });
    assert.equal(isApiRequestOriginAllowed(matchesHost), true);

    const protoOnly = request("http://127.0.0.1:30141/api/models", {
      host: "127.0.0.1:30141",
      "x-forwarded-proto": "https",
      origin: "https://127.0.0.1:30141",
    });
    assert.equal(isApiRequestOriginAllowed(protoOnly), false);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "1";
    const proxied = request("http://127.0.0.1:30141/api/models", {
      host: "127.0.0.1:30141",
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
      origin: "https://app.example.com",
    });
    assert.equal(isApiRequestOriginAllowed(proxied), true);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "true";
    assert.equal(isApiRequestOriginAllowed(proxied), true);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "0";
    assert.equal(isApiRequestOriginAllowed(spoofed), false);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "1";
    const hostSpoof = request("http://evil.example/api/files", {
      host: "evil.example",
      "x-forwarded-host": "localhost:30141",
    });
    assert.equal(isApiRequestHostAllowed(hostSpoof, []), false);
  } finally {
    restore();
  }
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test lib/request-security.test.mjs`

Expected: FAIL。第一个断言 `isApiRequestOriginAllowed(spoofed)` 得到 `true`（当前实现把 `X-Forwarded-Host: evil.example` 当成 Origin）。

- [x] **Step 3: Write minimal implementation**

在 `lib/request-security.ts` 的 `firstHeaderValue` 后面、`getRequestOrigin` 前面加上：

```typescript
const TRUST_PROXY_HEADERS_RE = /^(1|true|yes|on)$/i;

function trustForwardedOriginHeaders(): boolean {
  return TRUST_PROXY_HEADERS_RE.test(process.env.ANNOVIBE_TRUST_PROXY_HEADERS ?? "");
}
```

把 `getRequestOrigin` 换成：

```typescript
function getRequestOrigin(request: Request): string | null {
  const requestUrl = new URL(request.url);
  const trustForwarded = trustForwardedOriginHeaders();
  const forwardedHost = trustForwarded
    ? firstHeaderValue(request.headers.get("x-forwarded-host"))
    : undefined;
  const host = forwardedHost ?? request.headers.get("host");
  if (!host) return null;
  const forwardedProto = trustForwarded
    ? firstHeaderValue(request.headers.get("x-forwarded-proto"))
    : undefined;
  const proto = forwardedProto ?? requestUrl.protocol.replace(/:$/, "");
  return canonicalOrigin(`${proto}://${host}`);
}
```

`isApiRequestHostAllowed` 继续只读 `request.headers.get("host")`。

- [x] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test lib/request-security.test.mjs`

Expected: PASS。

- [x] **Step 5: Typecheck**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 退出码 0。

---

### Task 6: 项目 IM 的浏览器响应不再带完整 gateway token

**Files:**

- Create: `lib/im/gateway-public.ts`
- Create: `lib/im/gateway-public.test.mjs`
- Modify: `app/api/im/project/route.ts`
- Modify: `components/ProjectImPanel.tsx`

全仓库只有 `app/api/im/project/route.ts` 把 `ensureImGatewayToken()` 的返回值放进 JSON，只有 `components/ProjectImPanel.tsx` 读取 `data.gatewayToken`。面板现在显示 `gatewayToken.slice(0, 8)…`。响应改为 `gatewayConfigured` 加上最多 8 个字符的 `gatewayTokenPrefix`。GET 和 PATCH 都走这个视图。DELETE 仍然是 `{ ok: true }`。

`ensureImGatewayToken()` 继续在 GET / PATCH 里调用，这样 `gateway.json` 仍会按现有逻辑创建。Gateway 进程继续读这个文件。`GET /api/im/projects`（复数，gateway 列表）不要加 token，也不要新开一个返回完整 token 的 HTTP 路由。

- [x] **Step 1: Write the failing test**

创建 `lib/im/gateway-public.test.mjs`：

```javascript
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { publicGatewayTokenView, GATEWAY_TOKEN_PREFIX_LENGTH } = await import("./gateway-public.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("the browser view keeps an 8-character prefix and drops the rest of the token", () => {
  const full = "0123456789abcdef0123456789abcdef0123456789abcdef";
  const view = publicGatewayTokenView(full);
  const json = JSON.stringify(view);
  assert.equal(GATEWAY_TOKEN_PREFIX_LENGTH, 8);
  assert.equal(view.gatewayConfigured, true);
  assert.equal(view.gatewayTokenPrefix, "01234567");
  assert.equal(json.includes(full), false);
  assert.equal(json.includes(full.slice(8)), false);
  assert.equal(Object.hasOwn(view, "gatewayToken"), false);
});

test("empty tokens are not configured", () => {
  assert.deepEqual(publicGatewayTokenView(""), {
    gatewayConfigured: false,
    gatewayTokenPrefix: null,
  });
  assert.deepEqual(publicGatewayTokenView("   "), {
    gatewayConfigured: false,
    gatewayTokenPrefix: null,
  });
  assert.deepEqual(publicGatewayTokenView(null), {
    gatewayConfigured: false,
    gatewayTokenPrefix: null,
  });
  assert.deepEqual(publicGatewayTokenView(undefined), {
    gatewayConfigured: false,
    gatewayTokenPrefix: null,
  });
  const short = publicGatewayTokenView("abc");
  assert.equal(short.gatewayConfigured, true);
  assert.equal(short.gatewayTokenPrefix, "abc");
});

test("the project IM route and settings panel do not read the full token", () => {
  const route = readFileSync(join(root, "app/api/im/project/route.ts"), "utf8");
  const panel = readFileSync(join(root, "components/ProjectImPanel.tsx"), "utf8");
  assert.equal(/\bgatewayToken\b/.test(route), false);
  assert.match(route, /publicGatewayTokenView\(ensureImGatewayToken\(\)\)/);
  assert.equal(panel.includes("data.gatewayToken"), false);
  assert.equal(panel.includes("setGatewayToken("), false);
  assert.match(panel, /setGatewayTokenPrefix/);
  assert.match(panel, /gatewayTokenPrefix/);
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test lib/im/gateway-public.test.mjs`

Expected: FAIL。`Cannot find module` 指向 `lib/im/gateway-public.ts`。

- [x] **Step 3: Write minimal implementation**

创建 `lib/im/gateway-public.ts`：

```typescript
export const GATEWAY_TOKEN_PREFIX_LENGTH = 8;

export function publicGatewayTokenView(token: string | null | undefined): {
  gatewayConfigured: boolean;
  gatewayTokenPrefix: string | null;
} {
  const trimmed = typeof token === "string" ? token.trim() : "";
  if (!trimmed) {
    return { gatewayConfigured: false, gatewayTokenPrefix: null };
  }
  return {
    gatewayConfigured: true,
    gatewayTokenPrefix: trimmed.slice(0, GATEWAY_TOKEN_PREFIX_LENGTH),
  };
}
```

`app/api/im/project/route.ts`：删掉对返回值变量 `gatewayToken` 的使用。导入：

```typescript
import { publicGatewayTokenView } from "@/lib/im/gateway-public";
```

`ensureImGatewayToken` 仍从 `@/lib/im/config` 导入。在 `denied` 函数后面加：

```typescript
function withGatewayView<T extends Record<string, unknown>>(body: T) {
  return { ...body, ...publicGatewayTokenView(ensureImGatewayToken()) };
}
```

没有 config 的 GET：

```typescript
  if (!config) {
    return NextResponse.json(withGatewayView({
      enabled: false,
      channel: "wecom",
      botId: "",
      requireMentionInGroup: false,
      allowedUsers: [],
      pairingCode: "",
      sessionId: null,
    }));
  }

  return NextResponse.json(withGatewayView({
    ...config,
    hasSecret: Boolean(secrets?.botSecret?.trim()),
    sessionId: session?.sessionId ?? null,
  }));
```

PATCH 的返回：

```typescript
  return NextResponse.json(withGatewayView({
    ...updated,
    hasSecret: Boolean(secrets?.botSecret?.trim()),
    sessionId: session?.sessionId ?? null,
  }));
```

PATCH 里原来单独的 `const gatewayToken = ensureImGatewayToken();` 删掉。`ProjectImConfig` 没有 `gatewayToken` 字段，展开 `config` / `updated` 不会把 token 带出来。

`components/ProjectImPanel.tsx`：

状态：

```typescript
  const [gatewayTokenPrefix, setGatewayTokenPrefix] = useState<string | null>(null);
```

`loadConfig` 里：

```typescript
      const data = await res.json() as ImConfigSummary & {
        gatewayTokenPrefix?: string | null;
        gatewayConfigured?: boolean;
        error?: string;
      };
      if (!res.ok || !("enabled" in data)) throw new Error(data.error ?? `HTTP ${res.status}`);
      setConfig(data);
      setGatewayTokenPrefix(data.gatewayTokenPrefix ?? null);
```

`saveConfig` 里：

```typescript
      const data = await res.json() as ImConfigSummary & {
        gatewayTokenPrefix?: string | null;
        gatewayConfigured?: boolean;
        sessionId?: string | null;
        error?: string;
      };
      if (!res.ok || !("enabled" in data)) throw new Error(data.error ?? `HTTP ${res.status}`);
      setConfig(data);
      setGatewayTokenPrefix(data.gatewayTokenPrefix ?? null);
```

展示行。前缀已经是最多 8 个字符，不要再 `slice`：

```tsx
          <div><strong style={{ color: "var(--text)" }}>Gateway token:</strong> {gatewayTokenPrefix ? `${gatewayTokenPrefix}…` : "保存时生成"}</div>
```

- [x] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test lib/im/gateway-public.test.mjs`

Expected: PASS。

- [x] **Step 5: Typecheck**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 退出码 0。

---

### Task 7: 用户路径的 mkdir 不跟随最后一段符号链接

**Files:**

- Modify: `lib/safe-write.ts`
- Modify: `lib/safe-write.test.mjs`
- Modify: `app/api/file-tree/write/route.ts`
- Modify: `app/api/file-tree/mkdir/route.ts`

`writeFileNoFollow` 只保护路径的最后一段。`file-tree/write` 仍对父目录 `mkdirSync(dir, { recursive: true })`，父目录若是指向根外的符号链接，递归 mkdir 会在根外建出子目录；`existsSync` / `statSync` 也会跟着链接走，于是写入继续。`file-tree/mkdir` 对用户给的目标同样 `mkdirSync(..., { recursive: true })`。

本机 Linux 上（实现时不要改回另一种 open 组合）：

- `open(path, O_RDONLY | O_NOFOLLOW)` 遇到最后一段符号链接返回 `ELOOP`。
- `open(path, O_RDONLY | O_DIRECTORY)` 会跟随符号链接。
- `open(path, O_RDONLY | O_NOFOLLOW | O_DIRECTORY)` 对符号链接返回 `ENOTDIR`，不是 `ELOOP`。

因此 `mkdirNoFollow` 先 `lstat`：最后一段已是符号链接就抛 `ELOOP`，不删除该链接。缺失时用**不带** `recursive` 的 `mkdirSync`（`mkdir(2)` 不跟随最后一段）。然后 `open(O_RDONLY|O_NOFOLLOW)`，`fstat` 要求 fd 是目录，再关闭 fd。`lstat` 和 `open` 之间若被换成符号链接，`open` 返回 `ELOOP`。递归只在自己的循环里逐段调用这个函数，这样中间某一段是符号链接时不会去创建它下面的子目录。

用户路径上的 `mkdirSync` 只出现在这两个 file API 路由。`lib/image-uploads.ts` 的目录名是固定的 `.annovibe-uploads`，并且已经在 mkdir 之前用 `lstat` 拒绝符号链接，本任务不改它。不要改 `writeFileNoFollow` 的现有行为。

- [x] **Step 1: Write the failing test**

在 `lib/safe-write.test.mjs` 里把导入改成：

```javascript
const { writeFileNoFollow, mkdirNoFollow } = await import("./safe-write.ts");
```

在文件末尾追加：

```javascript
test("mkdirNoFollow rejects a symlink at the last segment and does not create the outside target", () => {
  const { base, root, outside } = tree();
  const link = join(root, "link");
  symlinkSync(outside, link);
  try {
    assert.throws(
      () => mkdirNoFollow(link, { recursive: true }),
      (error) => error && error.code === "ELOOP",
    );
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("mkdirNoFollow does not create a child through an intermediate symlink", () => {
  const { base, root, outside } = tree();
  const link = join(root, "link");
  symlinkSync(outside, link);
  try {
    assert.throws(
      () => mkdirNoFollow(join(link, "child"), { recursive: true }),
      (error) => error && error.code === "ELOOP",
    );
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("mkdirNoFollow creates a real nested directory and is idempotent", () => {
  const { base, root } = tree();
  const created = join(root, "nested", "leaf");
  try {
    mkdirNoFollow(created, { recursive: true });
    mkdirNoFollow(created, { recursive: true });
    mkdirNoFollow(root, { recursive: true });
    assert.equal(lstatSync(created).isDirectory(), true);
    assert.equal(lstatSync(created).isSymbolicLink(), false);
    assert.equal(lstatSync(join(root, "nested")).isSymbolicLink(), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("mkdirNoFollow does not replace a regular file", () => {
  const { base, root } = tree();
  const file = join(root, "notdir");
  writeFileSync(file, "x");
  try {
    assert.throws(
      () => mkdirNoFollow(file),
      (error) => error && error.code === "ENOTDIR",
    );
    assert.equal(readFileSync(file, "utf8"), "x");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("file-tree write and mkdir use mkdirNoFollow", () => {
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
  const writeRoute = readFileSync(join(rootDir, "app/api/file-tree/write/route.ts"), "utf8");
  const mkdirRoute = readFileSync(join(rootDir, "app/api/file-tree/mkdir/route.ts"), "utf8");
  assert.equal(writeRoute.includes("mkdirSync"), false);
  assert.equal(writeRoute.includes("existsSync"), false);
  assert.match(writeRoute, /mkdirNoFollow\(dir, \{ recursive: true \}\)/);
  assert.equal(mkdirRoute.includes("mkdirSync"), false);
  assert.equal(mkdirRoute.includes("existsSync"), false);
  assert.match(mkdirRoute, /mkdirNoFollow\(dirPath, \{ recursive: true \}\)/);
  assert.match(mkdirRoute, /isSymbolicLink\(\)/);
});
```

`safe-write.test.mjs` 已经从 `node:fs` 导入 `readFileSync`、`readdirSync`、`lstatSync`、`symlinkSync`、`writeFileSync`，从 `node:path` 导入 `join`。追加的测试还要用 `dirname` 和 `fileURLToPath`。在文件顶部的 import 里补上：

```javascript
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
```

原来的 `import { join } from "node:path"` 换成带 `dirname` 的那一行，不要留两份 `node:path` 导入。

- [x] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test lib/safe-write.test.mjs`

Expected: FAIL。`./safe-write.ts` 没有导出 `mkdirNoFollow`，整个测试文件加载失败。

- [x] **Step 3: Write minimal implementation**

`lib/safe-write.ts` 的导入换成：

```typescript
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from "fs";
import path from "path";
```

`loopError` 和 `writeFileNoFollow` 保持不变。文件末尾追加：

```typescript
function ensureDirectoryNoFollow(dirPath: string, mode: number): void {
  let exists = false;
  try {
    const st = lstatSync(dirPath);
    exists = true;
    if (st.isSymbolicLink()) throw loopError(dirPath);
    if (!st.isDirectory()) {
      const error = new Error(`ENOTDIR: not a directory, mkdir '${dirPath}'`) as NodeJS.ErrnoException;
      error.code = "ENOTDIR";
      throw error;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  if (!exists) {
    try {
      mkdirSync(dirPath, { mode });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (lstatSync(dirPath).isSymbolicLink()) throw loopError(dirPath);
    }
  }

  // O_DIRECTORY 单独使用会跟随符号链接；和 O_NOFOLLOW 合在一次 open 里得到 ENOTDIR。
  // O_NOFOLLOW 对最后一段链接返回 ELOOP，再用 fstat 确认 fd 是目录。
  const fd = openSync(dirPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isDirectory()) {
      const error = new Error(`ENOTDIR: not a directory, mkdir '${dirPath}'`) as NodeJS.ErrnoException;
      error.code = "ENOTDIR";
      throw error;
    }
  } finally {
    closeSync(fd);
  }
}

export function mkdirNoFollow(dirPath: string, options?: { recursive?: boolean; mode?: number }): void {
  const mode = options?.mode ?? 0o777;
  if (!options?.recursive) {
    ensureDirectoryNoFollow(dirPath, mode);
    return;
  }
  const absolute = path.resolve(dirPath);
  const root = path.parse(absolute).root;
  const segments = absolute.slice(root.length).split(path.sep).filter((segment) => segment.length > 0);
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    ensureDirectoryNoFollow(current, mode);
  }
}
```

把 `app/api/file-tree/write/route.ts` 整文件换成：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { getAllowedFileRoots, isNewFilePathAllowed } from "@/lib/file-access";
import path from "path";
import { apiErrorResponse } from "@/lib/api-error";
import { mkdirNoFollow, writeFileNoFollow } from "@/lib/safe-write";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { path: string; content: string };
    const filePath = body.path;

    if (!filePath || typeof filePath !== "string") {
      return NextResponse.json({ error: "Missing 'path' field" }, { status: 400 });
    }

    const allowedRoots = await getAllowedFileRoots();
    if (!isNewFilePathAllowed(filePath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const dir = path.dirname(filePath);
    try {
      mkdirNoFollow(dir, { recursive: true });
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/write", status: 403 });
    }

    try {
      writeFileNoFollow(filePath, body.content ?? "");
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/write", status: 403 });
    }

    return NextResponse.json({ success: true, path: filePath });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/write" });
  }
}
```

父目录创建失败时不要再调用 `writeFileNoFollow`。不要用 `existsSync` / `statSync` 把“链接指向的地方是目录”当成成功。

把 `app/api/file-tree/mkdir/route.ts` 整文件换成：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { lstatSync } from "fs";
import { getAllowedFileRoots, isNewFilePathAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";
import { mkdirNoFollow } from "@/lib/safe-write";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { path: string };
    const dirPath = body.path;

    if (!dirPath || typeof dirPath !== "string") {
      return NextResponse.json({ error: "Missing 'path' field" }, { status: 400 });
    }

    const allowedRoots = await getAllowedFileRoots();
    if (!isNewFilePathAllowed(dirPath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    try {
      const st = lstatSync(dirPath);
      if (st.isSymbolicLink()) {
        return NextResponse.json({ error: "Cannot create directory" }, { status: 403 });
      }
      if (st.isDirectory()) {
        return NextResponse.json({ error: "Directory already exists" }, { status: 409 });
      }
      return NextResponse.json({ error: "Cannot create directory" }, { status: 409 });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir", status: 403 });
      }
    }

    try {
      mkdirNoFollow(dirPath, { recursive: true });
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir", status: 403 });
    }

    return NextResponse.json({ success: true, path: dirPath });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir" });
  }
}
```

`lstat` 看到符号链接时返回 403，不要 `unlink`。真实目录仍返回 409。

- [x] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test lib/safe-write.test.mjs`

Expected: PASS。原先的 `writeFileNoFollow` 用例也要通过。

- [x] **Step 5: Typecheck and the full unit suite**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 退出码 0。

Run: `npm test`

Expected: PASS。不要运行 `next build` 或 `npm run smoke:ui`。

---

## 对照

| 规格 | 任务 |
|---|---|
| 1. 运行计时保留队列等待，不在这些事件上清除叶子 pin | Task 1 |
| 2. steer / follow-up 使用现有 pending id helper，失败时撤掉气泡，不改 `windowMessageCountRef` | Task 2 |
| 3. pin 写入会话缓存，重挂载和换会话都从该会话的缓存恢复；`followsFileTip` + null pin 跟随文件尖；`pending:` / `:extra:` 不作为 pin | Task 3 |
| 4. 搜索在读取过程中停；保留字节上限和目录 `lstat`；半份解析不进 entries LRU | Task 4 |
| 5. `X-Forwarded-Host` / `X-Forwarded-Proto` 仅在 `ANNOVIBE_TRUST_PROXY_HEADERS` 为真时参与 Origin；Host 允许列表不变 | Task 5 |
| 6. 浏览器 IM JSON 不含完整 gateway token；设置页仍能显示前缀 | Task 6 |
| 7. 用户路径 mkdir 不跟随最后一段符号链接；file-tree write 的父目录和 file-tree mkdir 的目标都走同一 helper | Task 7 |

和规格字面不一致、按当前代码改过的接缝：

- 重挂载时 `sessionIdRef` 的初始值已经是 `session.id`，所以“id 变了才清空 pin”的分支根本不会在同 id 重挂载时执行。`decideBranchLeafPinRestore` 因此在 ref 为 null 时读缓存；同一挂载上 ref 里已有真实 id 时保留 ref，避免 navigate 在缓存写回前被 effect 清掉。
- 搜索的目录 `lstat` 不在 `app/api/search/route.ts`，而在 `listAllSessions` 使用的 `isSessionChildDirectory`。读取停止不能塞进 `getSessionEntries`，因为那条路径会把结果当成整份文件放进 LRU，并且 SDK 的 `loadEntriesFromFile` 会读完整文件、还可能补换行。
- `open(O_NOFOLLOW|O_DIRECTORY)` 在这台 Linux 上对符号链接返回 `ENOTDIR`，单独的 `O_DIRECTORY` 会跟随链接。helper 用 `O_NOFOLLOW` 取得 `ELOOP`，再用 `fstat` 确认是目录。
