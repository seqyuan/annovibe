# 生成式 UI 升级方案 Review 1

Review 对象：[`docs/generative-ui-upgrade-plan.md`](./generative-ui-upgrade-plan.md)

> 当前状态说明：本 review 中提出的关键修订项已被当前实现采纳；原始计划文档也已同步收敛为实施版口径。当前阅读本文件时，应将其视为“设计评审记录”，而不是仍待执行的阻塞清单。

补充说明：

- 当前实现在吸收本 review 的修订项后，已经继续向前推进了 `Refactor Track`：
  - `MessageView` compound shell 已落实
  - `FileViewer` / `TextFileViewer` compound shell 已落实
  - document viewers 已进一步统一到共享 `DocumentSurface` / `DocumentOutline` / `DocumentCanvas`
- 因此，本文件中关于“组合式 API 可在 Phase 2 后持续推进”的建议，当前不再只是方向性意见，而是已经进入真实实现并有 smoke 证据支持。
- 下文中的风险、建议执行顺序、建议修改清单，均应理解为“当时评审语境下的审查意见记录”；当前真实实施状态以 `plan` 和 `audit` 为准。

结论：**方向正确，但不建议按当前方案直接实现。** Phase 1 的快速改进基本可做；Phase 2/3 中 Shiki、Streamdown、状态徽章的数据接入部分存在若干实现风险，需要先补 POC、前置条件和更精确的迁移策略。

---

## 总体评价

优点：

- 优先级分层合理：先做低风险 UI 改进，再做渲染引擎替换，最后做组件架构升级。
- 保留 AnnoVibe 独有能力的意识是对的，尤其是 `show-widget`、`analysis-report-update`、本地图片预览、报告 gallery。
- 不做消息分支系统是合理选择，避免引入当前数据流不支撑的功能。

主要问题：

- Shiki 方案的示例代码目前有多处 correctness 问题，不能作为实现蓝本直接落地。
- Streamdown 替换 `react-markdown` 的风险被低估，尤其是现有 link/image/code/fence 自定义渲染能力会丢失。
- 工具状态徽章的 running 状态依赖 ChatWindow 的 streaming/toolResults 数据流，文档没有把这个作为前置修复项。
- 对 Next.js 16 + client component + Shiki 的打包/加载策略判断不够精确，`serverExternalPackages: ["shiki"]` 不一定解决客户端 bundle 问题。

建议：在正式实现前，先补一个 **Phase 0 — 技术验证**，验证 Shiki、Streamdown、ANSI 三件事在当前 Next/React 版本下是否可靠。

---

## P0 — 阻塞级问题，需要先修正

### P0.1 Shiki 示例实现存在多处直接落地风险

方案中 `lib/shiki-highlighter.ts` 和 `components/ShikiCodeBlock.tsx` 的代码是很好的草图，但不能直接实现。主要问题：

#### 1. `LRUMap` 不是严格 LRU

当前示例：

```ts
get(key: K): V | undefined { return this.#map.get(key); }
set(key: K, value: V): void {
  if (this.#map.size >= this.#max) {
    const first = this.#map.keys().next().value;
    if (first !== undefined) this.#map.delete(first);
  }
  this.#map.set(key, value);
}
```

问题：

- `get()` 不会刷新使用顺序。
- `set()` 已存在 key 时仍可能在满容量时误删第一个 key。
- 这更像 FIFO cache，不是 LRU cache。

建议改成：

```ts
get(key: K): V | undefined {
  if (!this.#map.has(key)) return undefined;
  const value = this.#map.get(key)!;
  this.#map.delete(key);
  this.#map.set(key, value);
  return value;
}

set(key: K, value: V): void {
  if (this.#map.has(key)) this.#map.delete(key);
  while (this.#map.size >= this.#max) {
    const first = this.#map.keys().next().value;
    if (first === undefined) break;
    this.#map.delete(first);
  }
  this.#map.set(key, value);
}
```

#### 2. 主题切换不会正确更新

`ShikiCodeBlock` 示例没有使用 `useTheme()`，也没有把 light/dark theme 放入 cache key 或 effect dependency。当前代码只渲染 `token.color`，主题切换后不会重新 tokenize，也不会更新颜色。

建议：

- `ShikiCodeBlock` 内使用 `useTheme()`。
- cache key 包含 `isDark` 或实际 theme pair。
- 若采用 Shiki 双主题 token，需要像 CodePilot 一样处理 `dark:!text-[var(--shiki-dark)]` 或等价 CSS 变量。
- 否则更简单的方案是：根据 `isDark` 只生成当前主题 token，主题变化时重新高亮。

#### 3. `fontStyle` 不能直接写入 CSS

Shiki 的 `ThemedToken.fontStyle` 通常是 bit flags，不是 CSS 字符串。示例中：

```tsx
<span style={{ color: token.color, fontStyle: token.fontStyle }}>
```

这在 TypeScript 和浏览器样式上都不正确。应参考 CodePilot 的做法，把 bit flags 映射为：

- `1` → italic
- `2` → bold
- `4` → underline

#### 4. 未知语言 fallback 不够稳

方案里有 `SUPPORTED_LANGS_CACHE` 但未使用。`createHighlighter({ langs: [language] })` 对未知语言可能失败，然后递归 fallback 到 `text`。需要确认：

- Shiki 当前版本是否接受 `text`，还是应使用 `plaintext`。
- theme 加载失败时是否会无限递归（当前 fallback 仍使用同一组 theme）。
- 需要加载 `bundledLanguages` 做同步语言检查，或统一在异常路径 fallback 到 `plaintext` + 默认 theme。

#### 5. 流式过程可能触发大量高亮任务

当前 Markdown 渲染链路中，`MarkdownRenderer` 没有 `isStreaming` prop。流式消息每次变化都会重新渲染代码块，Shiki 可能为未闭合代码 fence 或不断增长的代码块启动大量异步高亮。

建议：

- 给 `MarkdownRenderer` 增加 `isStreaming?: boolean`。
- 流式中对代码块只显示 raw/plain text 或做 debounce。
- 流式结束后再执行 Shiki 高亮。

---

### P0.2 Streamdown 替换策略过于乐观

当前 `MarkdownRenderer.tsx` 不只是普通 Markdown 渲染器，它还承担了很多 AnnoVibe 特有能力：

- Mermaid code block 特判。
- `show-widget` fence 渲染。
- `report-gallery` fence 渲染。
- 本地 Markdown 链接解析：`resolveLocalMarkdownPath()`。
- 本地图片路径解析和 `fileReadUrl()` 转换。
- `renderVisualCodeBlocks`：把 SVG/HTML code block 渲染为 Widget。
- `enableImageGallery`：连续 Markdown 图片块转 gallery。
- `onOpenLocalFile`：本地文件点击打开 tab。

方案里写“前置预处理保留所有 fence 解析逻辑”，但这不足以保留 link/image/code 的自定义 component override。`react-markdown` 的 `components` override 当前是核心能力，Streamdown 是否能完整替代需要先验证。

建议把 Phase 3.1 改为两步：

1. **POC：只在普通 assistant 文本中试用 Streamdown**
   - 不启用 show-widget/report-gallery/本地文件链接。
   - 验证 CJK、math、mermaid、代码高亮、流式性能。

2. **分段渲染 Hybrid 模式**
   - `show-widget`、`report-gallery`、visual HTML/SVG block 仍由现有逻辑拆段。
   - 普通 Markdown 段才交给 Streamdown。
   - 文件链接、图片仍要确认 Streamdown 是否支持 renderer override；不支持则保留 react-markdown 作为 non-streaming/report 路径。

建议不要把 “Streamdown 完全替换 react-markdown” 作为第一版目标。更稳妥目标是：

> `MarkdownRenderer` 支持 `renderer="react-markdown" | "streamdown"`，默认保留旧渲染器，先在流式 assistant 文本中灰度使用 Streamdown。

---

### P0.3 工具状态徽章需要前置数据流修复

方案中的状态判断：

```txt
无 toolResult && isStreaming  → running
result && !result.isError      → success
result && result.isError       → error
```

这个逻辑本身不够完整：

- 历史消息中如果缺失 toolResult，应显示 `unknown` 或 `pending`，不能简单不显示。
- 如果 streaming assistant message 没有拿到已经到达的 `toolResultsMap`，工具会一直显示 running。
- AnnoVibe 之前的 process panel 设计文档已经指出过：`ChatWindow` 中 streaming message 的 `MessageView` 可能缺失 `toolResults`，需要把 `toolResultsMap` 提升到组件级 `useMemo`。

建议在 2.3 前增加前置任务：

```txt
2.3.0 修复 ChatWindow toolResultsMap 数据流
  - 在 ChatWindow 组件作用域用 useMemo 从 messages 构建 toolResultsMap
  - 历史消息和 streamingMessage 都传同一个 toolResultsMap
  - 删除 render IIFE 内重复 new Map()/遍历逻辑
```

然后状态枚举应至少包含：

```ts
type ToolStatus = "running" | "success" | "error" | "unknown";
```

---

## P1 — 重要修改建议

### P1.1 Shimmer 需要区分“文本 Shimmer”和“面板 Shimmer”

方案中的 `<Shimmer>` 给 `span` 加背景渐变，但没有 `background-clip: text` / `text-transparent`，效果可能只是文字背后闪一条背景，而不是 CodePilot 那种文本 shimmer。

建议拆成两个组件：

| 组件 | 用途 |
|------|------|
| `TextShimmer` | 文本 shimmer，例如 `Thinking...`、`Running...` |
| `SurfaceShimmer` | 面板/骨架 shimmer，例如 Widget loading overlay |

另外需要支持：

- `prefers-reduced-motion`：用户偏好减少动画时禁用 shimmer。
- 不引入 CodePilot 的 `motion/react` 依赖，AnnoVibe 可用纯 CSS 实现。

---

### P1.2 CollapsibleCodeBlock 需要重新设计组件边界

当前草图是把 `children` 包在一个 `maxHeight` 容器里。这可能和现有代码块内部的 `overflow: auto`、`maxHeight: 400` 冲突：

- `MarkdownCodeBlock` 自身已有 header + syntax highlighter 内部滚动。
- `ToolResultPreview` 的 `<pre>` 已有 `maxHeight: 400`。
- 外层 `maxHeight` 包裹可能导致双重滚动或遮罩位置不准确。

建议：

1. 把折叠逻辑放在真正渲染代码正文的组件内，而不是外层包 children。
2. 代码块 header 不参与折叠，只折叠 body。
3. 行数计算统一处理 CRLF：`code.replace(/\r\n/g, "\n").split("\n")`。
4. 对工具结果和 Markdown code block 使用同一个 `CodeBlockBody`，但 header 可不同。
5. 增加 a11y：
   - button 有 `aria-expanded`
   - button 文案中包含总行数
   - 支持键盘操作

---

### P1.3 ANSI 渲染需要保留 whitespace 和折叠能力

方案中 ANSI 输出示例用 `<div><Ansi>{text}</Ansi></div>`。如果没有 `whiteSpace: "pre-wrap"`，换行和连续空格可能会被浏览器折叠。

建议新增 `TerminalOutput` 组件，而不是直接在 `ToolResultPreview` 中写分支：

```tsx
<TerminalOutput
  text={text}
  isStreaming={isStreaming}
  maxHeight={400}
  collapsible
/>
```

样式要点：

- `fontFamily: var(--font-mono)`
- `whiteSpace: pre-wrap`
- `wordBreak: break-word`
- 暗色/亮色主题下都有足够对比度
- 和 `CollapsibleCodeBlock` 使用同一套折叠策略

验收样例建议改成：

```bash
git diff --color=always
ls --color=always
printf '\033[31mred\033[0m\n'
```

因为普通 `git diff` / `ls --color` 在非 TTY 环境下不一定输出 ANSI。

---

### P1.4 Next.js/Shiki 打包策略需要 POC，不应直接写死

方案中写：

> 需要在 `next.config.ts` 确认 `serverExternalPackages: ["shiki"]`

但当前 `ShikiCodeBlock` 是 client component，客户端 bundle 中 import Shiki 时，`serverExternalPackages` 不一定有帮助，甚至可能误导。

当前 `next.config.ts` 已有：

```ts
serverExternalPackages: ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"]
```

建议：

- Phase 0 POC 中实际验证 `next dev` 下 Shiki client import 是否正常。
- 如果 bundle 太大，考虑 lazy import：`await import("shiki")`，而不是顶层静态 import。
- 不要在方案里预设必须加 `serverExternalPackages: ["shiki"]`，除非 POC 证明必要。

---

### P1.5 Streamdown 插件代码示例需要校准

方案中：

```tsx
import { code } from "@streamdown/code";
const shikiPlugin = createSharedShikiPlugin();
const plugins = { cjk, code: shikiPlugin, math, mermaid };
```

`code` import 未使用，容易让实现者困惑。CodePilot 在不同文件里有两种用法：

- `ReasoningContent` 使用 `@streamdown/code` 默认 plugin。
- `MessageResponse` 用自定义 `createSharedCodePlugin()` 替代 `code` plugin。

建议在文档中明确：

- 若用默认插件：`plugins = { cjk, code, math, mermaid }`
- 若用共享 Shiki 插件：`plugins = { cjk, code: sharedCodePlugin, math, mermaid }`，不要再 import 默认 `code`

---

### P1.6 Phase 3.2 组合式 API 不应依赖 Streamdown 完成

文档把组合式 API 放在 Phase 3，容易让人理解为必须等 Streamdown 后再做。实际上：

- `ToolCall` / `Thinking` 的 Compound Pattern 与 Markdown 渲染引擎无关。
- 这类重构可以在 Phase 2 之后、Streamdown 之前局部做。
- 最适合先拆的是 `ToolResultPreview` 和 `ToolCallBlock`，因为它们已经承担过多职责。

建议把 Phase 3.2 改为“持续性重构轨道”，不绑定 Streamdown：

```txt
Refactor Track：从 Phase 2 后开始，按组件逐个替换。
```

---

## P2 — 小问题与文档完善建议

### P2.1 文案和 i18n

AnnoVibe 当前 UI 多数按钮文案是英文（Copy、Copied、New session），计划中出现中文/英文混用：

- `Show all N lines`
- `Collapse`
- `Markdown`
- `Running`
- `Done`
- `Error`

建议统一为英文，或明确是否要引入 i18n。当前项目没有完整 i18n 体系，建议先沿用英文。

### P2.2 代码复制边界

`Copy as Markdown` 需要处理：

- `language` 为空时输出 ` ```\n...\n``` `，不要出现 `undefined`。
- 代码内容本身包含三反引号时，是否需要提升 fence 长度为四反引号。
- 继续使用现有 `copyText()` fallback，避免 Safari/权限限制下失败。

### P2.3 验收标准需要增加 typecheck/lint

建议每个 Phase 的验收都固定加：

```bash
node_modules/.bin/tsc --noEmit
npm run lint
```

注意项目约束：**开发中不要运行 `next build`**。

### P2.4 Bundle 体积数字需要标注为估算

文档中写 `shiki` 约 200KB gzip、streamdown 约 80KB。建议标注“需以实际 bundle analyzer/Next 输出为准”。如果不引入 analyzer，可以至少记录 `npm ls` 和客户端 chunk 变化。

### P2.5 现有 CSS 变量兼容

新增 Terminal/CodeBlock 样式应只使用当前项目已有变量：

```txt
--bg --bg-panel --bg-hover --bg-selected --border
--text --text-muted --text-dim --accent --font-mono
```

不要直接复制 CodePilot 的 `--terminal-*` 或 `--color-*`，除非同步在 `globals.css` 中定义。

---

## 建议修订后的执行顺序

### Phase 0 — 技术验证（新增，0.5-1 天）

1. Shiki client import POC
   - Next dev 下是否正常
   - 亮/暗主题是否可控
   - 未知语言 fallback
   - 流式增长代码块是否会造成性能问题

2. Streamdown POC
   - 普通 Markdown、CJK、math、mermaid
   - 是否支持 link/image/code renderer override
   - 是否能保留 `show-widget` 分段渲染

3. ANSI POC
   - `ansi-to-react` 是否兼容 React 19
   - whitespace 是否保留
   - 长输出折叠是否正常

### Phase 1 — 低风险 UI

1. TextShimmer / SurfaceShimmer
2. Copy as Markdown
3. Collapsible code/output body

### Phase 2 — 渲染能力

1. 修复 `toolResultsMap` 数据流前置问题
2. Tool status badge
3. Shiki code block（先只用于 MarkdownRenderer）
4. TerminalOutput ANSI

### Phase 3 — Streamdown 灰度

1. Hybrid renderer：普通 assistant 文本走 Streamdown，报告/文件预览保留 react-markdown
2. 验证稳定后再扩大到更多 Markdown 场景

### Refactor Track — 组合式 API

从 Phase 2 后独立推进，不依赖 Streamdown：

1. `CodeBlock`
2. `TerminalOutput`
3. `Thinking`
4. `ToolCall`
5. `ProcessPanel` 子组件拆分

---

## 建议修改原文的重点清单

建议对原方案做以下修订：

- [ ] 新增 `Phase 0 — 技术验证`。
- [ ] 修正 `LRUMap` 为真正 LRU。
- [ ] Shiki 章节增加 `useTheme()`、theme cache key、fontStyle bit flags、streaming debounce/skip。
- [ ] 删除或弱化 `serverExternalPackages: ["shiki"]` 的确定性表述，改为 POC 后决定。
- [ ] Streamdown 章节从“替代 react-markdown”改为“Hybrid 灰度迁移”。
- [ ] 工具状态徽章前增加 `toolResultsMap` 数据流修复任务。
- [ ] Shimmer 拆成 `TextShimmer` 和 `SurfaceShimmer`，并支持 reduced motion。
- [ ] CollapsibleCodeBlock 改为只折叠 body，避免双重滚动。
- [ ] ANSI 输出抽成 `TerminalOutput` 组件，保留 whitespace 和折叠能力。
- [ ] 明确不要引入消息分支系统。

---

## 最终建议

这份方案适合作为方向性 roadmap，但当前实现细节还需要一次修订后再开工。建议先按本 review 新增 Phase 0 POC 和数据流前置修复，再进入 Phase 1。这样能保留原计划的节奏，同时避免在 Shiki/Streamdown 这两个高风险点上返工。
