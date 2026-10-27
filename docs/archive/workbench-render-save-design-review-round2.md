# Workbench Render & Save — Review Round 2

## 结论

这版回应比上一版明显收敛了，尤其是接受了 worker-only v1、opaque replay token、前端集成点下沉、以及 Workbench preset/prompt 需要同步更新这几件事，方向上是进步的。

但按当前回应文档，仍然不建议直接开工。还剩几处关键设计点没有闭合，其中有两处会直接导致“设计看起来合理，但按现有代码做不出来或做出来后行为不对”。

## Findings

### 1. `session_info.toolPreset` 的持久化方案目前站不住，因为现有 `SessionManager` 并不支持这样写

- 回应文档把 lifecycle 设计建立在“创建时把 `toolPreset` 写进 `session_info`，revival 时再读回来”上：`docs/workbench-render-save-design-response1.md:338-395`, `642-645`。
- 但当前安装的 `@earendil-works/pi-coding-agent` 里，`SessionManager.appendSessionInfo()` 的签名只有一个 `name: string` 参数：`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.d.ts:210`，实现里也只会写 `{ type: "session_info", name }`：`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js:683-692`。
- 当前 AnnoVibe 也确实是按这个 API 在用：`app/api/agent/new/route.ts:62-65`, `app/api/sessions/[id]/route.ts:101`。

这意味着回应文档里的这段伪代码：

- `sm.appendSessionInfo(sessionName.trim(), { toolPreset: "workbench" })`

在当前依赖版本上并不存在对应接口，不能直接实现。

更重要的是，`SessionManager.listAll()` / 当前 `lib/session-reader.ts` 只把 `session_info.name` 透出来，并不会自动保留你额外塞进去的未知字段：`lib/session-reader.ts:12-33`，`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js:340-380`。

建议：

- 先明确真正的持久化载体，不要在文档里继续把 `session_info.toolPreset` 当成已成立前提。
- 可行路径只有三类：
  - 改 upstream `pi-coding-agent`，正式扩展 `session_info` schema 和 `SessionManager` API。
  - AnnoVibe 自己写自定义 entry，例如 `custom` / `custom_message`，再由本地 `session-reader` 解析。
  - 不写 session file，改为 AnnoVibe 自己维护 sidecar metadata。

在这件事定清楚前，B1/B2/B5/B7 整段生命周期设计都还是悬空的。

### 2. “直接复用 `pi-kernel-plot` 的 `createKernelPlotTools()`”会回退 AnnoVibe 当前本地定制，不是无损替换

- 回应里建议在本地 `lib/plot-kernel-extension.ts` 中 import 包里的 `createKernelPlotTools()` 并注册：`docs/workbench-render-save-design-response1.md:47-65`。
- 这条线表面上解决了“本地扩展才是真正注册入口”的问题，但它忽略了当前本地扩展并不只是个薄壳。
- 现有 AnnoVibe 本地扩展至少有两类包版本没有的定制：
  - 它用 `readAnnoVibeSettings().plotIdleTimeoutMs` 控制 `createKernelLiteCore({ policy: { idleTimeoutMs } })`：`lib/plot-kernel-extension.ts:44-54`。
  - 它的 prompt guidelines 和结果文案都已经按 AnnoVibe 当前 Web UI 做过调整，比如“web chat 可 inline 渲染图片”、“不要说图不能展示”：`lib/plot-kernel-extension.ts:28-39`。
- 而当前 npm 包里的 `createKernelPlotTools()` 走的是包内 `getKernelLiteCore()`，不会读 AnnoVibe settings：`node_modules/@seqyuan/pi-kernel-plot/dist/src/core-adapter.js:1`；prompt guideline 也还是旧版、没有这些本地文案：`node_modules/@seqyuan/pi-kernel-plot/dist/src/prompt.js:1`。

这意味着如果按回应文档直接“改成本地 import 包工具工厂”：

- 你会把 AnnoVibe 当前已存在的 idle-timeout 定制回退掉。
- 你会把本地 prompt 文案回退到包版本。
- 文档里同时又说要继续在本地 `lib/plot-kernel-extension.ts` 更新 prompt guideline：`docs/workbench-render-save-design-response1.md:288-291`, `605-606`，这和“直接复用包工厂、不重复本地逻辑”本身是冲突的。

建议：

- 二选一，不要混着说：
  - 要么明确“AnnoVibe 继续维护本地工具定义”，把 `kernel_plot_render` 也本地加进去。
  - 要么先把 AnnoVibe 的 idle-timeout 和 prompt 定制上移到 `pi-kernel-plot` 包，再切成本地只负责注册。

在没处理这层差异前，“本地只 import 并注册”不是一个无风险修正。

### 3. v1 虽然限制单图，但“自动捕获标准绘图代码”的承诺仍然过强，当前 helper 只覆盖了很窄的一部分脚本

- 回应修复了递归问题，这是对的：`docs/workbench-render-save-design-response1.md:69-157`。
- 但它仍然保留了“AI 写标准绘图代码，不需要显式调用 helper”的产品承诺：`docs/workbench-render-save-design.md:157-163`，而回应没有真正收窄这一点。
- 现有修正版 helper 实际上主要覆盖：
  - R: `ggplot2::print.ggplot`
  - Python: `plt.show()`
- 这依然漏掉很多常见情况：
  - Python 脚本常常根本不调用 `plt.show()`，而是只构造 figure，最后一行是 `fig` 或 `ax`，甚至什么都不返回。
  - 回应里把对 `Figure.savefig` 的 hook 完全去掉了：`docs/workbench-render-save-design-response1.md:115-155`。这虽然避开了递归，但也意味着“用户代码里显式 `savefig()` 时顺带抓预览”这个能力消失了。
  - R 里 base plotting、ComplexHeatmap、patchwork、grid 图形对象都不在这个覆盖面内。

建议：

- 文档里不要再把 v1 描述成“标准绘图代码自动预览”。
- 更准确的范围应该写成：
  - v1 主要支持 `ggplot2` 和 `matplotlib.pyplot.show()` 驱动的 one-shot 预览。
  - 其他绘图路径要么不保证自动捕获，要么要求模型显式调用一个 helper。

如果不收窄这段承诺，验收时会出现“设计上说可自动预览，实际大半脚本都不触发”的落差。

### 4. `replayToken + figureIndex` 的设计已经收窄到单图，但 `figureIndex` 仍然没有可靠来源，当前文档给的保存示例不成立

- 回应已经接受“v1 一次 render 最多一张图”，这是正确收敛：`docs/workbench-render-save-design-response1.md:165-197`, `637`。
- 但它又同时引入 `figureIndex`，并说服务端保存 `Map<replayToken, { scriptPath, outputDir, language, figureIndex }>`：`docs/workbench-render-save-design-response1.md:185-187`, `221-229`。
- 问题是，在当前 helper 方案下并没有稳定的“第几张图”来源：
  - R helper 只是 patch `print.ggplot` 时抓一张图，并没有维护 figure counter。
  - Python helper 只是 `plt.show()` 后抓当前 figure，也没有维护 figure counter。
- 文档里给的保存示例：
  - `for (i in seq_len(2)) { if (i == 2) .__capture_plot(...) }`

这不是一个可执行的 replay 策略，因为回放脚本里并没有一个可枚举的“第 2 次绘图对象流”可以这样重放。

建议：

- 既然 v1 已经限制单图，就先彻底删掉 `figureIndex` 这层抽象。
- v1 的 `replayToken` 直接对应“这次 render 产生的唯一 preview”，不要再伪装成未来多图保存合同已经设计好了。

### 5. 前端集成路径仍少写了一段关键链路：assistant block 自己的 `image` 也会单独渲染

- 回应已经把主要集成点从 `MessageView` 修正到 `ToolResultPreview`，这比上一版对：`docs/workbench-render-save-design-response1.md:248-276`。
- 但当前消息渲染里，assistant block 的 `image` 会先在 `MessageViewBlocks.tsx` 直接走 `ImagePreviewGrid`：`components/MessageViewBlocks.tsx:58-60`。
- tool result 的图片则会在 `ToolCallContent.tsx -> ToolResultPreview.tsx` 路径下渲染：`components/ToolCallContent.tsx:151-166`, `components/ToolResultPreview.tsx:232-275`。

如果未来 `kernel_plot_render` 的 tool content 是“text + image”块并作为 tool result 挂在 tool call 下，那当前回应的路径基本够用；但如果后续想把某些图片直接作为 assistant block 渲染，Save UI 仍然不会出现。

这不是当前版本的阻断问题，但建议文档里明确：

- v1 Save UI 只覆盖 tool result image，不覆盖 assistant 普通 image block。

否则后面很容易出现实现和预期不一致的争论。

### 6. 生命周期部分新增了很多 UI 行为，但仍然没有解释“为什么一定要做顶栏下拉切回”，这会扩大这次改动面

- 回应里的 Part B 已经从原始 render/save 方案扩展到完整的 session lifecycle 和顶栏 Workbench dropdown：`docs/workbench-render-save-design-response1.md:444-475`, `628-646`。
- 当前实际代码里，侧栏 session 选择已经很直接，`handleSelectSession()` 也足够简单：`components/AppShell.tsx:373-391`。
- 顶栏 Workbench 按钮现在只是 launcher / runtime indicator：`components/AppShell.tsx:949-977`。

这意味着新增顶栏下拉不是修复 render/save 的必要条件，而是额外的产品扩展。它会平白增加：

- `AppShell` 顶栏交互状态复杂度
- session list 额外拉取/同步
- 与 sidebar 选择状态的重复入口

建议：

- 把 lifecycle 里的“toolPreset 恢复”和“sidebar 视觉区分”保留。
- 把“顶栏下拉切回已有 Workbench session”从本轮范围里拿掉，除非这是单独确认过的产品需求。

当前文档把它和 render/save 绑定在一起，会把一次本来就不小的改动继续放大。

## 已改善的点

下面这些点我认为回应已经明显比上一版更合理：

- 接受 `kernel_plot_render` v1 是 worker-only one-shot，不再假装它天然兼容 warm-state：`docs/workbench-render-save-design-response1.md:13-38`
- 接受 opaque `replayToken`，不再让前端回传裸路径：`docs/workbench-render-save-design-response1.md:200-245`
- 接受单图约束，避免多图 Save contract 直接炸开：`docs/workbench-render-save-design-response1.md:161-197`
- 接受前端集成要落在 `ToolResultPreview` / `ToolCall` 路径，而不是 `MessageView` 顶层：`docs/workbench-render-save-design-response1.md:248-276`
- 接受 `PRESET_WORKBENCH`、launcher prompt、plot prompt 都要同步更新：`docs/workbench-render-save-design-response1.md:280-304`
- helper 递归死循环问题已经被正面修掉：`docs/workbench-render-save-design-response1.md:69-157`

## 建议

如果要继续推进，我建议先把文档再收一轮，至少补齐这三个决定：

1. `toolPreset` 到底持久化到哪里。
2. `kernel_plot_render` 是继续本地实现，还是先把 AnnoVibe 的本地定制上移到 `pi-kernel-plot` 后再复用包工厂。
3. v1 的自动捕获范围到底写多窄，避免承诺超过 helper 实际覆盖面。

在这三点没定清之前，我不建议按当前 response1 直接拆任务开做。
