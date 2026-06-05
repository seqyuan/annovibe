# 中间 Channel 过程折叠面板 v2

参考 CodePilot 的 `ToolActionsGroup`，在 AnnoVibe 中实现模型思考与工具探索过程的聚合折叠展示。

## 结论

可以实现，但应做成 **AnnoVibe 原生的前端聚合层**，不要照搬 CodePilot 的 SSE 数据流。

AnnoVibe 当前已具备实现核心体验所需的数据：

- assistant message 的 `content[]` 中有 `thinking` 和 `toolCall` block。
- `ChatWindow` 已把独立的 `toolResult` message 聚合成 `Map<toolCallId, ToolResultMessage>` 传给 `MessageView`。
- `MessageView` 已能计算 thinking duration 和 tool duration。
- streaming 时 `streamState.streamingMessage` 会持续更新 assistant block，可直接显示 running tool。

**当前明确可做的**：thinking/tool 的结构聚合 + 状态折叠面板。`assistant.content[]`、`toolResultsMap`、`thinkingDurationFromFile`、`toolCallDurations` 四条数据管线足以支撑核心体验。

**当前明确做不了的**：stdout 滚动输出、精确工具开始时间、permission/subagent 细粒度状态。这些依赖 CodePilot SSE 中的 `tool_output` 增量事件和更细粒度的工具状态机，AnnoVibe 数据流目前还不稳定支持，文档中已降级为 v2.3 后续增强。

## CodePilot 设计要点

CodePilot 的 `src/components/ai-elements/tool-actions-group.tsx` 做了几件关键事:

- `ToolActionsGroup` 将 thinking 和 tools 放入一个可折叠过程组。
- header 显示 count、running/completed 摘要、当前运行任务摘要和 caret。
- `ThinkingRow` 默认 streaming 展开、历史折叠,hover 时 brain icon 变 caret。
- `ToolActionRow` 通过工具注册表映射 icon、label、summary、detail。
- 连续 3 个以上 read/search/list 类工具会自动归并为 `ContextGroup`。
- running/success/error 使用 spinner/check/cross 状态点。
- streaming 时可把 `streamingToolOutput` 附在最后一个 running tool 上。

这些 UI 规则可以复用;数据接入方式需要改成 AnnoVibe 的 message/result 模型。

## 当前 AnnoVibe 架构评价

当前 `MessageView.tsx` 的 assistant 渲染路径是:

```txt
AssistantMessageView
  blocks = message.content
  BlockView(block)
    text      -> MarkdownRenderer / WidgetRenderer
    image     -> ImagePreviewGrid
    thinking  -> ThinkingBlock
    toolCall  -> ToolCallBlock + paired toolResult
```

可直接利用的能力:

- `ToolCallContent`: `{ type, toolCallId, toolName, input }`
- `ToolResultMessage`: `{ toolCallId, toolName?, content, isError?, details?, timestamp? }`
- `toolResults?: Map<string, ToolResultMessage>`
- `thinkingDurationFromFile`
- `toolCallDurations`
- `extractLocalImagePreviewPaths()` 与 image preview 逻辑
- 现有 `ToolCallBlock` / `ThinkingBlock` 可作为 fallback 或 detail 渲染参考

现有限制：

- `toolCallDurations` 以 assistant message timestamp 到 result timestamp 估算；同一 assistant message 内多个工具的开始时间无法精确区分。
- streaming 中的 `toolResults` 对 `streamState.streamingMessage` 当前没有传入（见下方补充修复）。在补齐前，streaming 面板只能从“toolCall 无 result”推断 running。
- 没有 CodePilot 的 `streamingToolOutput`，不能在 running bash/agent 行里稳定展示最后 5 行输出。
- `thinking` 可能有多个 block；当前类型支持多个，但实际 session 数据中 thinking block 通常只有 0 或 1 个，多 thinking 场景不影响方案。旧 UI 是逐 block 渲染，新方案是在同一个 ProcessPanel 中展示，不要把多个 thinking 文本强行拼接。
- assistant 文本和 toolCall block 的原始顺序可能混合；若把所有 process block 前置，会改变原展示顺序（见风险 1）。

**补充修复 — streaming message 缺失 toolResults**：

当前 `ChatWindow.tsx` 中 streaming 消息渲染未传入 `toolResults`：

```tsx
// ChatWindow.tsx:518 — 当前代码
<MessageView message={streamState.streamingMessage as AgentMessage} isStreaming ... />
```

这会导致 streaming 期间已经进入 `messages` 的 completed toolResult 无法匹配到 streaming assistant 的 toolCall，从而仍显示为 running spinner。

注意：这不是一行修复。当前 `toolResultsMap` 定义在历史消息 render IIFE 内，`streamState.streamingMessage` 的 `MessageView` 在作用域外拿不到它。推荐把 `toolResultsMap` 提到 `ChatWindow` 组件作用域，用 `useMemo` 从 `messages` 生成，然后同时传给历史消息和 streaming 消息。提升后必须删除 IIFE 内部原有的重复 `new Map()` 和全量遍历，只保留一个组件级 `toolResultsMap`。

```tsx
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentMessage, SessionInfo, SessionTreeNode, ToolResultMessage } from "@/lib/types";

const toolResultsMap = useMemo(() => {
  const map = new Map<string, ToolResultMessage>();
  for (const msg of messages) {
    if (msg.role === "toolResult") {
      const result = msg as ToolResultMessage;
      map.set(result.toolCallId, result);
    }
  }
  return map;
}, [messages]);
```

然后 streaming 渲染补传：

```tsx
<MessageView
  message={streamState.streamingMessage as AgentMessage}
  isStreaming
  toolResults={toolResultsMap}
  ...
/>
```

`toolResultsMap` 按 `toolCallId` 索引，streamingMessage 中的 toolCall block 已有 `toolCallId`，匹配无需额外逻辑。

实施注意：

- 顶部 type import 增加 `ToolResultMessage`。
- IIFE 内部删除 `const toolResultsMap = new Map...`。
- IIFE 内部原有 `import("@/lib/types").ToolResultMessage` 类型引用也应改为顶部 import。

## v2 设计目标

在当前架构下,目标是做一个 **ProcessPanel**:

```txt
[User message]
  ↓
┌─ ProcessPanel ─────────────────────────────┐
│ [4] 1 running · 2 completed · 1 thought  ▶ │
│   Thinking: Plan file changes              │
│   Read README.md                       ✓   │
│   Gathered context (4)                 ✓   │
│   Edit SessionSidebar.tsx              ⟳   │
└────────────────────────────────────────────┘
  ↓
[Assistant text/image/widget response]
```

原则:

- 聚合 `thinking` + `toolCall`,减少历史对话噪音。
- 保留 assistant 文本、图片、widget 的现有渲染能力。
- 保留工具详情展开能力,但默认只显示紧凑行。
- 不改后端、不改 session file 格式、不改 API。
- 不引入新的 icon 依赖;继续使用内联 SVG 或本地小组件。

## 推荐实现范围

### v2.1 必做

新建 `components/ProcessPanel.tsx`:

```ts
interface ProcessPanelProps {
  tools: ToolCallContent[];
  results?: Map<string, ToolResultMessage>;
  durations?: Map<string, number>;
  thinkingBlocks?: Array<{ content: string; duration?: number }>;
  isStreaming?: boolean;
  cwd?: string;
}
```

在 `AssistantMessageView` 中把 blocks 分组:

```txt
processBlocks: thinking + toolCall
visibleBlocks: text + image
```

渲染顺序:

```tsx
{processBlocks.length > 0 && <ProcessPanel ... />}
{visibleBlocks.map((block) => <BlockView ... />)}
```

折叠策略:

- `isStreaming === true` 或存在 running tool:默认展开。
- 历史消息:默认折叠。
- 用户手动 toggle 后,本条消息内尊重用户选择。
- 不需要跨 session/localStorage 持久化,避免状态污染。

状态推断:

- success: 有 result 且 `!result.isError`
- error: 有 result 且 `result.isError`
- running: 无 result 且 `isStreaming === true`
- unknown: 无 result 且 `isStreaming !== true`，通常是历史消息被 compaction 或异常缺失 paired result

header 摘要：

- count badge: 总 process item 数，旁边摘要显示 tool/thought 构成。
- 状态摘要：running count + completed count（有 result 且非 error）+ failed count（error）+ unknown count（仅非零时显示）
- running 描述 = 最后一个 running tool 的 summary（带 shimmer）；没有 running tool 时不渲染该字段，unknown 不占用 running 描述位置。

示例：

```
[4] 3 tools · 1 thought · 1 running · 2 completed
[4] 4 tools · 2 running · 1 completed · 1 failed
[1] 1 thought
[2] 2 tools · 2 unknown
```

### v2.1 同步纳入

下面这些不是后续增强，而是 v2.1 落地时应一起完成的边界条件。否则 ProcessPanel 会比现有 `ToolCallBlock` 更容易溢出或丢失结果信息。

工具行:

| Pattern | Label | Summary |
|---|---|---|
| `bash`, `execute`, `run`, `shell`, `exec_command`, `execute_command` | Shell | `input.command` / `input.cmd` |
| `read`, `readfile`, `read_file` | Read | `input.file_path` / `input.path` |
| `write`, `edit`, `write_file`, `create_file`, `notebook_edit` | Edit | 文件名 |
| `search`, `grep`, `glob`, `find`, `find_files`, `websearch` | Search | `pattern/query/glob` |
| `subagent`, `agent` | Agent | `agent/name + prompt` |
| 其他 | toolName | 第一优先字段或 JSON 摘要，统一截断到 60 字符 |

工具名和摘要都必须有溢出保护：

- `toolName` 原文放在 `title`。
- 行内显示截断，最大 60 字符或用 CSS `textOverflow: "ellipsis"`。
- MCP 风格长名称（如 `mcp__brave-search__brave_web_search`）不允许撑开行宽。

icon 方案：

- v2.1 使用 `ProcessPanel.tsx` 内部的小型内联 SVG icon map，不新增依赖。
- 每个 icon 尺寸 12-14px，使用 `currentColor`，保持 AnnoVibe 当前 inline SVG 风格。
- icon keys 建议：`terminal` / `edit` / `read` / `search` / `agent` / `tool` / `thinking` / `success` / `error` / `running` / `unknown`。
- 若实现时间紧，可先用文字 glyph 占位，但最终提交前应使用 SVG，避免跨平台字体差异。

详情展开:

- 每个 tool row 可以局部展开。
- 展开后显示 input JSON。
- 有 result 时显示 result text 和 result image。
- result text 沿用现有 `visibleToolResultText()`,避免图片路径噪音重复。
- v2.1 必须保证 result images 可见：tool row 展开后至少直接渲染 result 中的 `ImageContent`；可以暂不做本地路径预览。
- 本地图片路径预览（`extractLocalImagePreviewPaths()` + grid）不属于 v2.1 硬要求，可以放到 v2.2。
- 如果 `ProcessPanel.tsx` 需要复用 result/image 逻辑，不要从 `MessageView.tsx` 反向 import 私有函数。推荐先抽到 `components/ToolResultPreview.tsx`，由 `MessageView` 和 `ProcessPanel` 共同引用。
- 抽出时应连同依赖一起迁移，至少包括：`visibleToolResultText()`、`imageContentSrc()`、`ImagePreviewGrid`。若做本地路径预览，还要迁移 `fileReadUrl()`、`normalizeResolvedPath()`、`resolveLocalPreviewPath()`、`extractLocalImagePreviewPaths()`、`uniqueImagePaths()`、`LocalImagePathPreviewGrid`。
- 抽出后 `MessageView.tsx` 应从共享模块 import，不保留本地副本，避免两份实现分化。

### v2.2 应做

ContextGroup:

- 连续 3 个以上 context tool 自动聚合。
- context tool 集合:`read/read_file/readfile/search/grep/glob/find/find_files/ls/list/list_files`
- 聚合行显示 `Gathering context (N)` 或 `Gathered context (N)`。
- 子展开时显示每个工具行。
- streaming 时也可以聚合,但更稳妥的第一版是"已完成或历史消息聚合;running 时仍逐行显示",避免工具流中列表跳动。

本地图片路径预览:

- 在 `ToolResultPreview.tsx` 中迁移并复用 `extractLocalImagePreviewPaths()` 相关 helper。
- tool row 展开后补齐本地路径图片 grid，和现有 `ToolCallBlock` 的展示能力对齐。

### v2.3 后续增强

需要额外事件或状态支持,不建议 v2.1 承诺:

- running bash/agent 的 stdout/stderr rolling window。
- 精确的每个工具开始时间。
- permission approval 子状态。
- subagent progress line 解析。
- 跨会话持久化某条消息的展开状态。

## MessageView 接入方案

### 1. 分组逻辑

建议保留原始 block 顺序中的 text/image 顺序,但把 process 统一放在文本响应前。这和 CodePilot 一致,也符合"中间 channel"的目标。

`thinking` duration 通过 `streamingDurations.get(index)` 关联 block index。这个方案依赖 streaming content 数组的 index 稳定：允许尾部追加 block，也允许原地更新现有 block 内容；不允许在非尾部插入/删除 block。实施前应用一段带 thinking + tool 的真实流式会话快速确认 `useAgentSession` 收到的 `message_update.message.content` 是否满足这个约束。若不满足，应改用 block 自身的稳定 key（thinking 用 `thinking` block 首次出现顺序，tool 用 `toolCallId`）。

```ts
const processData = useMemo(() => {
  const tools: ToolCallContent[] = [];
  const thinkingBlocks: Array<{ content: string; duration?: number }> = [];
  const visibleBlocks: AssistantContentBlock[] = [];

  for (const [index, block] of blocks.entries()) {
    if (block.type === "thinking") {
      thinkingBlocks.push({
        content: block.thinking,
        duration: streamingDurations.get(index) ?? thinkingDurationFromFile,
      });
    } else if (block.type === "toolCall") {
      tools.push(block);
    } else {
      visibleBlocks.push(block);
    }
  }

  return { tools, thinkingBlocks, visibleBlocks };
}, [blocks, streamingDurations, thinkingDurationFromFile]);
```

### 2. 渲染替换

```tsx
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
  {(processData.tools.length > 0 || processData.thinkingBlocks.length > 0) && (
    <ProcessPanel
      tools={processData.tools}
      results={toolResults}
      durations={toolCallDurations}
      thinkingBlocks={processData.thinkingBlocks}
      isStreaming={isStreaming}
      cwd={cwd}
    />
  )}

  {processData.visibleBlocks.map((block, i) => (
    <BlockView
      key={i}
      block={block}
      toolResults={toolResults}
      isStreaming={isStreaming}
      onSendMessage={onSendMessage}
      renderVisualCodeBlocks={renderVisualCodeBlocks}
      cwd={cwd}
    />
  ))}
</div>
```

`BlockView` 可以继续支持 `thinking/toolCall`,作为 fallback。正常路径下不会再传入这两类 block。

## ProcessPanel 内部结构

```txt
ProcessPanel
  ProcessHeader
    CountBadge
    SummaryText
    RunningDescription
    Caret
  ExpandedBody
    ThinkingRow[]
    Segment[]
      ContextGroup
      ToolActionRow
        ToolActionDetail
```

状态和 UI 细节:

- 外层不要做大卡片;使用轻量边线或左侧竖线,避免中间内容过重。
- header 高度 28-32px,字体 11-12px。
- row 高度 28px 左右。
- status 使用 SVG spinner/check/cross,不新增依赖。
- running summary 可用 CSS shimmer,但如果项目已有相近动画,应复用。shimmer 只应用在 running 描述文本上，不应用在 count badge、summary text 或包含子元素的容器上。
- expanded body 用 `max-height`/opacity CSS transition 即可,不必引入 `motion`。

## CSS 建议

可以添加到 `app/globals.css`:

```css
@keyframes process-shimmer {
  0% { background-position: -200% 0; }
  100% { background-position: 200% 0; }
}

.process-shimmer {
  background: linear-gradient(
    90deg,
    var(--text-dim) 0%,
    var(--text-muted) 50%,
    var(--text-dim) 100%
  );
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: process-shimmer 1.5s infinite;
}

@keyframes process-spin {
  to { transform: rotate(360deg); }
}
```

如果只用 SVG 自带 `animateTransform`,也可以不改 CSS。

## 风险与取舍

### 1. 文本顺序改变

如果未来出现 "text -> toolCall -> text" 的 assistant content,v2 会把所有 process 内容提前到文本之前。当前产品目标就是"中间 channel 夹在 user 和 assistant 文本之间",这个取舍是合理的。

若要严格保序,可改为按连续 process block 分段,但 UI 会更分散,不建议第一版做。

### 2. running 数可能偏保守

历史消息中如果 toolResult 丢失或被 compaction 裁掉，工具会被显示为 running。加兜底：

- 非 streaming 历史消息中，缺失 result 显示为 `unknown`，不显示 spinner。
- streaming 消息中，缺失 result 才显示 running。
- compaction 后的消息中 toolResult 缺失 → `unknown`，避免误导。

状态枚举：

```ts
type ToolStatus = "running" | "success" | "error" | "unknown";
```

### 3. tool duration 不精确

当前 duration 是粗略估算,但比没有好。UI 上不要写成精确执行时间,可显示 `~3s`。

### 4. 图片预览不能丢

现有 `ToolCallBlock` 在折叠状态也会显示 resultImages / path previews。ProcessPanel 如果第一版不支持图片详情,会导致体验退化。建议至少做到:

- collapsed process panel 不额外展示图片。
- tool row 展开后展示 result images。
- assistant 文本里的图片路径预览保持原样。

## 改动文件清单

| 文件 | 操作 | 说明 |
|---|---|---|
| `components/ToolResultPreview.tsx` | 建议新建 | 抽出 result text 过滤、基础 image result 预览；如做本地路径预览，则一并迁移路径解析 helper |
| `components/ProcessPanel.tsx` | 新建 | 聚合面板、工具行、thinking 行、context group |
| `components/MessageView.tsx` | 修改 | 分组 assistant blocks，接入 ProcessPanel |
| `components/ChatWindow.tsx` | 修改 | 将 `toolResultsMap` 提升到组件作用域，删除 IIFE 内重复定义，并补传给 streaming `MessageView` |
| `app/globals.css` | 可选修改 | shimmer/spinner 动画 |

不需要改：

- `lib/types.ts`
- `lib/session-reader.ts`
- `lib/normalize.ts`
- `app/api/*`
- `useAgentSession`

## 实施顺序

1. 快速验证 streaming `message_update.message.content` 的 block index 是否稳定；若不稳定，先调整 duration key 方案。
2. 抽出 `components/ToolResultPreview.tsx`，让 `MessageView.tsx` 改为 import 共享 result/image preview 逻辑，不保留本地副本。
3. 将 `ChatWindow.tsx` 的 `toolResultsMap` 提升到组件作用域，删除 IIFE 内重复定义，并传给历史和 streaming `MessageView`。
4. 新建 `ProcessPanel.tsx`，先支持 thinking + tool row + status + header 折叠。
5. 在 `MessageView.tsx` 做分组接入，保留原 `BlockView` fallback。
6. 补齐 tool summary registry、inline SVG icon map、toolName/summary 截断规则。
7. 加 result detail 展开；v2.1 至少展示 result text 和 result images，本地路径预览可后续补。
8. 加 ContextGroup 聚合。
9. 做 streaming / history 默认展开策略。
10. 跑 `node_modules/.bin/tsc --noEmit` 和 `npm run lint`。

## 验收标准

- 有 thinking 或 toolCall 的 assistant 消息只出现一个 ProcessPanel，不再出现多个独立 thinking/tool card。
- streaming 期间 ProcessPanel 自动展开，running tool 显示 spinner，已完成的 tool 显示 success/error（依赖 ChatWindow 补传 toolResults）。
- streaming 结束后 ProcessPanel 自动折叠（用户手动 toggle 过的除外）。注意 streaming→历史消息的过渡是两个 React 实例切换，用户 toggle 不跨实例持久化（预期行为）。
- 历史消息默认折叠，手动展开后能看到 thinking 和工具列表。
- compaction 后缺失 toolResult 的条目显示 `unknown` 而非 running。
- 全部 tool 都是 `unknown` 时不显示 running 描述。
- tool result 成功/失败状态正确。
- tool row 展开可看到 input 和 result，result 中的图片预览复用现有逻辑。
- 长 MCP/toolName 和长 summary 不撑开行宽，行内截断且 title 保留完整值。
- 连续 3 个以上 read/search/list 类工具能聚合为 ContextGroup。
- assistant 正文、图片、widget、report update 占位保持原行为。
- 没有后端/session 格式变更。
