# 生成式 UI 升级方案

> 当前版本说明：本文件已根据 [`docs/archive/generative-ui-upgrade-plan_review1.md`](./archive/generative-ui-upgrade-plan_review1.md) 的修订意见和当前代码实现收敛为“实施版口径”。
>
> 不再保留已被否决的草图实现，尤其是：
> - `Streamdown` “完全替换” `react-markdown`
> - `serverExternalPackages: ["shiki"]` 的预设前提
> - 将组合式组件重构绑定到 `Phase 3` 之后

相关审计与回归证据见 [`docs/generative-ui-upgrade-audit.md`](./generative-ui-upgrade-audit.md)。

---

## 总览

```
Phase 1 (低风险 UI)         Phase 2 (渲染能力)         Phase 3 (Hybrid 迁移)
─────────────────────      ─────────────────────      ─────────────────────
1. Shimmer 拆分             4. Shiki 渐进高亮          7. Streamdown Hybrid 接入
2. 代码/输出正文折叠         5. Terminal ANSI 渲染
3. 双复制按钮               6. 工具状态徽章

Refactor Track（独立持续推进）
────────────────────────────
8. 组合式 API / 组件拆分
```

当前约束：

- 不引入消息分支系统 (`MessageBranch`)。
- 不运行 `next build`；开发与验证基于 `npm run dev`。
- 主验证命令固定为：

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm run smoke:generative-ui
```

---

## 当前状态

- `Phase 1`：已实现。
- `Phase 2`：已实现。
- `Phase 3`：已按 review1 修订后的 Hybrid 路线实现。
- `Refactor Track`：核心拆分已实现，并已扩展到消息壳层、文件 viewer 壳层、文档 viewer 共享 surface；后续工作以继续收敛剩余局部自定义 UI 为主。

---

## Phase 1 — 低风险 UI

### 1.1 Shimmer 拆分

目标已经按 review1 修正为两类组件，而不是单一 `<Shimmer>`：

- `TextShimmer`
  - 用于 `Thinking`、运行中工具标题等文本状态
- `SurfaceShimmer`
  - 用于 widget / 占位骨架类 surface

当前实现要求：

- 支持 `prefers-reduced-motion`
- smoke 可强制 reduced motion 覆盖
- 非 CDN widget 不显示 widget shimmer
- 完成态不保留 shimmer

核心文件：

- `components/Shimmer.tsx`
- `components/ThinkingPanel.tsx`
- `components/StatusDisclosureHeader.tsx`
- `components/MessageViewBlocks.tsx`
- `app/globals.css`

验收基线：

- running tool 标题有文本 shimmer
- thinking 标题有文本 shimmer
- widget loading 有 surface shimmer
- reduced motion 下 shimmer 退化为静态显示

### 1.2 代码/输出正文折叠

目标已经按 review1 修正为“只折叠 body，不包 header”。

统一策略：

- 超过 `20` 行才折叠
- 默认显示前 `10` 行
- 折叠态带渐变遮罩
- 按钮带 `aria-expanded`
- Markdown code、terminal output、tool result 复用同一套正文折叠逻辑

当前实现边界：

- 使用 `CollapsibleCodeBody`
- header 与复制按钮不参与折叠
- 行数计算统一处理 `CRLF`

核心文件：

- `components/CollapsibleCodeBody.tsx`
- `components/CodeBlock.tsx`
- `components/MarkdownCodeBlock.tsx`
- `components/TerminalOutput.tsx`
- `components/ToolResultPreview.tsx`

### 1.3 双复制按钮

Markdown 代码块头部提供两个独立按钮：

- `Copy`
  - 复制纯代码
- `Markdown`
  - 复制完整 fenced block

当前实现要求：

- 两按钮状态独立
- `language` 为空时输出空语言 fence，而不是 `undefined`
- 若代码中包含三反引号，自动提升 fence 长度
- 纯代码复制保持原始内容，不额外包 fence

核心文件：

- `components/MarkdownCodeBlock.tsx`
- `lib/clipboard.ts`

---

## Phase 2 — 渲染能力

依赖：

```bash
npm install shiki ansi-to-react
```

兼容原则：

- 保留 `react-syntax-highlighter`，不影响其他现有链路
- 本次改造聚焦生成式 UI 渲染链路

### 2.0 前置数据流修复

工具状态徽章落地前，先修正 `toolResultsMap` 数据流：

- `ChatWindow` 在组件级 `useMemo` 构建 `toolResultsMap`
- 历史消息与 streaming message 共用同一份映射
- 避免 streaming 期间工具状态长期卡在 `running`

核心文件：

- `components/ChatWindow.tsx`

### 2.1 Shiki 渐进高亮

当前不是一次性同步高亮，而是渐进式：

1. 先显示 raw/plain text
2. 异步触发 Shiki 高亮
3. 命中缓存时直接使用缓存结果

已采纳的 review1 修正：

- `LRUMap` 为真 LRU，而不是 FIFO
- theme 参与缓存 key
- 使用 `useTheme()` / 暗亮模式切换重新高亮
- `fontStyle` bit flags 映射为 CSS 样式
- streaming 期间跳过 Shiki，代码块保持 raw
- 未知语言保持 raw/plain fallback
- 通过动态 `import("shiki")` 加载，不依赖 `serverExternalPackages`

当前范围：

- Markdown 代码块使用 Shiki
- File viewer 不以“统一高亮器”作为本阶段前提

核心文件：

- `lib/lru-map.ts`
- `lib/shiki-highlighter.ts`
- `components/ShikiCodeBlock.tsx`
- `components/MarkdownCodeBlock.tsx`
- `components/MarkdownRenderer.tsx`

### 2.2 Terminal ANSI 渲染

目标已经按 review1 修正为独立 `TerminalOutput` 组件，而不是在 `ToolResultPreview` 内零散分支。

当前要求：

- 检测 ANSI 转义码后切换到 ANSI 渲染
- 保留 `white-space: pre-wrap`
- 保留长输出折叠能力
- 非 ANSI 文本仍走普通文本路径

核心文件：

- `lib/ansi-detector.ts`
- `components/TerminalOutput.tsx`
- `components/ToolResultPreview.tsx`
- `components/ToolCallContent.tsx`

### 2.3 工具状态徽章

状态枚举采用：

```ts
type ToolStatus = "running" | "success" | "error" | "unknown";
```

判定原则：

- `result?.isError` => `error`
- 有 `result` 且非 error => `success`
- 无 `result` 且仍在 streaming => `running`
- 其余历史缺失态 => `unknown`

当前要求：

- `ProcessPanel` 和消息内联 tool call 使用同一套状态定义
- streaming 与历史消息行为一致
- 徽章文案保持英文

核心文件：

- `components/ToolStatusBadge.tsx`
- `components/ProcessPanel.tsx`
- `components/ProcessPanelParts.tsx`
- `components/MessageViewBlocks.tsx`
- `components/ChatWindow.tsx`

---

## Phase 3 — Streamdown Hybrid 迁移

依赖：

```bash
npm install streamdown @streamdown/cjk @streamdown/math @streamdown/mermaid
```

### 3.1 Hybrid，而不是完全替换

本阶段目标已按 review1 修订，不再追求“`Streamdown` 完全替换 `react-markdown`”。

当前落地策略：

- 普通 assistant 文本路径可走 `renderer="streamdown"`
- 以下路径继续保留 `react-markdown` 或现有自定义渲染链路：
  - `baseFilePath`
  - `enableImageGallery`
  - 本地 Markdown 链接
  - 本地图片路径解析
  - `show-widget`
  - `report-gallery`
  - `analysis-report-update`
  - visual HTML/SVG code block

当前能力目标：

- 流式普通 Markdown 改善增量渲染体验
- 保留 CJK、math、mermaid
- streaming 期间代码块保持 raw，结束后再进入高亮链路
- 不破坏 AnnoVibe 现有特化能力

核心文件：

- `components/MarkdownRenderer.tsx`
- `lib/streamdown-shiki-plugin.ts`
- `components/MessageViewBlocks.tsx`

---

## Refactor Track — 组合式 API / 组件拆分

这一轨道独立于 `Phase 3`，从 `Phase 2` 后即可推进，不依赖 Streamdown 全量落地。

当前已拆分的核心组件：

- `CodeBlock`
- `MessageViewParts`
- `ThinkingPanel`
- `ToolCallPanel`
- `ProcessPanelParts`
- `FileViewerParts`
- `TextFileViewer`
- `MessageViewBlocks`
- `DocumentSurface`
- `DocumentOutline`
- `DocumentCanvas`

当前要求：

- 组件可独立使用
- Props 类型可导出
- 保持原有消息视图、文件视图、工具视图行为不回归

说明：

- 当前已落实的 compound surface 覆盖包括：
  - message shell：`UserMessageRoot` / `AssistantMessageRoot` / `CustomMessageCard` / `MessageFooter`
  - process shell：`ProcessPanelRoot` / `ProcessPanelContent` / `ProcessPanelSummary`
  - file viewer shell：`FileViewerRoot` / `FileViewerBody` / `FileStatusBar` / `SegmentedToggle`
  - document viewer shell：`DocumentSurface` / `DocumentOutline` / `DocumentCanvas`
- 文档 viewer 当前已经统一：
  - toolbar / status bar
  - loading / error empty state
  - xlsx sheet toggle
  - pptx outline grid
  - pdf/docx/pptx 主内容承载层
- 当前 smoke 已直接覆盖：
  - `compound_components_independent`
  - `custom_message_compound_surface`
  - document surface 的 shared status bar / toolbar button / segmented toggle / outline / canvas
- 这条轨道仍可继续扩大，但当前核心目标已满足；后续重点应放在识别剩余独立表面并继续收口，而不是重写主链路。

---

## 风险与约束

1. `Shiki` 首次高亮存在异步成本，因此必须保留 raw 首帧。
2. `Streamdown` 只在适合的普通 Markdown 路径灰度使用，不能吞掉本地文件/图片/widget/report 等特化能力。
3. 不将 `serverExternalPackages: ["shiki"]` 视为前提；当前实现已通过动态 import 规避这一假设。
4. 不删除现有高亮相关依赖，避免扩大回归面。
5. 每次收口都以 `tsc`、`lint`、`smoke` 三项通过为准。

---

## 验收口径

本文件的验收以 [`docs/generative-ui-upgrade-audit.md`](./generative-ui-upgrade-audit.md) 为准，重点看三类证据：

- 代码落点是否存在
- smoke 是否直接覆盖主行为
- review1 提出的修正项是否已进入真实实现，而不是只停留在计划文字

当前结论：上述范围已经完成，后续工作属于扩展和持续重构，而不是主目标缺口。
