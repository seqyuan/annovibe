# Generative UI Upgrade Audit

基于以下设计文档的当前落实审计：

- [`docs/generative-ui-upgrade-plan.md`](./generative-ui-upgrade-plan.md)
- [`docs/archive/generative-ui-upgrade-plan_review1.md`](./archive/generative-ui-upgrade-plan_review1.md)

审计时间基准：当前工作树与本地回归结果。

验证命令：

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm run smoke:generative-ui
```

当前结论：

- `Phase 1`：已落实，且有主链路 smoke 证据。
- `Phase 2`：已落实，且 review1 提出的关键修正项已覆盖。
- `Phase 3`：按 review1 修订后的 Hybrid 灰度路线已落实，不是“完全替换 react-markdown”。
- `Refactor Track`：核心拆分已落实，并已扩展到消息壳层、文件 viewer 壳层、文档 viewer 的共享 shell / toolbar / toggle / outline / canvas surface。当前不再是“只完成基础拆分”的状态。
- 设计文档口径现已与实现对齐，不再存在“原计划仍指向旧目标”这一审计歧义。

---

## 状态说明

- `Done / Strong`: 已实现，且有直接验证证据。
- `Done / Medium`: 已实现，但证据仍偏间接。
- `Open`: 仍未完成，或证据不足以证明完成。

---

## Phase 1

### 1.1 Shimmer 通用组件

状态：`Done / Strong`

实现：

- [`components/Shimmer.tsx`](../components/Shimmer.tsx)
- [`components/MessageViewBlocks.tsx`](../components/MessageViewBlocks.tsx)
- [`components/StatusDisclosureHeader.tsx`](../components/StatusDisclosureHeader.tsx)
- [`components/ThinkingPanel.tsx`](../components/ThinkingPanel.tsx)
- [`app/globals.css`](../app/globals.css)

证据：

- `shimmer_running_title`
- `shimmer_thinking_title`
- `shimmer_widget_surface`
- `shimmer_done_title_cleared`
- `non_cdn_widget_has_no_shimmer`
- `reduced_motion_disables_shimmer`

说明：

- 已按 review1 拆分为 `TextShimmer` 和 `SurfaceShimmer`。
- reduced motion 退化行为已有 smoke 直接验证。

### 1.2 代码块折叠

状态：`Done / Strong`

实现：

- [`components/CollapsibleCodeBody.tsx`](../components/CollapsibleCodeBody.tsx)
- [`components/CodeBlock.tsx`](../components/CodeBlock.tsx)
- [`components/MarkdownCodeBlock.tsx`](../components/MarkdownCodeBlock.tsx)
- [`components/TerminalOutput.tsx`](../components/TerminalOutput.tsx)
- [`components/ToolResultPreview.tsx`](../components/ToolResultPreview.tsx)

证据：

- `long_code_expand_works`
- `long_code_toggle_count`
- `short_code_not_collapsed`
- `terminal_expand_button`
- `tool_result_expand_button`

说明：

- 已按 review1 改为只折叠 body，不包 header。
- 同一套折叠逻辑已复用到 Markdown code 与 terminal/tool result。

### 1.3 代码块双复制按钮

状态：`Done / Strong`

实现：

- [`components/MarkdownCodeBlock.tsx`](../components/MarkdownCodeBlock.tsx)
- [`lib/clipboard.ts`](../lib/clipboard.ts)

证据：

- `copy_buttons_independent`
- `markdown_copy_has_fence`
- `plain_copy_has_no_fence`
- `markdown_copy_promotes_fence`
- `plain_copy_preserves_backticks`
- `markdown_copy_no_language`
- `plain_copy_no_language`

说明：

- 已覆盖 review1 提到的空语言/反引号边界。

---

## Phase 2

### 2.1 Shiki 替代 Prism 做 Markdown 代码高亮

状态：`Done / Strong`

实现：

- [`lib/lru-map.ts`](../lib/lru-map.ts)
- [`lib/shiki-highlighter.ts`](../lib/shiki-highlighter.ts)
- [`components/ShikiCodeBlock.tsx`](../components/ShikiCodeBlock.tsx)
- [`components/MarkdownCodeBlock.tsx`](../components/MarkdownCodeBlock.tsx)
- [`components/MarkdownRenderer.tsx`](../components/MarkdownRenderer.tsx)
- 依赖：[`package.json`](../package.json)

证据：

- `has_shiki_highlighting`
- `shiki_cache_hit`
- `shiki_async_progressive`
- `shiki_unknown_language_fallback`
- `shiki_theme_toggle_retains_highlight`
- `no_shiki_wasm_console_error`

review1 关键修正核对：

- 真 LRU：已落实。
- theme 参与缓存和切换：已落实。
- `fontStyle` bit flags 映射：已落实。
- unknown language raw fallback：已落实。
- streaming 期间跳过 Shiki：已落实，见 `streamdown_streaming_code_raw`。

### 2.2 Terminal ANSI 渲染

状态：`Done / Strong`

实现：

- [`lib/ansi-detector.ts`](../lib/ansi-detector.ts)
- [`components/TerminalOutput.tsx`](../components/TerminalOutput.tsx)
- [`components/ToolResultPreview.tsx`](../components/ToolResultPreview.tsx)
- [`components/ToolCallContent.tsx`](../components/ToolCallContent.tsx)
- 依赖：[`package.json`](../package.json)

证据：

- `ansi_pass_visible`
- `terminal_expand_button`
- `tool_result_expand_button`

说明：

- whitespace 保留、折叠复用、非 ANSI 文本不受影响都已进主链路。

### 2.3 工具状态徽章

状态：`Done / Strong`

实现：

- [`components/ToolStatusBadge.tsx`](../components/ToolStatusBadge.tsx)
- [`components/ProcessPanel.tsx`](../components/ProcessPanel.tsx)
- [`components/ProcessPanelParts.tsx`](../components/ProcessPanelParts.tsx)
- [`components/MessageViewBlocks.tsx`](../components/MessageViewBlocks.tsx)
- [`components/ChatWindow.tsx`](../components/ChatWindow.tsx)

证据：

- `has_running_badge`
- `has_done_badge`
- `has_error_badge`
- `message_view_integrated`

review1 关键修正核对：

- `toolResultsMap` 已提升到 `ChatWindow` 组件级 `useMemo`。
- streaming message 与历史消息共用同一份 `toolResultsMap`。
- `unknown` 状态已存在。

---

## Phase 3

### 3.1 Streamdown 灰度迁移

状态：`Done / Strong`，以 review1 修订后的 Hybrid 路线为准

实现：

- [`components/MarkdownRenderer.tsx`](../components/MarkdownRenderer.tsx)
- [`lib/streamdown-shiki-plugin.ts`](../lib/streamdown-shiki-plugin.ts)
- [`components/MessageViewBlocks.tsx`](../components/MessageViewBlocks.tsx)
- 依赖：[`package.json`](../package.json)

当前落地方式：

- 普通 assistant 文本走 `renderer="streamdown"`。
- `baseFilePath` / `enableImageGallery` 等路径保留 `react-markdown`。
- `show-widget` / `report-gallery` / `analysis-report-update` / 本地链接 / 本地图片 / visual code block 都保留。

证据：

- `has_mermaid_svg`
- `has_math_rendering`
- `streamdown_streaming_code_raw`
- `message_view_visual_code_widget`
- `svg_visual_code_widget`
- `report_update_placeholder`
- `local_markdown_link_opens_file`
- `local_image_gallery_resolves_api_paths`
- `local_preview_paths_render_images`
- `cjk_link_boundary_preserved`

说明：

- 当前实现是 review1 建议的 Hybrid 模式，不应再按原文理解为“完全替换 react-markdown”。

### 3.2 组合式 API 渐进重构

状态：`Done / Strong`

实现：

- [`components/CodeBlock.tsx`](../components/CodeBlock.tsx)
- [`components/MessageViewParts.tsx`](../components/MessageViewParts.tsx)
- [`components/ThinkingPanel.tsx`](../components/ThinkingPanel.tsx)
- [`components/ToolCallPanel.tsx`](../components/ToolCallPanel.tsx)
- [`components/ProcessPanelParts.tsx`](../components/ProcessPanelParts.tsx)
- [`components/FileViewerParts.tsx`](../components/FileViewerParts.tsx)
- [`components/TextFileViewer.tsx`](../components/TextFileViewer.tsx)
- [`components/MessageViewBlocks.tsx`](../components/MessageViewBlocks.tsx)
- [`components/viewers/DocumentSurface.tsx`](../components/viewers/DocumentSurface.tsx)
- [`components/viewers/DocumentOutline.tsx`](../components/viewers/DocumentOutline.tsx)
- [`components/viewers/DocumentCanvas.tsx`](../components/viewers/DocumentCanvas.tsx)
- [`components/viewers/PdfViewer.tsx`](../components/viewers/PdfViewer.tsx)
- [`components/viewers/DocxViewer.tsx`](../components/viewers/DocxViewer.tsx)
- [`components/viewers/XlsxViewer.tsx`](../components/viewers/XlsxViewer.tsx)
- [`components/viewers/PptxViewer.tsx`](../components/viewers/PptxViewer.tsx)

证据：

- 组件文件拆分已存在。
- Props 类型已导出：
  - `CodeBlockProps`
  - `ToolCallProps`
  - `ThinkingProps`
  - `ProcessPanelProps`
- `message_view_integrated`
- `custom_message_compound_surface`
- `file_viewer_preview_integrated`
- `file_viewer_raw_integrated`
- `compound_components_independent`

说明：

- 当前已有直接 smoke 证明 `CodeBlock`、`Thinking`、`ToolCall` 可在脱离消息容器时独立工作。
- `MessageView` 已收敛到共享 message shell parts，自定义消息也已复用同一层 footer / timestamp / custom card surface。
- 文档类 viewer 已进一步复用共享 `DocumentSurface`、`DocumentOutline`、`DocumentCanvas`，覆盖 toolbar、toggle、outline、主内容卡片等表面层。
- `compound_components_independent` 这项 smoke 汇总标记当前已包含 document surface 的 loading / error / segmented toggle / outline / canvas 断言，不只是最早的 `CodeBlock` / `Thinking` / `ToolCall`。

---

## Review1 修订项核对

### Phase 0 技术验证

状态：`Done / Strong`

说明：

- 没有单独建立“Phase 0”文档或脚手架，但相关验证已通过真实实现 + smoke 完成：
  - Shiki
  - Streamdown
  - ANSI

### 删除 `serverExternalPackages: ["shiki"]` 的确定性前提

状态：`Done / Strong`

说明：

- 当前实现未依赖该配置。
- Shiki 通过动态 `import("shiki")` 使用。

### 不引入消息分支系统

状态：`Done / Strong`

说明：

- 当前 generative UI 改造未引入 message branch 新系统。

---

## 本地回归基线

最近一次通过的命令组合：

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm run smoke:generative-ui
```

其中 smoke 当前覆盖的关键检查包括：

- shimmer / reduced motion
- code collapse / short-code no-collapse
- copy buttons state and content
- shiki cache / async / fallback / theme toggle
- ansi terminal / tool result
- streamdown streaming raw code
- mermaid / math / widget / report update
- html+svg visual code widgets
- local markdown links / local gallery / local preview paths
- cjk link boundary
- custom message compound surface
- document viewer compound surface（shared status bar / toolbar button / segmented toggle / outline / canvas）
