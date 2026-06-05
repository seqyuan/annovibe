# ProcessPanel v2 — Review 1

## 总体评价

v2 方案经过多轮完善，覆盖了核心设计、数据管线、风险兜底和边界行为，已经可以执行。以下 review 意见聚焦于**细节遗漏、实现陷阱、和可优化点**，不构成阻塞。

---

## 1. `toolResultsMap` 提升后，IIFE 内部需去重

文档已将 `toolResultsMap` 提升为组件级 `useMemo`，但 ChatWindow 渲染 IIFE 内仍有一份原地定义：

```tsx
// 原有 IIFE 内部
const toolResultsMap = new Map<string, ToolResultMessage>();
for (const msg of messages) { ... }
```

提升后应删除 IIFE 内的重复定义，统一使用组件级 `toolResultsMap`。否则存在两份相同 Map，浪费一次全量遍历。实现时注意同时清理 IIFE 内的 `import("../lib/types").ToolResultMessage` 类型引用，改用顶部 import。

---

## 2. shared helper 抽取的范围和 import 方向需要明确

文档提出将 `visibleToolResultText()`、`extractLocalImagePreviewPaths()`、`ImagePreviewGrid`、`LocalImagePathPreviewGrid` 从 `MessageView.tsx` 抽出到共享模块。

**遗漏细节**：
- 抽出后 `MessageView.tsx` 应从共享模块 import 这些函数/组件，而非保留本地副本。否则两份实现可能分化。
- `resolveLocalPreviewPath()`、`normalizeResolvedPath()`、`fileReadUrl()` 等辅助函数是 `extractLocalImagePreviewPaths()` 的依赖，也需要一起抽或保持为独立的可 import 函数。
- 共享模块建议命名为 `components/ToolResultPreview.tsx`（组件 + 工具函数放一起），而非两个文件。
- 若暂时不抽，`ProcessPanel` 可以在内部重新实现一个简化版 result preview，但会增加维护负担。

**建议**：实施顺序第 2 步"视复用范围先抽共享模块"应提前到第 1 步，因为它是后续所有步骤的依赖。

---

## 3. ProcessPanel icon 方案仍模糊

文档说"不引入新的 icon 依赖;继续使用内联 SVG 或本地小组件"，但没有说明 6 种工具类型的 icon 具体怎么提供。

**方案建议**：在 `ProcessPanel.tsx` 顶部定义一个小型 icon map，每个 icon 是内联 SVG 组件（10-12px），避免引入 phosphor-icons。

```tsx
const TOOL_ICONS: Record<string, React.ReactNode> = {
  terminal: <svg width="12" height="12" ...>...</svg>,
  edit: <svg width="12" height="12" ...>...</svg>,
  // ...
};
```

或者更简单的做法：用 Unicode 字符代替 icon（`┤` 终端、`✎` 编辑、`☰` 读取、`⌕` 搜索），避免画 SVG。第一版可以用字符占位，后续替换为 SVG。

---

## 4. v2.1 与 v2.2 的图片预览边界需收紧

文档说 v2.1 可能"只保留文本详情"，但风险 4 又指出"图片预览不能丢"。

**建议在 v2.1 明确承诺**：
- tool row 展开后 **必须** 显示 result images（至少用 `<img>` 直接渲染，不必做 grid 布局）。
- `extractLocalImagePreviewPaths()` 的本地路径预览可以留到 v2.2，text-only 在 v2.1 可接受。

这样既避免体验退化，又不阻塞 v2.1 交付。

---

## 5. 未知工具名称没有截断规则

Tool registry fallback 分支：

> | 其他 | toolName | 第一优先字段或 JSON 摘要 |

AnnoVibe 的 toolName 可能很长，尤其是 MCP 工具名（如 `mcp__brave-search__brave_web_search`）。不做截断会导致 tool row 溢出。

**建议**：fallback summary 统一截断到 60 字符 + `"..."`。

---

## 6. `streamingDurations` 与 block index 的耦合假设

分组 `useMemo` 中用 `streamingDurations.get(index)` 匹配 thinking block duration。这个依赖的前提是：**streaming 期间 blocks 数组的 index 稳定**（append-only）。

**需要确认**：pi 的 SSE streaming 行为是只追加 block 还是可能原地替换 block 内容。如果是 append-only，当前方案安全；如果会替换（比如 thinking block 内容从 "..." 变为完整文本），index 仍然稳定所以也 OK。只有 删除/插入非尾部 block 才会导致 index 偏移。

建议在实施前确认：在 `useAgentSession` 或 `session-reader.ts` 中，streaming message 的 content 数组是否仅尾部追加。

---

## 7. streaming 结束后 ProcessPanel 自动折叠的过渡

文档验收标准第 3 条已说明"streaming→历史消息的过渡是两个 React 实例切换"。但有一个视觉细节未提及：

**场景**：streaming 刚结束，`streamState.streamingMessage` 变为 null → streaming MessageView 卸载。同一 assistant 消息出现在 `messages` 数组中 → 新 MessageView 挂载。新旧实例无状态共享，所以历史实例的 ProcessPanel 默认折叠。

**过渡期间的视觉**：
- 流式版 ProcessPanel 消失 → 短暂空白（约一帧）→ 历史版 message 出现（ProcessPanel 折叠态）
- 如果用户刚展开某个 tool detail 看 result，展开状态会丢失

**建议**：无需特殊处理。文档已有说明是预期行为。如果未来需要平滑过渡，可以考虑用 `React.startTransition` 或 key 稳定策略，但不是 v2.1 范围。

---

## 8. 连续多条 assistant 消息时 ProcessPanel 的展开策略

文档说"历史消息默认折叠"，但如果一个 turn 内有 2 条连续的 assistant 消息（assistant → toolResult → assistant → toolResult），第二个 assistant 的 ProcessPanel 会在第一个折叠时也折叠。

**当前行为**：每条 assistant 消息独立拥有自己的 ProcessPanel 实例 + 独立展开状态。这符合"本条消息内"的语义，但可能让用户困惑：为什么继续往下看就都折叠了？

**建议**：v2.1 保持现状（独立折叠），验收标准已覆盖。如果反馈需要，可以在后续版本加一个"展开本 turn 全部过程"的按钮。

---

## 9. header 摘要的运行描述在 unknown 场景下的行为

文档示例：

```
[2] 2 tools · 2 unknown
```

当所有 tool 都是 unknown 状态（如 compaction 后），"running 描述"应显示什么？

**建议**：当没有 running tool 时，running 描述字段不渲染；有 running tool 时显示 shimmer 摘要。

---

## 10. CSS shimmer 动画与现有动画冲突检查

文档建议的 `.process-shimmer` 使用了 `-webkit-text-fill-color: transparent`，这会影响这些元素内的子元素渲染。

**建议**：shimmer 只在"running 描述"文本上使用，不要用在 count badge 或 summary text 上。如果项目已有 loading skeleton 的 CSS，应复用它的动画 keyframes。

---

## 总结

| # | 问题 | 严重度 | 动作 |
|---|---|---|---|
| 1 | IIFE 内 toolResultsMap 重复定义 | 🟡 实现 | 实现时删除重复 |
| 2 | shared helper 抽取范围不完整 | 🟡 文档 | 补充依赖函数列表 + 提前步骤顺序 |
| 3 | ProcessPanel icon 方案模糊 | 🟡 设计 | 明确用 Unicode 字符或内联 SVG map |
| 4 | v2.1/v2.2 图片预览边界 | 🟡 文档 | v2.1 承诺 result images 可见（去掉路径预览） |
| 5 | 长 toolName 截断 | 🟢 建议 | 加 60 字符截断规则 |
| 6 | block index 稳定性假设 | 🟡 确认 | 实施前确认 pi SSE 的 append-only 行为 |
| 7 | streaming→历史过渡视觉 | 🟢 已知 | 文档已说明，无需处理 |
| 8 | 连续 assistant 时独立折叠 | 🟢 已知 | 可后续增强，v2.1 不处理 |
| 9 | unknown 场景的 running 描述 | 🟡 文档 | 无 running 时不渲染 |
| 10 | CSS shimmer 冲突检查 | 🟢 建议 | 实现时检查复用 |

**结论**：v2 可以执行。3 个 🟡 文档项建议在开写第一行代码前更新到 `process-panel-design.md` 中；1 个 🟡 确认项（block index）建议快速验证；其余都是实现细节。
