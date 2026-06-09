# Workbench Render & Save — Review

## 结论

这版设计的目标是对的，但按当前文档直接实现，风险比较高。我不建议按文档原样开工，至少有几个阻断问题需要先收敛，否则很容易做出一条和现有 Workbench 架构不兼容、且前后端都难以兜住的分支。

## Findings

### 1. `render()` / `save()` 走 worker 回放，和现有 Workbench 的 warm-state 模型冲突

- 设计里 `kernel_plot_render` 明确走 `runWorkerRuntime()`，`save()` 也是把脚本回放一遍再补 save directive：`docs/workbench-render-save-design.md:24-49`, `269-402`。
- 但现有 Workbench 设计的核心前提是复用 warm runtime，并保留跨 turn 的 R/Python 内存态：`docs/workbench-design.md:11-12`, `81-94`。当前本地 prompt 也是按这个假设写的：`lib/plot-kernel-extension.ts:28-39`。
- 这会直接导致两个问题：
  - 用户先在 warm kernel 里加载了大对象，下一轮如果 agent 改用 `kernel_plot_render`，worker 里拿不到这些内存对象。
  - “预览满意后再 Save”的回放也只知道当前脚本，不知道之前 warm session 里已经存在的对象，很多图会在 save 时失败。

建议：

- 如果目标是 Workbench 主工作流，`render` 不能是纯 worker-only 语义，至少要能复用当前 `ownerId + language` 对应的 warm session。
- 如果短期做不到，就把 v1 范围收窄为“仅支持 self-contained one-shot plotting script”，不要把它包装成通用的 Workbench 迭代绘图路径。

### 2. 文档假设改 `pi-kernel-plot` 就能生效，但 AnnoVibe 当前实际注册的是本地扩展

- 设计把 Layer 2 放在 `../warmplot/packages/pi-kernel-plot/`，同时把“不修改 annovibe 的 `plot-kernel-extension.ts`”列为 non-goal：`docs/workbench-render-save-design.md:58-63`, `575-586`, `771-772`。
- 但当前会话启动时真正注册的是 AnnoVibe 本地扩展，不是包里的 extension：`lib/rpc-manager.ts:697-704`。
- `@seqyuan/pi-kernel-plot` 目前只被用来补 skill path，不会自动把工具注册进当前 session：`lib/rpc-manager.ts:697-703`。

这意味着：

- 只改 `pi-kernel-plot`，当前 AnnoVibe 会话里依然不会出现 `kernel_plot_render`。
- “不改 annovibe `plot-kernel-extension.ts`”和当前架构是矛盾的。

建议：

- 二选一先定清楚：
  - 要么把 AnnoVibe 改成真正消费包里的 extension。
  - 要么直接在 `lib/plot-kernel-extension.ts` 里加 `kernel_plot_render`，并接受前端/预设/提示词都要在 AnnoVibe 本地一起改。

### 3. R / Python helper 方案按文档写会递归调用，存在明显死循环风险

- R helper 里把 `print.ggplot` patch 了之后，又在 `.render_plot()` 里 `print(plot)`：`docs/workbench-render-save-design.md:190-203`。这会再次进入 patched `print.ggplot`。
- Python helper 里把 `Figure.savefig` patch 了之后，`_render_plot()` 里又调用 `fig.savefig(...)`：`docs/workbench-render-save-design.md:226-239`。这会再次进入 patched `savefig`。

这不是边角问题，是直接会炸的实现路径。

建议：

- helper 里必须区分“原始方法”和“采集方法”，并加 reentrancy guard。
- Python 侧至少要让 `_render_plot()` 调用未 patch 的原始 `savefig`。
- R 侧不要让 patched `print.ggplot` 再走回 `print(plot)`；更稳的是单独走临时 device + 原始 print 路径。
- `before.plot.new` 这类全局 hook 也要非常谨慎，它很容易把非目标绘图路径一起卷进来。

### 4. “每张图都有 Save 按钮”这个产品行为，目前没有 image-level 的回放定位信息

- 设计要求每张 inline image 都挂 Save 控件：`docs/workbench-render-save-design.md:35-49`, `631-647`。
- 但 `replayContext` 只有一份 `{ scriptPath, outputDir, language }`：`docs/workbench-render-save-design.md:91-96`, `464-469`。
- `save()` 最终保存的是 `last_plot()` / `plt.gcf()`：`docs/workbench-render-save-design.md:383-401`。

如果一次 render 产生多张图：

- 多个 Save 按钮会指向同一份 replay context。
- 最终大概率只能保存“最后一张图”或“当前 figure”，而不是用户点的那一张。

建议：

- 要么 v1 明确限制一次 render 只支持单图，并在 tool contract 里写死。
- 要么把 replay 信息下沉到 image 级别，例如 `imageId` / `figureIndex` / `saveToken`，Save API 也按 image 维度保存，而不是按整段 script 保存。

### 5. `POST /api/plot-kernels/save` 直接信任前端传来的绝对路径，接口既脆弱也不安全

- 设计里的 Save API 直接从浏览器接收 `scriptPath`, `outputDir`, `language`, `sessionId`，然后调用 `core.save()`：`docs/workbench-render-save-design.md:649-695`。
- 当前 `AgentSessionWrapper` 空闲 10 分钟就会销毁：`lib/rpc-manager.ts:155-163`。而现有 `/api/agent/[id]` 已经专门做了“wrapper 不在时按 session file 重启”的兼容：`app/api/agent/[id]/route.ts:25-52`。

这里有两个问题：

- 脆弱性：用户刷新页面或过了 idle timeout 后，再点旧消息上的 Save，很可能因为 wrapper 不活着而直接 404。
- 安全边界：服务端不应该直接信任前端传来的任意绝对路径，哪怕这些路径最初是工具结果吐给前端的。

建议：

- 不要让前端直接回传 `scriptPath/outputDir` 作为权威输入。
- 更稳的做法是服务端保存一个 `replayId -> replayContext` 映射，前端只提交 `sessionId + toolCallId + imageId` 或一个 opaque `replayId`。
- 如果一定要走路径，也至少要做服务端校验，确保它在受控 tmp root 下，并且确实属于当前 session / 当前 tool result。
- Save 是否允许执行，不要只依赖“wrapper 当前是否还活着”。

### 6. 前端集成点写错了，实际落地面会比文档大

- 设计说“在 `MessageView.tsx` 里检测 `details.schema` 然后替换 `<img>`”：`docs/workbench-render-save-design.md:697-716`。
- 但当前 tool result 的渲染链路实际上是：
  - `components/MessageView.tsx`
  - `components/MessageViewBlocks.tsx`
  - `components/ToolCallPanel.tsx`
  - `components/ToolCallContent.tsx`
  - `components/ToolResultPreview.tsx`
- `details` 现在挂在 `ToolResultMessage.details` 上：`lib/types.ts:79-87`。`ToolResultPreview` 目前也拿不到 `details` 或 `sessionId`：`components/ToolResultPreview.tsx:232-275`。
- 另外，设计里往 image block 塞了 `renderMeta`：`docs/workbench-render-save-design.md:547-557`，但当前前端 `ImageContent` 类型没有这个字段：`lib/types.ts:24-35`。

建议：

- 前端应当在 `ToolCallOutput` / `ToolResultPreview` 这一层判断 `details.schema`，而不是在 `MessageView` 顶层硬插。
- 实现计划需要把这些实际 touched files 加进去，不然估时会明显偏低：
  - `components/ToolCallContent.tsx`
  - `components/ToolResultPreview.tsx`
  - `components/ToolCallPanel.tsx`（如果要传更多上下文）
  - `lib/types.ts`
  - `app/api/settings/route.ts`
  - `components/PlotKernelsConfig.tsx`
  - `components/AppShell.tsx`

### 7. 即使工具实现出来，当前 Workbench preset 和提示词也不会主动把模型导向 `kernel_plot_render`

- 当前 Workbench preset 只有 `kernel_plot_run`, `kernel_plot_stop`, `kernel_plot_artifacts`：`lib/tool-presets.ts:15`。
- Workbench 启动 prompt 也是显式点名这三个工具：`components/AppShell.tsx:105-130`。
- 当前本地 Workbench prompt guideline 也在持续强化“用 `kernel_plot_run` 并把文件保存到磁盘”：`lib/plot-kernel-extension.ts:28-39`。

所以即便后端把 `kernel_plot_render` 做出来了：

- fresh workbench session 默认也未必能用到这个工具。
- 模型大概率仍会优先走老的 `kernel_plot_run` 路径。

建议：

- 把 `kernel_plot_render` 加进 `PRESET_WORKBENCH`。
- 同步更新本地 launcher prompt、plot prompt guideline，以及任何“Workbench 模式”的文案偏置。
- 不然这个功能大概率只能靠用户手动 steer，达不到“自动产出预览”的目标。

## 建议的收敛方向

如果要把这版设计改成可实施方案，我建议先收敛成下面这个顺序：

1. 先决定 `render` 是不是要支持 warm-state。
2. 如果支持 warm-state，就不要把 v1 建在纯 worker replay 上。
3. 先在 AnnoVibe 本地扩展里把工具 wiring 跑通，再考虑是否回迁到 `pi-kernel-plot` 包。
4. v1 最好先限制单图保存，避免一上来就掉进 multi-figure replay 的坑。
5. Save API 改成提交 opaque replay handle，不要提交裸路径。
6. 前端集成从 `ToolResultPreview` 这一层设计，而不是从 `MessageView` 顶层设计。

## Overall

这份设计最需要先修正的，不是 UI 细节，而是三件事：

- `render/save` 和 Workbench warm runtime 的关系
- `kernel_plot_render` 在 AnnoVibe 当前 extension 架构里到底怎么注册
- Save contract 到底是“按脚本”还是“按图片实例”

这三件事定清楚以后，剩下的组件和设置改动才是机械实现。
