# 大会话审核修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修掉 2026-10-29 审核里会画错当前叶子、以及超长输出绕过渲染预算的几处问题。

**Architecture:** 能脱离 React 判断的规则放进 `lib/`，用现有的 `node --test` 锁住。组件只负责把这些函数接到已有 props 上。不改会话树缓存、不改 `entry` 对象身份、不把 bash 的图片扫描改成无上限全文扫描。

**Tech Stack:** TypeScript、`node --test`（`lib/**/*.test.mjs`，`--experimental-strip-types`）、Next.js 客户端组件。

**范围外：** 不提交、不推送、不升版本、不跑 `next build`。点击分支行仍然选中可见的代表节点（`rep.entry.id`），不改成跳回被收进链里的中间叶子。

**方案审核（2026-10-29）：** 可以按本方案实现。两处收紧：

- Task 1 的 `activeLeafId` 要传到 `TreeNodeView` 的递归子行，以及 `components/BranchNavigator.tsx` 里三处根调用（embedded / inline / 默认面板）。单测不渲染组件；漏传时靠 `activeLeafId` 必填和 `tsc` 拦住。
- Task 2 的环是同步 `while`。`node:test` 的 `timeout` 靠定时器，控制权不交回事件循环时不会触发。红灯用外部时限：`timeout 2s node --experimental-strip-types --test lib/project-tree.test.mjs`，预期进程被杀掉。修复后的断言保留，但不要把「测试自己超时」当成失败信号。
- `buildActivePath` 里嵌套函数看不到外层对 `targetId` 的收窄，`includes` 会报 `string | null`。守卫之后先写成 `const target = targetId`。

**实现：** 已按上面收紧后的方案改完，未提交。

---

## 文件

| 文件 | 责任 |
|---|---|
| `lib/branch-path.ts`（新建） | 从根到当前叶子的路径集合，以及「这一行是不是当前叶子」 |
| `lib/branch-path.test.mjs`（新建） | 投影后的中间叶子不能被画成末端 |
| `lib/project-tree.ts` | `contract()` 遇到单子节点环时停住 |
| `lib/project-tree.test.mjs` | 环不会让投影挂住，输入树不被改写 |
| `lib/render-limits.ts` | 终端是否折叠、折叠按钮文案 |
| `lib/render-limits.test.mjs` | 单行超长也折叠；超预算时不说「Show all」 |
| `lib/text-window.ts` | 图片路径扫描的头/尾窗口 |
| `lib/text-window.test.mjs` | 短文本一次扫完；超长文本只扫头和尾 |
| `components/BranchNavigator.tsx` | 使用上面的路径函数 |
| `components/CollapsibleCodeBody.tsx` | 允许调用方强制出折叠条，并替换按钮文案 |
| `components/CodeBlock.tsx` | 把这两个 props 传下去 |
| `components/TerminalOutput.tsx` | 字符预算和行数一起决定折叠 |
| `components/ToolCallContent.tsx` | 按窗口扫描图片路径 |
| `components/ToolCallPanel.tsx` | bash 的 notebook 样式走头尾窗口，而不是永远只扫前 2 万字符 |
| `components/MessageView.tsx` | memo 比较补上 `onEditContent` 是否存在 |

## 和审核结论的对应

| 审核项 | 任务 |
|---|---|
| 必须改：压缩链里的当前叶子被画成末端 | Task 1 |
| 应该改：`contract()` 无访问记录 | Task 2 |
| 应该改：单行超长绕过终端预算 | Task 3 |
| 应该改：「Show all N lines」和实际挂载不一致 | Task 3 |
| 应该改：bash 图片路径永远只扫前 2 万字符 | Task 4 |
| 可以考虑：`areMessageViewPropsEqual` 漏了 `onEditContent` | Task 5 |

Task 4 不按审核字面改成「notebook 时全文扫描」。20k 上限是为了避免每次重载都对几 MB 日志跑两遍路径正则。审核指出的是**末尾**路径被丢掉。头窗口加尾窗口能扫到末尾，中间没扫到的路径保持不预览。窗口相接时退回一次全文扫描，避免 3 万字符的日志被切成两段。

---

### Task 1: 当前叶子只高亮代表节点自身

**Files:**
- Create: `lib/branch-path.ts`
- Create: `lib/branch-path.test.mjs`
- Modify: `components/BranchNavigator.tsx`（`buildActivePath` 挪走；`isActive` 约 96 行；递归子行约 212–221 行；根调用约 292、358、419 行）

- [ ] **Step 1: 写会失败的测试**

`lib/branch-path.test.mjs`：

```js
import assert from "node:assert/strict";
import test from "node:test";

const { projectTreeForResponse } = await import("./project-tree.ts");
const { buildActivePath, isActiveBranchRow } = await import("./branch-path.ts");

function messageEntry(id, text = `msg ${id}`) {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "user", content: text, timestamp: 1 },
  };
}

function node(id, children = []) {
  return { entry: messageEntry(id), children };
}

function chain(length) {
  let tail = node(`n${length}`);
  for (let i = length - 1; i >= 0; i--) tail = node(`n${i}`, [tail]);
  return tail;
}

test("a leaf contracted into the chain is on the path but is not the active row", () => {
  const projected = projectTreeForResponse([chain(20)]);
  const leaf = projected[0].children[0];
  assert.equal(leaf.entry.id, "n20");
  assert.ok(leaf.compressedEntryIds.includes("n10"));

  const path = buildActivePath(projected, "n10");
  assert.ok(path.has(leaf.entry.id));
  assert.equal(path.has("n10"), false);
  assert.equal(isActiveBranchRow(leaf.entry.id, "n10"), false);
  assert.equal(isActiveBranchRow(leaf.entry.id, "n20"), true);
});

test("the other side of a branch is neither active nor on the path", () => {
  const leafA = node("a2");
  const leafB = node("b2");
  const projected = projectTreeForResponse([node("root", [node("branch", [leafA, leafB])])]);
  const branch = projected[0].children[0];
  const path = buildActivePath(projected, "a2");
  assert.equal(isActiveBranchRow("a2", "a2"), true);
  assert.equal(isActiveBranchRow("b2", "a2"), false);
  assert.equal(path.has("b2"), false);
  assert.ok(path.has(branch.entry.id));
});

test("a missing leaf builds an empty path", () => {
  const path = buildActivePath([node("root")], null);
  assert.equal(path.size, 0);
  assert.equal(isActiveBranchRow("root", null), false);
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/branch-path.test.mjs`

Expected: FAIL，`buildActivePath` / `isActiveBranchRow` 还不存在。

- [ ] **Step 3: 实现纯函数**

`lib/branch-path.ts`：

```ts
/**
 * Which projected branch row is the current leaf.
 *
 * Runtime-neutral (import type only), so `npm test` can require it.
 * `buildActivePath` still records the surviving node when the leaf was
 * contracted into `compressedEntryIds` — that keeps the row "on path".
 * `isActiveBranchRow` does not: the drawn end of a chain is not the current
 * leaf unless its own id is the leaf.
 */

import type { SessionTreeNode } from "./types";

export function buildActivePath(nodes: SessionTreeNode[], targetId: string | null): Set<string> {
  if (!targetId) return new Set();
  function search(level: SessionTreeNode[], path: string[]): string[] | null {
    for (const node of level) {
      const next = [...path, node.entry.id];
      if (node.entry.id === targetId) return next;
      if (node.compressedEntryIds?.includes(targetId)) return next;
      const found = search(node.children, next);
      if (found) return found;
    }
    return null;
  }
  return new Set(search(nodes, []) ?? []);
}

export function isActiveBranchRow(representativeId: string, activeLeafId: string | null): boolean {
  return activeLeafId != null && representativeId === activeLeafId;
}
```

- [ ] **Step 4: 接到 BranchNavigator**

删掉组件里的 `buildActivePath`。从 `@/lib/branch-path` 引入 `buildActivePath` 和 `isActiveBranchRow`。

`TreeNodeProps` 增加 `activeLeafId: string | null`。`TreeNodeView` 解构它，并把同一值传给子行。

```tsx
const isActive = isActiveBranchRow(rep.entry.id, activeLeafId);
const isOnPath = activePathIds.has(node.entry.id) || activePathIds.has(rep.entry.id);
```

递归子行和三处根调用（embedded、inline、默认面板）都传入 `activeLeafId={activeLeafId}`。`onClick` 仍是 `onSelect(rep.entry.id)`。

- [ ] **Step 5: 测试通过**

Run: `node --experimental-strip-types --test lib/branch-path.test.mjs`

Expected: 3 tests pass.

---

### Task 2: 单子节点环不能让投影停住

**Files:**
- Modify: `lib/project-tree.ts`（`contract`，约 72–92 行）
- Modify: `lib/project-tree.test.mjs`

- [ ] **Step 1: 写会挂住的测试**

在 `lib/project-tree.test.mjs` 末尾追加。不要给这个测试加 `node:test` 的 `timeout`：同步死循环不会把控制权交回事件循环，定时器不会触发。

```js
test("a single-child cycle is dropped instead of hanging", () => {
  const a = node("a");
  const b = node("b", [a]);
  a.children = [b];
  const root = node("root", [a]);
  const beforeChildren = root.children;
  const projected = projectTreeForResponse([root]);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].entry.id, "root");
  assert.equal(projected[0].children.length, 0);
  assert.equal(root.children, beforeChildren);
  assert.equal(a.children[0], b);
  assert.equal(b.children[0], a);
});
```

- [ ] **Step 2: 用外部时限确认修复前会挂住**

Run: `timeout 2s node --experimental-strip-types --test lib/project-tree.test.mjs`

Expected: 进程在 2 秒内被杀掉（退出码 124）。不要干等 `node:test` 自己超时。

- [ ] **Step 3: 在 `contract` 里记下走过的节点**

```ts
function contract(start: SessionTreeNode, keep: Set<SessionTreeNode>): {
  node: SessionTreeNode | null;
  ids: string[];
  preview?: BranchPreview;
} {
  let node = start;
  const ids: string[] = [];
  const seen = new Set<SessionTreeNode>();
  let preview = previewFor(node.entry);
  while (!keep.has(node) && node.children.length === 1) {
    if (seen.has(node)) return { node: null, ids, preview };
    seen.add(node);
    ids.push(node.entry.id);
    node = node.children[0];
    preview = previewFor(node.entry) ?? preview;
  }
  if (!keep.has(node)) return { node: null, ids, preview };
  return { node, ids, preview };
}
```

调用方已有 `if (!node) continue`。环上的节点不会被写进响应；缓存里的原树不动。正常的父指针链不会进 `seen` 的早退。

- [ ] **Step 4: 测试通过**

Run: `node --experimental-strip-types --test lib/project-tree.test.mjs`

Expected: 全部通过，含新测试，且在 1 秒内结束。

---

### Task 3: 终端按字符折叠，按钮不承诺没挂载的正文

**Files:**
- Modify: `lib/render-limits.ts`
- Modify: `lib/render-limits.test.mjs`
- Modify: `components/CollapsibleCodeBody.tsx`
- Modify: `components/CodeBlock.tsx`（`CodeBlockContentProps` 与 `CodeBlockContent`）
- Modify: `components/TerminalOutput.tsx`（约 47–52 行，以及 `CodeBlockContent` 调用）

- [ ] **Step 1: 写折叠规则和文案的失败测试**

追加到 `lib/render-limits.test.mjs`：

```js
test("terminal collapse follows lines or characters", () => {
  assert.equal(shouldCollapseTerminal(CODE_COLLAPSE_LINES, TERMINAL_COLLAPSED_CHARS), false);
  assert.equal(shouldCollapseTerminal(CODE_COLLAPSE_LINES + 1, 10), true);
  assert.equal(shouldCollapseTerminal(1, TERMINAL_COLLAPSED_CHARS + 1), true);
  assert.equal(shouldCollapseTerminal(1, TERMINAL_COLLAPSED_CHARS + 1, false), false);
});

test("collapsed terminal label does not promise the unmounted tail", () => {
  assert.equal(
    terminalCollapsedLabel(40, 100),
    "Show all 40 lines",
  );
  assert.equal(terminalCollapsedLabel(1, TERMINAL_COLLAPSED_CHARS + 1), "Show all");
  const huge = terminalCollapsedLabel(1, TERMINAL_EXPANDED_CHUNK_CHARS + 1);
  assert.equal(huge.includes("Show all"), false);
  assert.equal(huge, `Show first ${TERMINAL_EXPANDED_CHUNK_CHARS.toLocaleString()} characters`);
});
```

同时把 `shouldCollapseTerminal`、`terminalCollapsedLabel` 加进文件顶部的 import。

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/render-limits.test.mjs`

Expected: FAIL，两个函数未导出。

- [ ] **Step 3: 把规则放进 `render-limits.ts`**

文件继续保持零 import。

```ts
/** True when a terminal body must collapse (line count or character budget). */
export function shouldCollapseTerminal(lineCount: number, charCount: number, collapsible = true): boolean {
  return collapsible && (lineCount > CODE_COLLAPSE_LINES || charCount > TERMINAL_COLLAPSED_CHARS);
}

/**
 * Label for the collapsed terminal toggle.
 * A body longer than one expanded chunk is not "all" of the text.
 * A single over-long line that does fit in one chunk is "Show all", not "Show all 1 lines".
 */
export function terminalCollapsedLabel(lineCount: number, charCount: number): string {
  if (charCount > TERMINAL_EXPANDED_CHUNK_CHARS) {
    return `Show first ${TERMINAL_EXPANDED_CHUNK_CHARS.toLocaleString()} characters`;
  }
  if (lineCount > CODE_COLLAPSE_LINES) return `Show all ${lineCount} lines`;
  return "Show all";
}
```

- [ ] **Step 4: 折叠条在行数不够时也能出现**

`CollapsibleCodeBody` 增加两个可选 props：

```ts
/** Render the toggle even when totalLines is within CODE_COLLAPSE_LINES. */
forceToggle?: boolean;
/** Replaces "Show all N lines" when the mounted body is not the full text. */
collapsedLabel?: string;
```

把开头的早退改成：

```tsx
if (!forceToggle && totalLines <= CODE_COLLAPSE_LINES) {
  return <>{children}</>;
}
```

按钮文案：

```tsx
{expanded ? "Collapse" : (collapsedLabel ?? `Show all ${totalLines} lines`)}
```

`CodeBlockContentProps` 增加同名可选字段，原样传给 `CollapsibleCodeBody`。`MarkdownCodeBlock` 和 `app/smoke/page.tsx` 不传这两个字段，行为不变。

- [ ] **Step 5: TerminalOutput 使用这两条规则**

```tsx
import { shouldCollapseTerminal, terminalCollapsedLabel } from "@/lib/render-limits";
```

把现有的 `CODE_COLLAPSE_LINES` 从本文件的 import 里去掉（若不再直接使用）。

```tsx
const collapsibleBody = shouldCollapseTerminal(lineCount, normalized.length, collapsible);
```

`sliceHead` / `chunks * TERMINAL_EXPANDED_CHUNK_CHARS` 保持不变。`CodeBlockContent` 增加：

```tsx
forceToggle
collapsedLabel={terminalCollapsedLabel(lineCount, normalized.length)}
```

单行超过 8k 时：`collapsibleBody` 为真，折叠预览走 `sliceHead`，按钮不是「Show all 1 lines」。超过 20 万字符时，第一次展开仍只挂一个 chunk，按钮写成 `Show first 200,000 characters`（具体分组符跟运行时 `toLocaleString()` 一致）。展开后已有的「Show next … characters」不动。

- [ ] **Step 6: 测试通过**

Run: `node --experimental-strip-types --test lib/render-limits.test.mjs`

Expected: PASS。

---

### Task 4: bash 图片路径扫头部和尾部

**Files:**
- Modify: `lib/render-limits.ts`（增加重叠常量）
- Modify: `lib/render-limits.test.mjs`（常量断言）
- Modify: `lib/text-window.ts`
- Modify: `lib/text-window.test.mjs`
- Modify: `components/ToolCallContent.tsx`（`BuildToolCallContentModelOptions` 与 `buildToolCallContentModel`）
- Modify: `components/ToolCallPanel.tsx`（约 155–164 行）

- [ ] **Step 1: 写窗口测试**

`lib/text-window.test.mjs` 追加，并从 import 里加上 `scanWindows`：

```js
test("scanWindows keeps a short string whole", () => {
  assert.deepEqual(scanWindows("abcdef", 10), ["abcdef"]);
  assert.deepEqual(scanWindows("", 10, { tail: true, overlap: 4 }), [""]);
});

test("scanWindows without a tail is the head only", () => {
  assert.deepEqual(scanWindows("abcdefghij", 4), ["abcd"]);
});

test("scanWindows scans the whole string when the windows meet", () => {
  assert.deepEqual(scanWindows("abcdefghij", 4, { tail: true, overlap: 2 }), ["abcdefghij"]);
});

test("scanWindows returns a head and an overlapping tail when a gap remains", () => {
  const text = "abcdefghijklmnopqrstuvwxyz"; // 26
  assert.deepEqual(scanWindows(text, 4, { tail: true, overlap: 2 }), ["abcd", text.slice(20)]);
});
```

`26 - 4 - 2 = 20`，且 `20 > 4`，所以是两段。尾段是 `uvwxyz`。

`lib/render-limits.test.mjs` 的常量测试加上：

```js
assert.equal(TOOL_PREVIEW_SCAN_OVERLAP, 512);
```

import 列表一并加上该常量。

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --experimental-strip-types --test lib/text-window.test.mjs lib/render-limits.test.mjs`

Expected: `scanWindows` 不存在，`TOOL_PREVIEW_SCAN_OVERLAP` 不存在。

- [ ] **Step 3: 实现窗口**

`lib/render-limits.ts`：

```ts
/**
 * Extra characters kept before a tail scan window so a path that crosses
 * the cut is still intact in one of the two slices.
 */
export const TOOL_PREVIEW_SCAN_OVERLAP = 512;
```

`lib/text-window.ts`：

```ts
/**
 * Slices used to search a long string without scanning the middle.
 * `tail: true` also returns the end of the string. When the head and the
 * tail meet or overlap, the whole string is returned once.
 */
export function scanWindows(
  text: string,
  limit: number,
  options?: { tail?: boolean; overlap?: number },
): string[] {
  if (limit <= 0 || text.length <= limit) return [text];
  const head = text.slice(0, limit);
  if (!options?.tail) return [head];
  const overlap = Math.max(0, options.overlap ?? 0);
  const tailStart = Math.max(0, text.length - limit - overlap);
  if (tailStart <= limit) return [text];
  return [head, text.slice(tailStart)];
}
```

- [ ] **Step 4: 模型按窗口收集路径**

`BuildToolCallContentModelOptions` 增加：

```ts
/** With `scanLimit` set, also scan the tail window. Used by always-open bash output. */
scanTail?: boolean;
/** Passed to the tail window. Ignored when `scanLimit` is omitted. */
scanOverlap?: number;
```

`buildToolCallContentModel` 解构这两个字段。删掉现在的 `scan()`。改为：

```ts
import { scanWindows } from "@/lib/text-window";
import { uniqueImagePaths } from "@/components/ToolResultPreview";
```

`uniqueImagePaths` 已经从该文件导入，不要重复导入。只追加 `scanWindows` 的 import。

```ts
const pieces = (value: string | null | undefined): string[] => {
  if (!value) return [];
  if (scanLimit == null) return [value];
  return scanWindows(value, scanLimit, { tail: scanTail, overlap: scanOverlap });
};
const inputImagePaths = uniqueImagePaths(
  pieces(inputText).flatMap((part) => extractLocalImagePreviewPaths(part, cwd)),
);
const resultImagePaths = uniqueImagePaths(
  pieces(displayResultText).flatMap((part) => extractLocalImagePreviewPaths(part, cwd)),
);
```

`collapsedPreviewPaths` 和其余返回字段不变。`scanLimit == null` 仍表示全文，折叠的普通工具调用行为不变。

- [ ] **Step 5: notebook 样式使用尾窗口**

`components/ToolCallPanel.tsx`：

```tsx
import { TOOL_PREVIEW_SCAN_CHARS, TOOL_PREVIEW_SCAN_OVERLAP } from "@/lib/render-limits";

const contentModel = useMemo(
  () => buildToolCallContentModel({
    input: tool.input,
    result,
    cwd,
    // Notebook bash output stays open, so a head-only limit would miss paths
    // at the end of a long log. Expanding a collapsible tool still scans all.
    scanLimit: notebookStyle || !expanded ? TOOL_PREVIEW_SCAN_CHARS : undefined,
    scanTail: notebookStyle,
    scanOverlap: TOOL_PREVIEW_SCAN_OVERLAP,
  }),
  [cwd, expanded, notebookStyle, result, tool.input],
);
```

- [ ] **Step 6: 测试通过**

Run: `node --experimental-strip-types --test lib/text-window.test.mjs lib/render-limits.test.mjs`

Expected: PASS。

---

### Task 5: memo 比较补上编辑回调是否存在

**Files:**
- Modify: `components/MessageView.tsx`（`areMessageViewPropsEqual`，约 833 行）

不新开测试。比较函数在客户端组件里，`npm test` 只加载 `lib/**/*.test.mjs`。这一行和旁边的 `!!a.onFork === !!b.onFork` 同一写法。当前列表始终传入该回调，所以现在不会画错；补上是为了和文件头注释一致。

- [ ] **Step 1: 加上存在性比较**

在 `areMessageViewPropsEqual` 的 return 表达式里，`!!a.onFork === !!b.onFork` 之前加：

```ts
&& !!a.onEditContent === !!b.onEditContent
```

不要比较函数身份。

---

### Task 6: 一起验证

- [ ] **Step 1: 相关单元测试**

Run:

```bash
node --experimental-strip-types --test \
  lib/branch-path.test.mjs \
  lib/project-tree.test.mjs \
  lib/render-limits.test.mjs \
  lib/text-window.test.mjs
```

Expected: 全部 PASS。

- [ ] **Step 2: 类型检查**

Run: `node_modules/.bin/tsc --noEmit`

Expected: 无错误。不要跑 `next build`。

- [ ] **Step 3: 不提交**

工作区里还有未完成的大会话改动。这次只改上面列出的文件，不 `git commit`。
