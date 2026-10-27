# Workbench Render & Save — Review Response Round 2

## 概述

本文档是对 `docs/workbench-render-save-design-review-round2.md` 6 条审核意见的逐条回应，以及对 response1 方案的批判性修订。

---

## 1. `session_info.toolPreset` 持久化方案修正

**审核意见**：`SessionManager.appendSessionInfo()` 只接受 `name: string`，不支持自定义字段。`SessionManager.listAll()` 也不会保留额外字段。

**批判**：同意。response1 以 `session_info.toolPreset` 为前提的设计在现有 API 上不可实现。

**修正方案**：不依赖 pi-core 的 `session_info` schema 扩展。改为 **Annovibe 自定义 entry**，直接写入 `.jsonl` 文件。

### 写入（在 `POST /api/agent/new` 中）

```ts
// app/api/agent/new/route.ts

import { appendFileSync } from "fs";
import { randomUUID } from "crypto";

// 创建 workbench session 后，在 .jsonl 末尾追加自定义 meta entry
if (typeof sessionName === "string" && sessionName.trim()) {
  const sm = SessionManager.open(session.sessionFile);
  // 正常写 session_info（name 给侧栏显示）
  sm.appendSessionInfo(sessionName.trim());
}

// 如果指定了 toolPreset，写入 annovibe_session_meta
// （用 fs.appendFileSync 直接追加一行 JSON，不依赖 SessionManager API）
const metaEntry = {
  type: "annovibe_session_meta",
  id: randomUUID().replace(/-/g, "").slice(0, 8),
  parentId: null,  // meta entry 不挂树
  toolPreset: "workbench",
  version: 1,
};
appendFileSync(session.sessionFile, JSON.stringify(metaEntry) + "\n");
```

### 读取（在 `lib/rpc-manager.ts` / `lib/session-reader.ts` 中）

```ts
// lib/session-reader.ts

import { readFileSync } from "fs";

/** 从 .jsonl 文件中读取最后一条 annovibe_session_meta 的 toolPreset */
export function readSessionToolPreset(sessionFilePath: string): string | null {
  try {
    const content = readFileSync(sessionFilePath, "utf-8").trim();
    const lines = content.split("\n");
    // 从后往前找最后一条 annovibe_session_meta
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const entry = JSON.parse(lines[i]);
        if (entry.type === "annovibe_session_meta" && entry.toolPreset) {
          return entry.toolPreset as string;
        }
      } catch { /* skip malformed lines */ }
    }
  } catch { /* file not found */ }
  return null;
}

// 在 listAllSessions() 中也调用，填充 SessionInfo.toolPreset
export async function listAllSessions(): Promise<SessionInfo[]> {
  // ...
  return piSessions.map((s) => {
    const toolPreset = readSessionToolPreset(s.path);
    return {
      // ... existing fields ...
      toolPreset: toolPreset as ToolPreset | undefined,
      isWorkbench: toolPreset === "workbench",
    };
  });
}
```

### Revival 时恢复（在 `lib/rpc-manager.ts` 的 `startRpcSession` 中）

```ts
export async function startRpcSession(
  sessionId: string,
  sessionFile: string,
  cwd: string,
  toolNames?: string[]
) {
  // ...

  // Revival：如果调用方没传 toolNames，从 session file 中读取
  if (!toolNames && sessionFile) {
    const savedPreset = readSessionToolPreset(sessionFile);
    if (savedPreset) {
      toolNames = getToolNamesForPreset(savedPreset as ToolPreset);
    }
  }

  const startupToolNames = filterAvailableStartupToolNames(toolNames, agentDir);
  // ...
}
```

### 关于 sidecar 方案

如果直接写 `.jsonl` 有顾虑（例如 pi 迁移/重写文件时会丢掉未知 entry），可以改为 sidecar 文件：

```
~/.pi/agent/annovibe-session-meta.json
→ { "<sessionId>": { "toolPreset": "workbench" } }
```

`response2` 把两种方案都保留为可选项。按当前 pi 的行为（`writeFileSync` 全量重写时会丢掉非标准 entry），**sidecar 方案更稳妥**。

### 推荐方案：sidecar metadata

```ts
// lib/session-meta-store.ts — 新文件

import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const META_PATH = join(getAgentDir(), "annovibe-session-meta.json");

interface SessionMeta {
  toolPreset?: string;
  createdAt?: string;
}

function loadAll(): Record<string, SessionMeta> {
  if (!existsSync(META_PATH)) return {};
  try {
    return JSON.parse(readFileSync(META_PATH, "utf-8"));
  } catch {
    return {};
  }
}

function saveAll(data: Record<string, SessionMeta>): void {
  writeFileSync(META_PATH, JSON.stringify(data, null, 2));
}

export function setSessionToolPreset(sessionId: string, toolPreset: string): void {
  const data = loadAll();
  data[sessionId] = { ...data[sessionId], toolPreset };
  saveAll(data);
}

export function getSessionToolPreset(sessionId: string): string | null {
  return loadAll()[sessionId]?.toolPreset ?? null;
}

export function removeSessionMeta(sessionId: string): void {
  const data = loadAll();
  delete data[sessionId];
  saveAll(data);
}

export function getSessionMeta(sessionId: string): SessionMeta | null {
  return loadAll()[sessionId] ?? null;
}
```

- 创建 workbench session 时调用 `setSessionToolPreset(id, "workbench")`
- `startRpcSession` revival 时调用 `getSessionToolPreset(sessionId)`
- `listAllSessions` 时批量 load 一次，填充 `SessionInfo.toolPreset / isWorkbench`
- session delete 时调用 `removeSessionMeta(id)`

---

## 2. `pi-kernel-plot` 复用与本地定制的冲突

**审核意见**：直接 import 包里的 `createKernelPlotTools()` 会回退 AnnoVibe 已有的 idle-timeout 和 prompt 定制。

**批判**：同意。response1 说"本地只 import 并注册"是无视差异的简化。AnnoVibe 的 `lib/plot-kernel-extension.ts` 确实有包版本没有的两类定制：

| 定制项 | 本地实现 | 包版本 |
|---|---|---|
| `createKernelLiteCore({ policy: { idleTimeoutMs } })` | 读 AnnoVibe settings | 无 |
| prompt guidelines（"web chat 可 inline 渲染" / "不要说图不能展示"） | Web UI 调优版 | 通用版 |

**修正方案**：`kernel_plot_render` 继续在 AnnoVibe 本地 `lib/plot-kernel-extension.ts` 中实现，不从包工厂 import 注册。本地版本可以 import 包里的**共享 helper/类型**，但工具注册逻辑本地维护。

### 分工架构

```
pi-kernel-plot（npm 包）               annovibe（本地）
┌────────────────────────┐          ┌──────────────────────────────┐
│ src/types.ts           │  import  │ lib/plot-kernel-extension.ts │
│   KernelLanguage       │ ◄──────  │   注册 kernel_plot_run       │
│   InlineImage          │          │   注册 kernel_plot_render  ← │
│   ToolContent          │  import  │   注册 kernel_plot_stop       │
│                        │ ◄──────  │   注册 kernel_plot_artifacts  │
│ src/core-adapter.ts    │  import  │   注册 kernel_plot_configure  │
│   getKernelLiteCore()  │ ◄──────  │                              │
│                        │          │ 【annovibe 本地定制】         │
│                        │          │   - 读 settings.idleTimeoutMs │
│                        │          │   - Web UI prompt guidelines  │
│                        │          │   - ImagePreviewWithSave 联动 │
└────────────────────────┘          └──────────────────────────────┘
```

### 本地 `kernel_plot_render` 实现框架

```ts
// lib/plot-kernel-extension.ts

import { createKernelLiteCore } from "@seqyuan/kernel-lite-core";
import { readAnnoVibeSettings } from "./annovibe-settings";
// 从包 import 共享类型
import type { KernelLanguage } from "@seqyuan/pi-kernel-plot";

const renderPromptGuidelines = [
  "Use kernel_plot_render for one-shot iterative plot previews — images render inline in chat.",
  "Use kernel_plot_run when plots depend on objects already in warm kernel memory.",
  "Use kernel_plot_run for final artifact saves (PDF, SVG, data files).",
  "In kernel_plot_render code, call render_plot() to mark which plot to preview.",
  "For ggplot2 and matplotlib.pyplot.show(), previews are auto-captured as a convenience.",
];

function getCore() {
  const settings = readAnnoVibeSettings();
  // ... 同现有的 idleTimeout 定制 ...
}

pi.registerTool(defineTool({
  name: "kernel_plot_render",
  label: "Workbench Render",
  description: "Quick one-shot R/Python plot render — returns inline preview in chat.",
  promptSnippet: "Render a plot inline with kernel_plot_render.",
  promptGuidelines: renderPromptGuidelines,
  executionMode: "sequential",
  parameters: Type.Object({
    language: Type.Union([Type.Literal("python"), Type.Literal("r")]),
    code: Type.String({
      description: "R/Python code. Call render_plot() to mark the preview target. ggplot2 and plt.show() are auto-captured as convenience."
    }),
    title: Type.Optional(Type.String()),
    timeoutMs: Type.Optional(Type.Number()),
  }),
  async execute(_toolCallId, params, signal, _onUpdate, ctx) {
    const core = await getCore();
    const result = await core.render({
      cwd: ctx.cwd,
      ownerId: ctx.sessionManager.getSessionId(),
      language: params.language,
      code: params.code,
      title: params.title,
      timeoutMs: params.timeoutMs,
      signal,
    });

    const content = [{ type: "text" as const, text: `rendered ${result.images.length} image(s)` }];
    for (const img of result.images) {
      content.push({ type: "image", data: img.data, mimeType: img.mimeType, renderMeta: { w: img.width, h: img.height } });
    }

    // 生成 replay token
    const replayToken = result.replayContext
      ? issueReplayToken(result.replayContext)
      : null;

    return {
      content,
      details: {
        schema: "kernel-plot.render.v1",
        kind: "render",
        imageCount: result.images.length,
        replayToken,
      },
    };
  },
}));
```

### 共享代码提取（后续优化，非本轮必须）

在 `pi-kernel-plot` 中新增一个 `src/shared.ts`，export：

```ts
export { defaultKernelPlotPolicy, resolveKernel } from "@seqyuan/kernel-lite-core";
export function renderResultToText(...) { ... }  // 公共文本格式化
export function renderImageContent(...) { ... }   // 公共 image content 构建
```

Annovibe 本地 import 这些共享代码，减少两边的 duplication。但这作为后续优化，v1 不做。

---

## 3. 自动捕获范围收窄

**审核意见**：helper 只覆盖 `ggplot2::print.ggplot` 和 `plt.show()`，漏掉了 Python `savefig()` / R base plotting / ComplexHeatmap 等。文档不应承诺 "标准绘图代码自动预览"。

**批判**：同意。response1 没有收窄这条承诺。

**修正方案**：明确 v1 覆盖边界。

### v1 覆盖矩阵

| 场景 | R | Python | 要求 |
|---|---|---|---|
| **显式 render_plot()** | ✅ 全支持 | ✅ 全支持 | 模型必须在代码中调用 `render_plot(plot)` |
| ggplot2 `last_plot()` | ✅ auto | — | 自动捕获（patch `print.ggplot`） |
| matplotlib `plt.show()` | — | ✅ auto | 自动捕获（patch `plt.show()`） |
| base R `plot()` | ❌ | — | 不自动捕获，需显式 `render_plot()` |
| ComplexHeatmap | ❌ | — | 不自动捕获，需显式 `render_plot()` |
| seaborn / plotly | — | ❌ | 不自动捕获，需显式 `render_plot()` |
| 用户显式 `savefig()` | — | ❌ | 不 hook（避免递归），需显式 `render_plot()` |

### 工具描述更新

```ts
description:
  "Quick one-shot R/Python plot render. " +
  "Call render_plot() to mark which plot to preview. " +
  "ggplot2's last_plot() and matplotlib's plt.show() are auto-captured as convenience."
```

### Prompt guideline 更新

```
- For reliable preview, always call render_plot() at the end of your script.
- ggplot2 (R) and plt.show() (Python) plots are auto-captured as a convenience,
  but explicit render_plot() is preferred for clarity.
- When rendering non-ggplot2 R plots (base, ComplexHeatmap, grid), you MUST call render_plot().
- When rendering Python plots without plt.show(), you MUST call render_plot().
```

---

## 4. `figureIndex` 移除

**审核意见**：既然 v1 限制单图，`figureIndex` 就没有来源，也不应该在 replay token 设计里出现。

**批判**：同意。

**修正**：

```ts
// 之前：
Map<replayToken, { scriptPath, outputDir, language, figureIndex }>

// 现在：
Map<replayToken, { scriptPath, outputDir, language }>
```

直接删掉 `figureIndex`。v1 的 `replayToken` 对应唯一的 render context，不假装支持多图。

`save()` 指令也只保存当前的一幅图：

```ts
function generateSaveDirective(input: {
  language: KernelLanguage;
  format: "png" | "pdf" | "svg";
  dpi: number;
  width: number;
  height: number;
}): string {
  if (input.language === "python") {
    return [
      `import matplotlib.pyplot as plt`,
      `import os`,
      `fig = plt.gcf()`,
      `fig.set_size_inches(${input.width / input.dpi}, ${input.height / input.dpi})`,
      `fig.savefig(os.path.join(WARMPLOT_OUTPUT_DIR, "save_${Date.now()}.${input.format}"),`,
      `  format="${input.format}", dpi=${input.dpi}, bbox_inches="tight", facecolor="white")`,
      `print("Saved")`,
    ].join("\n");
  }
  return [
    `library(ggplot2)`,
    `p <- last_plot()`,
    `ggsave(file.path(WARMPLOT_OUTPUT_DIR, "save_${Date.now()}.${input.format}"),`,
    `  plot = p, dpi = ${input.dpi}, device = "${input.format === "svg" ? "svg" : input.format}")`,
    `cat("Saved")`,
  ].join("\n");
}
```

---

## 5. Assistant block image 与 Tool result image 的渲染路径

**审核意见**：response1 遗漏了 `MessageViewBlocks.tsx` 中 assistant block 的 `ImagePreviewGrid` 直接渲染路径，如果 future 把 render result image 放在 assistant block 上，Save UI 不会出现。

**批判**：同意，文档需要明确边界。

**修正**：在 response2 中明确声明 v1 边界。

```
v1 Save UI 只覆盖 tool result image（ToolCallContent → ToolResultPreview 路径）。
不覆盖 assistant block 中的普通 image block（MessageViewBlocks → ImagePreviewGrid 路径）。

kernel_plot_render 的输出始终挂在 tool result 下，所以这条边界不影响当前用例。
```

如果后续需要支持 assistant block image 的 Save，需要单独设计 `ImagePreviewGrid` 的改造。这不在 v1 范围。

---

## 6. 顶栏 Workbench 下拉移除

**审核意见**：顶栏下拉不是修复 render/save 的必要条件，会平白增加 AppShell 顶栏交互状态复杂度、session list 拉取同步、sidebar 重复入口。

**批判**：同意。这是额外的产品扩展，不应和 render/save + lifecycle 绑定在同一轮。

**修正**：从本轮范围移除顶栏下拉。保留的生命周期改动为：

| 保留 | 移除 |
|---|---|
| toolPreset 持久化到 sidecar metadata | ~~顶栏 Workbench 下拉切换~~ |
| `startRpcSession` revival 恢复 toolPreset | |
| `useAgentSession` mount 时检查并修正 toolPreset | |
| 侧栏 workbench session 蓝色图标 + 蓝色名称 | |
| `SessionInfo.toolPreset / isWorkbench` 字段 | |

---

## 已确认改善的点（无需再改）

以下 6 点已在 response1 中修正，review 确认改善，本轮不再改动：

1. `kernel_plot_render` v1 是 worker-only one-shot
2. opaque `replayToken` 替代裸路径回传
3. v1 单图约束
4. 前端集成在 `ToolResultPreview` / `ToolCall` 路径
5. `PRESET_WORKBENCH` / launcher prompt / plot prompt 同步更新
6. helper 递归死循环已修正

---

## 修订后的实现计划

### kernel-lite-core（warmplot）

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 1 | `src/types.ts` | 新增 `InlineImage`, `ExecuteRenderInput/Result`, `ExecuteSaveInput/Result` | ~70 |
| 2 | `src/render-helpers.ts` | R/Python helper 生成 + reentrancy guard（修正版，保留原始引用） | ~130 |
| 3 | `src/marker-parser.ts` | stdout `__ANNOVIBE_IMAGE__` 标记解析 | ~35 |
| 4 | `src/core.ts` | 新增 `render()` 方法（worker-only v1） | ~70 |
| 5 | `src/save-runner.ts` | 新增 `save()` + `generateSaveDirective` + replay token store | ~100 |
| 6 | `src/index.ts` | 导出新 API | ~8 |

### annovibe

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 7 | `lib/types.ts` | `SessionInfo.toolPreset/isWorkbench`, `ImageContent.renderMeta` | ~12 |
| 8 | `lib/session-meta-store.ts` | **新建**：sidecar metadata 读写（toolPreset 持久化） | ~50 |
| 9 | `lib/rpc-manager.ts` | `startRpcSession()` revival 时读取 toolPreset | ~15 |
| 10 | `lib/session-reader.ts` | `listAllSessions()` 填充 `toolPreset/isWorkbench` | ~20 |
| 11 | `lib/tool-presets.ts` | `PRESET_WORKBENCH` 加入 `kernel_plot_render` | ~3 |
| 12 | `lib/plot-kernel-extension.ts` | **本地实现** `kernel_plot_render`（不 import 包工厂），更新本地 prompt guidelines | ~150 |
| 13 | `lib/plot-prompt.ts` | workbench guideline 更新：render vs run 使用指南 | ~25 |
| 14 | `lib/replay-token-store.ts` | **新建**：replay token 生命周期管理 | ~45 |
| 15 | `lib/annovibe-settings.ts` | 新增 `saveFormat/dpi/width/height` | ~12 |
| 16 | `components/ImagePreviewWithSave.tsx` | **新建**：图片 + Save 控件组件 | ~200 |
| 17 | `components/ToolResultPreview.tsx` | 检测 `details.schema` → 渲染 `ImagePreviewWithSave` | ~35 |
| 18 | `components/ToolCallPanel.tsx` | 透传 `sessionId` + `saveDefaults` 到 `ToolResultPreview` | ~15 |
| 19 | `components/SessionSidebar.tsx` | workbench session 视觉区分（蓝色图标 + 蓝色名称） | ~18 |
| 20 | `components/AppShell.tsx` | Workbench launch prompt 更新 | ~15 |
| 21 | `hooks/useAgentSession.ts` | mount 时检查 toolPreset，mismatch 则 `set_tools` 修正 | ~20 |
| 22 | `app/api/plot-kernels/save/route.ts` | **新建**：Save API（opaque replayToken） | ~50 |
| 23 | `app/api/agent/new/route.ts` | 创建 session 时调用 `setSessionToolPreset()` | ~8 |
| 24 | `app/api/sessions/[id]/route.ts` | DELETE 时调用 `removeSessionMeta()` | ~5 |
| 25 | `components/PlotKernelsConfig.tsx` | 新增保存默认值配置 UI | ~35 |

### pi-kernel-plot（warmplot）

本轮 **不在 `pi-kernel-plot` 包中新增 `kernel_plot_render` 工具**。原因见 §2 — 本地定制（idleTimeout / prompt guidelines）在 annovibe 侧维护。

包中改动限于：
- 如果需要共享 helper/类型给 annovibe 用，追加 export

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 26 | `src/types.ts` | export `InlineImage`, `ToolContent` 类型 | ~3 |
| — | （可选）`src/shared.ts` | 提取共享工具函数 | 后续优化 |

**总计**：~1170 行新代码，26 个文件

---

## 验收标准（修订版）

### Render & Save

1. `kernel_plot_render` 在 annovibe `lib/plot-kernel-extension.ts` 中本地注册，读 AnnoVibe settings 的 `idleTimeoutMs`
2. `PRESET_WORKBENCH` 包含 `kernel_plot_render`，Workbench 启动 prompt 引导模型使用
3. v1 自动捕获范围：`render_plot()` 全支持，`ggplot2` / `plt.show()` auto-capture，其他路径需显式调用
4. 图片出现在 tool result 中，hover 显示 Save 控件（格式/DPI/宽高）
5. Save 走 opaque `replayToken`，不传裸路径
6. Save API 不依赖 AgentSessionWrapper 存活状态（独立 replayToken TTL）
7. v1 限制一次 render 最多一张图
8. Save UI 只覆盖 tool result image，不覆盖 assistant block image
9. R/Python helper 不会递归调用

### Lifecycle Management

10. Workbench session 创建时 `toolPreset="workbench"` 写入 sidecar metadata（`annovibe-session-meta.json`）
11. 侧栏 workbench session 显示蓝色图表图标 + 蓝色名称
12. 从侧栏点击 workbench session 后，`useAgentSession` mount 时检测 toolPreset mismatch 并自动 `set_tools` 修正
13. `AgentSessionWrapper` 被 idle timeout 销毁后 revival，`startRpcSession` 自动从 sidecar metadata 读取 toolPreset 并恢复工具
14. session 被删除时，sidecar metadata 同步清理
