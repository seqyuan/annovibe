# Workbench Render & Save — Review Response Round 3

## 概述

本文档是对第二轮 6 条审核意见的逐条批判性回应，以及更广范围的结构性收紧。

---

## 1. `render_plot()` 与 `save()` 的目标源不一致

**审核意见**：response2 说 `render_plot()` 是可靠主路径，但 save 仍然按 `plt.gcf()` / `last_plot()` 回放。这会漏掉 base R、ComplexHeatmap、以及显式指定了目标对象但 current plot 已变化的情况。

**批判**：同意。这是一个真正的架构裂缝。如果 preview 用 `render_plot(g)` 标记了一个特定对象 `g`，save 时却去拿 `gcf()`，那保存出来的和预览的可能不是同一张图。

### 修正方案

**Save 的唯一目标源是 `render_plot()` 标记的对象**，`last_plot()` / `gcf()` 不作为 fallback。

为此需要改变 `render_plot()` 的行为：它不仅输出 `__ANNOVIBE_IMAGE__`，还输出一个**对象引用标记**，供 save 回放时定位。

```
Preview 时:
  render_plot(p, id = "my_umap")  
  → 输出 __ANNOVIBE_IMAGE__ 标记
  → 输出 __ANNOVIBE_SAVE_TARGET__{"id":"my_umap","type":"ggplot","width":800,...} 标记

Save 时:
  读取 __ANNOVIBE_SAVE_TARGET__ → 知道目标对象 id = "my_umap"
  → 回放脚本 + 注入: p <- .__annovibe_get_object("my_umap"); ggsave(..., plot = p)
```

但这太复杂。更务实的 v1 方案：

**v1 Save 只保证「最后一次 `render_plot()` 调用」的目标可以保存**。

```r
# render helper 内部维护一个全局变量
.__annovibe_last_save_target <- NULL

render_plot <- function(plot = NULL, ...) {
  # ... capture + output image marker ...
  .__annovibe_last_save_target <<- plot  # 记住最后一次 render 的目标
}
```

Save 时回放脚本 + 追加：

```r
# R save directive
if (!is.null(.__annovibe_last_save_target)) {
  ggsave(..., plot = .__annovibe_last_save_target)
} else {
  ggsave(...)  # fallback to last_plot()，但标注为"可能不准确"
}
```

```python
# Python save directive
target = globals().get('__annovibe_last_save_target')
if target is not None:
    target.savefig(...)
else:
    plt.gcf().savefig(...)  # fallback
```

### 明确 v1 约束

```
v1 Save 范围：
  - ✅ 显式 render_plot(p) 标记的最后一个对象
  - ✅ ggplot2 自动捕获（patch print.ggplot）的最后一幅图
  - ✅ plt.show() 自动捕获的最后一幅图
  - ❌ base R plot()（需显式 render_plot() 包装）
  - ❌ ComplexHeatmap（需显式 render_plot() 包装）
  - ❌ 多次 render 后的非最后一幅（v1 不追踪多对象）
```

---

## 2. toolPreset sidecar 的状态漂移

**审核意见**：sidecar 只在创建/删除时维护，但用户可以在会话里手动改 tool preset，fork 也会创建新 session。revival 时可能把用户改成 full 的会话强行改回 workbench。

**批判**：完全同意。这是务实的设计缺陷。

### 修正方案

将 sidecar metadata schema 从单一 `toolPreset` 扩展为三个字段：

```ts
// lib/session-meta-store.ts

interface SessionMeta {
  /** 创建该 session 的意图（不可变） */
  sessionKind: "workbench" | "chat";
  /** 最后一次 set_tools 成功后的 toolPreset（可变） */
  lastToolPreset: string;
  /** 创建来源 */
  createdBy: "launcher" | "fork" | "manual";
  createdAt: string;
}
```

### 生命周期维护

| 事件 | 操作 |
|---|---|
| Workbench launcher 创建 session | `setSessionMeta(id, { sessionKind: "workbench", lastToolPreset: "workbench", createdBy: "launcher" })` |
| `set_tools` 成功（用户手动改预设） | `updateSessionMeta(id, { lastToolPreset: newPreset })` |
| Fork session | `setSessionMeta(newId, { sessionKind: parent.sessionKind, lastToolPreset: parent.lastToolPreset, createdBy: "fork" })` |
| Session 被删除 | `removeSessionMeta(id)` |

### `set_tools` 同步路径

在 `AgentSessionWrapper.send()` 的 `"set_tools"` case 中：

```ts
case "set_tools": {
  const toolNames = this.filterAvailableToolNames(command.toolNames);
  this.inner.setActiveToolsByName(toolNames);
  this.applyRuntimePrompts();

  // 同步更新 sidecar
  const preset = getPresetFromToolNames(toolNames);
  if (preset) updateSessionMeta(this.sessionId, { lastToolPreset: preset });

  return null;
}
```

### Fork 继承

在 `AgentSessionWrapper.send()` 的 `"fork"` case 中：

```ts
case "fork": {
  // ... 现有 fork 逻辑，拿到 newSessionId ...

  // 继承 parent 的 session meta
  const parentMeta = getSessionMeta(this.sessionId);
  if (parentMeta) {
    setSessionMeta(newSessionId, {
      ...parentMeta,
      createdBy: "fork",
    });
  }

  return { cancelled: false, newSessionId };
}
```

### Revival 逻辑更新

```ts
// startRpcSession 中
const meta = getSessionMeta(sessionId);

// sessionKind 决定初始工具（如果调用方没传 toolNames）
if (!toolNames && meta) {
  // 用 lastToolPreset（用户最后选择的），回退到 sessionKind 对应的默认
  const preset = meta.lastToolPreset ?? (meta.sessionKind === "workbench" ? "workbench" : "full");
  toolNames = getToolNamesForPreset(preset);
}
```

### `useAgentSession` mount 时

```ts
// mount effect 中 - 不再强制改回 workbench
// 只做：如果 loadedPreset 和 lastToolPreset 严重不一致（比如 sessionKind=workbench 且 loaded=off），才尝试恢复

const meta = await fetch(`/api/sessions/${sid}/meta`).then(r => r.json());
if (meta?.sessionKind === "workbench" && loadedPreset === "none") {
  // 极端情况：workbench session 被完全关闭了工具，恢复
  await sendAgentCommand(sid, { type: "set_tools", toolNames: getToolNamesForPreset("workbench") });
}
// 一般情况：信任用户最后一次选择
```

### 侧栏 rely on `sessionKind`

```tsx
// 侧栏 visual indicator 基于 sessionKind（不可变），不是 lastToolPreset（可变）
{meta?.sessionKind === "workbench" && <WorkbenchIcon />}
```

---

## 3. replay token 归属层清理

**审核意见**：实现计划把 token store 同时放在 kernel-lite-core 和 annovibe，归属模糊。

**批判**：同意。token 是 Web UI / HTTP API contract，应该只在 annovibe。

### 修正

| 层 | 职责 |
|---|---|
| **kernel-lite-core** | `render()` → 返回 `{ images, replayContext }`<br>`save(replayContext, saveParams)` → 执行保存 |
| **annovibe `lib/replay-token-store.ts`** | `issue(replayContext)` → 返回 `replayToken`<br>`resolve(replayToken)` → 返回 `replayContext`<br>TTL 管理、过期清理 |
| **annovibe Save API** | 接收 `replayToken` → resolve → 调用 `core.save()` |

删除 kernel-lite-core 实现计划中的 "replay token store" 行，token store 只在 annovibe。

---

## 4. 前端接线补上 `ToolCallContent.tsx`

**审核意见**：`ToolResultPreview` 拿不到 `details` / `sessionId` / `saveDefaults`，因为真正把 result 拆解传递的是 `ToolCallContent`。

**批判**：同意。这是前端集成的实际缺口。

### 修正

实现计划中追加：

| # | 文件 | 改动 |
|---|---|---|
| 17a | `components/ToolCallContent.tsx` | 从 `ToolCallOutput` 中提取 `details`，传递给 `ToolResultPreview`；同时透传 `sessionId` 和 `saveDefaults` |

数据流：

```
AppShell (saveDefaults)
  → ChatWindow (props)
    → ToolCallPanel (props: sessionId, saveDefaults)
      → ToolCallContent (props: details, sessionId, saveDefaults)
        → ToolResultPreview (props: imageData, replayToken, saveDefaults)
          → ImagePreviewWithSave
```

---

## 5. sidecar store 并发安全

**审核意见**：`loadAll()` → mutate → `writeFileSync()` 在多标签页并发下会丢写。

**批判**：同意。必须原子化。

### 修正

```ts
// lib/session-meta-store.ts

import { writeFileSync, readFileSync, renameSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { randomUUID } from "crypto";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const META_PATH = join(getAgentDir(), "annovibe-session-meta.json");

function atomicWriteSync(data: unknown): void {
  const dir = dirname(META_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${META_PATH}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, META_PATH);
}
```

- `renameSync` 在同文件系统上是原子的
- 失败不会损坏原始文件（因为写的是临时文件）

---

## 6. `KernelLanguage` import 路径修正

**审核意见**：`import type { KernelLanguage } from "@seqyuan/pi-kernel-plot"` 不成立，包根导出为空。

**批判**：同意。

### 修正

annovibe 本地代码直接从 `@seqyuan/kernel-lite-core` 引用：

```ts
import type { KernelLanguage } from "@seqyuan/kernel-lite-core";
```

`@seqyuan/kernel-lite-core/dist/src/index.d.ts` 确实导出了 `KernelLanguage`。

同时建议在 pi-kernel-plot 的 `package.json` re-export 这些类型以便第三方只用 pi-kernel-plot 一个依赖，但这是后续优化，本轮不做。

---

## 更广范围的收紧

### render_plot() API 正式定义

审核建议在设计里写死 `render_plot()` 的正式签名。以下是 v1 API：

#### R

```r
render_plot(
  plot = NULL,        # ggplot / recordedplot / trellis 对象；NULL = last_plot()
  width = 800,        # 预览宽度 px
  height = 600,       # 预览高度 px
  dpi = 100,          # 预览 DPI
  id = NULL            # 可选：save 时用于定位的目标 id（v1 保留，暂不用）
)
```

示例：

```r
library(ggplot2)
p <- ggplot(mtcars, aes(wt, mpg)) + geom_point() + geom_smooth()
render_plot(p, width = 1000)  # 显式标记预览目标
```

```r
# ComplexHeatmap 必须显式 render_plot()
library(ComplexHeatmap)
ht <- Heatmap(matrix(rnorm(100), 10))
draw(ht)
render_plot()  # capture current device
```

#### Python

```python
render_plot(
  fig = None,          # matplotlib Figure；None = plt.gcf()
  width = 800,         # 预览宽度 px
  height = 600,        # 预览高度 px
  dpi = 100,           # 预览 DPI
  id = None             # 可选：save 时用于定位的目标 id
)
```

示例：

```python
import matplotlib.pyplot as plt
import seaborn as sns

fig, ax = plt.subplots()
sns.scatterplot(data=df, x="wt", y="mpg", ax=ax)
render_plot(fig, width=1000)  # 显式标记
```

```python
# 无 plt.show() 的场景必须显式 render_plot()
fig, axes = plt.subplots(2, 2)
# ... plot to axes ...
render_plot(fig)
```

### 删除 "直接 append 自定义 entry 到 .jsonl" 备选

response2 中说 `.jsonl 自定义 entry` 是备选方案。鉴于 sidecar 已被确认为主方案且更稳，这条备选从文档中删除，避免混淆。

### v1 风险最小化收口

```
Preview v1：
  - 主路径：显式 render_plot() 调用
  - 便利路径：ggplot2 print.ggplot 自动捕获 / plt.show() 自动捕获
  - 达不到自动捕获的路径：要求模型在 prompt 里被引导调用 render_plot()

Save v1：
  - 只保存 render_plot() 标记的最后一个目标对象
  - last_plot() / gcf() 不作为主路径（仅在 render_plot() 从未被调用时作 fallback）
```

---

## 修订后的实现计划

### kernel-lite-core（warmplot）

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 1 | `src/types.ts` | 新增 `InlineImage`, `ExecuteRenderInput/Result`, `ExecuteSaveInput/Result`；`replayContext` 明确不含 token | ~65 |
| 2 | `src/render-helpers.ts` | R/Python helper 正式签名 + reentrancy guard + `__annovibe_last_save_target` 维护 | ~140 |
| 3 | `src/marker-parser.ts` | 解析 `__ANNOVIBE_IMAGE__` 和 `__ANNOVIBE_SAVE_TARGET__` | ~45 |
| 4 | `src/core.ts` | 新增 `render()`（worker-only v1）| ~60 |
| 5 | `src/save-runner.ts` | 新增 `save(replayContext, saveParams)`，不含 token 管理 | ~90 |
| 6 | `src/index.ts` | 导出新 API | ~8 |

### annovibe

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 7 | `lib/types.ts` | `SessionInfo.sessionKind/createdBy` 替代 `isWorkbench`；`ImageContent.renderMeta` | ~15 |
| 8 | `lib/session-meta-store.ts` | **新建**：`SessionMeta (sessionKind, lastToolPreset, createdBy)` + atomic write | ~75 |
| 9 | `lib/rpc-manager.ts` | `startRpcSession` revival 读 sidecar；fork 继承 meta；set_tools 同步更新 | ~30 |
| 10 | `lib/session-reader.ts` | `listAllSessions` 填充 `sessionKind`/`createdBy` | ~20 |
| 11 | `lib/tool-presets.ts` | `PRESET_WORKBENCH` 加入 `kernel_plot_render` | ~3 |
| 12 | `lib/plot-kernel-extension.ts` | **本地实现** `kernel_plot_render`；import `KernelLanguage` 从 kernel-lite-core；更新 prompt guidelines | ~160 |
| 13 | `lib/plot-prompt.ts` | workbench guideline：render vs run 使用指南 + render_plot() 签名提示 | ~35 |
| 14 | `lib/replay-token-store.ts` | **新建**：replay token issue/resolve/TTL（仅 annovibe） | ~50 |
| 15 | `lib/annovibe-settings.ts` | 新增 `saveFormat/dpi/width/height` | ~12 |
| 16 | `components/ImagePreviewWithSave.tsx` | **新建**：图片 + Save 控件 | ~200 |
| 17 | `components/ToolResultPreview.tsx` | 检测 `details.schema`，渲染 `ImagePreviewWithSave` | ~35 |
| 18 | `components/ToolCallContent.tsx` | 透传 `details` / `sessionId` / `saveDefaults` 到 `ToolResultPreview` | ~20 |
| 19 | `components/ToolCallPanel.tsx` | 接收并透传 `saveDefaults` | ~12 |
| 20 | `components/SessionSidebar.tsx` | workbench session visual 区分（基于 `sessionKind`） | ~18 |
| 21 | `components/AppShell.tsx` | Workbench launch prompt 更新 + saveDefaults 传 ChatWindow | ~20 |
| 22 | `hooks/useAgentSession.ts` | mount 时温和恢复（极端 mismatch 才修正） | ~18 |
| 23 | `app/api/plot-kernels/save/route.ts` | **新建**：Save API（replayToken → resolve → save） | ~55 |
| 24 | `app/api/agent/new/route.ts` | 创建 session 时写侧边 car meta | ~10 |
| 25 | `app/api/sessions/[id]/route.ts` | DELETE 时清理侧边 car meta | ~5 |
| 26 | `components/PlotKernelsConfig.tsx` | 新增保存默认值配置 UI | ~35 |

### pi-kernel-plot（warmplot）

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 27 | `src/index.ts` / `package.json` exports | 确保 `KernelLanguage` 从包根可 import（或标记为 known issue，本轮走 kernel-lite-core） | ~3 |

**总计**：~1245 行新代码，27 个文件

---

## 验收标准（最终版）

### Render

1. `kernel_plot_render` 在 annovibe `lib/plot-kernel-extension.ts` 本地注册，读 AnnoVibe settings
2. `PRESET_WORKBENCH` 包含 `kernel_plot_render`，launch prompt + plot prompt 同步更新
3. `render_plot()` API 有正式 R/Python 签名，prompt 中有示例
4. 自动捕获覆盖 `ggplot2 print.ggplot` 和 `plt.show()`（便利路径，非主承诺）
5. 其他绘图路径需显式 `render_plot()`

### Save

6. Save 目标源是 `render_plot()` 最后标记的对象，`gcf()`/`last_plot()` 仅作 fallback
7. Save 走 opaque `replayToken`，不传裸路径
8. Save API 不依赖 `AgentSessionWrapper` 存活（独立 token TTL）
9. v1 一次 render 最多一张图
10. Save UI 显示在 tool result image 上（不覆盖 assistant block image）

### 生命周期

11. sidecar metadata 存储 `sessionKind / lastToolPreset / createdBy`，原子写入
12. `set_tools` 成功后同步更新 `lastToolPreset`
13. Fork 继承 parent session meta
14. `startRpcSession` revival 读 sidecar，按 `lastToolPreset` 恢复
15. `useAgentSession` mount 时温和恢复（极端 mismatch 才修正）
16. Session delete 时清理 sidecar
17. 侧栏基于 `sessionKind` 显示 workbench visual indicator

### Helper 代码质量

18. R/Python helper 不会递归调用（reentrancy guard + 原始引用）
19. `__annovibe_last_save_target` 在 render 过程中正确维护，save 回放能定位目标对象
