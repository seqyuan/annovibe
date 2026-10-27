# Workbench Render & Save — Review Response + Lifecycle Design

## 概述

本文档合并两部分内容：
1. 对 `docs/workbench-render-save-design-review.md` 审核意见的逐条回应
2. 针对 "Workbench session 生命周期管理" 新需求的设计方案

---

# Part A: 审核回应

## A1. `render()` / `save()` 与 warm-state 的冲突

**审核意见**：`kernel_plot_render` 走 `runWorkerRuntime`，但 Workbench 核心前提是复用 warm runtime 保留跨 turn 内存态。用户先在 warm kernel 加载了大对象后，worker 里拿不到。

**回应**：同意。v1 范围应收缩。

调整后的 v1 语义：

```
kernel_plot_render → self-contained one-shot render
                     适用于：快速迭代调参改色，不需要依赖已有内存对象

kernel_plot_run   → warm-state run + file save
                     适用于：已加载大对象后的分析，需要持久化 artifacts
```

两者共存不冲突。AI 在 prompt 引导下自主选择：

| 场景 | 工具 |
|---|---|
| 独立调图（改配色、改 theme、改 bin width） | `kernel_plot_render` |
| 已加载 Seurat/h5ad 后的分析绘图 | `kernel_plot_run` |
| 最终保存出版级矢量图 | `kernel_plot_run` |

**后续演进**：如果 warm `render` 需求明确，可以在 kernel-lite-core 的 `render()` 里增加 `runtime: "kernel-lite"` 选项，让 render 复用 warm session。但 v1 不做。

---

## A2. pi-kernel-plot 包与 annovibe 本地扩展的注册关系

**审核意见**：当前会话真正注册的是 annovibe 本地 `lib/plot-kernel-extension.ts`，不是 `pi-kernel-plot` 包。只改包不会让 `kernel_plot_render` 出现在会话里。

**回应**：接受。修正方案：

**直接在 annovibe 本地扩展 `lib/plot-kernel-extension.ts` 中注册 `kernel_plot_render`**。

实现方式：

```ts
// lib/plot-kernel-extension.ts 中
// 新增导入 pi-kernel-plot 的 tools 构建函数（或直接本地写）
const tools = createKernelPlotTools(); // 调用包里的工具工厂（包含 render）

pi.registerTool(tools.run);
pi.registerTool(tools.render);    // NEW
pi.registerTool(tools.stop);
pi.registerTool(tools.artifacts);
pi.registerTool(tools.configure);
```

- `createKernelPlotTools()` 定义在 `pi-kernel-plot/src/tools.ts` 中，被 annovibe `lib/plot-kernel-extension.ts` import 调用
- 工具注册链路：`pi-kernel-plot/src/tools.ts` → `lib/plot-kernel-extension.ts` → `lib/rpc-manager.ts`(extensionFactories) → `createAgentSession()`
- annovibe 本地不需要重复包里的逻辑，只需 import 并注册

---

## A3. R / Python helper 递归调用死循环

**审核意见**：patch `print.ggplot` 后又在 patched 版本里 `print(plot)` → 递归；patch `savefig` 后在 `_render_plot` 里调用 `fig.savefig` → 递归。`before.plot.new` 全局 hook 风险大。

**回应**：必须改。修正后的 helper 设计：

### R helper（修正版）

```r
# --- auto-injected by kernel-lite-core render ---
library(base64enc)

# 保存原始方法引用，避免递归
if ("ggplot2" %in% .packages() || requireNamespace("ggplot2", quietly = TRUE)) {
  .__original_print_ggplot <- getFromNamespace("print.ggplot", "ggplot2")
  
  .__capture_plot <- function(plot, width = 800, height = 600, dpi = 100) {
    tmp <- tempfile(fileext = ".png")
    # 使用原始 print 方法而非 patched 版本，避免递归
    png(tmp, width = width, height = height, res = dpi, bg = "white")
    tryCatch(
      .__original_print_ggplot(plot),
      finally = dev.off()
    )
    raw <- readBin(tmp, "raw", file.info(tmp)$size)
    b64 <- base64encode(raw)
    unlink(tmp)
    meta <- sprintf('{"mime":"image/png","w":%d,"h":%d}', width, height)
    cat(sprintf("__ANNOVIBE_IMAGE__%s__%s__END__\n", meta, b64))
    invisible(plot)
  }
  
  # Hook: patch ggplot2 print to auto-capture（reentrancy guard）
  .__in_capture <- FALSE
  unlockBinding("print.ggplot", asNamespace("ggplot2"))
  assign("print.ggplot", function(x, ...) {
    if (.__in_capture) return(.__original_print_ggplot(x, ...))
    .__in_capture <<- TRUE
    on.exit({ .__in_capture <<- FALSE })
    .__original_print_ggplot(x, ...)
    .__capture_plot(x)
  }, envir = asNamespace("ggplot2"))
}
# --- end injected ---
```

### Python helper（修正版）

```python
# --- auto-injected by kernel-lite-core render ---
import io, base64, json

# 保存原始方法引用
import matplotlib.pyplot as _plt
_original_show = _plt.show
_original_savefig = _plt.Figure.savefig

# reentrancy guard
_in_capture = [False]

def _capture_plot(fig=None, width=800, height=600, dpi=100):
    if fig is None:
        fig = _plt.gcf()
    fig.set_size_inches(width / dpi, height / dpi)
    buf = io.BytesIO()
    # 调用 original savefig 而非 patched 版本
    _original_savefig(fig, buf, format='png', dpi=dpi,
                      bbox_inches='tight', facecolor='white', edgecolor='none')
    buf.seek(0)
    b64 = base64.b64encode(buf.read()).decode('ascii')
    buf.close()
    meta = json.dumps({"mime": "image/png", "w": width, "h": height})
    print(f"__ANNOVIBE_IMAGE__{meta}__{b64}__END__")

def _patched_show(*args, **kwargs):
    if _in_capture[0]:
        return _original_show(*args, **kwargs)
    _in_capture[0] = True
    try:
        _original_show(*args, **kwargs)
        _capture_plot()
    finally:
        _in_capture[0] = False

_plt.show = _patched_show
# --- end injected ---
```

**不 hook `before.plot.new`**，避免把 base R 的 `plot()` 非目标路径卷进来。

---

## A4. 每张图的 Save 回放定位

**审核意见**：多个 Save 按钮指向同一份 `replayContext`，最终只能保存最后一张图。

**回应**：v1 限制单图，并下沉 replay 信息到 image 级别。

### v1 约束

- `kernel_plot_render` 一次调用最多返回一张 inline image
- tool contract 明确写死：`kernrel_plot_render` generates one preview image per call

### image 级 replay token

```ts
// 每张 inline image 挂独立的 replay token
interface InlineImage {
  data: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  replayToken?: string;  // opaque token，服务端映射到具体回放上下文
}
```

服务端维护 `Map<replayToken, { scriptPath, outputDir, language, figureIndex }>`。

前端 Save 按钮提交 `replayToken + saveParams`，服务端按 token 定位含特定 `figureIndex` 的保存指令。

`save` 指令生成时带上 `figureIndex` 参数：

```r
# figureIndex=2: select the 2nd ggplot call
for (i in seq_len(2)) {
  if (i == 2) .__capture_plot(p, width = save_width, height = save_height)
}
```

---

## A5. Save API 的路径安全与 session 生命周期

**审核意见**：前端传来的绝对路径不可信；idle timeout 10min 后 `wrapper.destroy()`，再点旧消息上的 Save 会 404。

**回应**：改成 opaque token 方案。

### Save API 修正

```
POST /api/plot-kernels/save
body: {
  replayToken: string;         // opaque, 服务端 issue
  format: "png" | "pdf" | "svg";
  dpi: number;
  width: number;
  height: number;
}
```

### 服务端 replay token 管理

```ts
// lib/replay-token-store.ts
const replayStore = new Map<string, {
  scriptPath: string;
  outputDir: string;
  language: "r" | "python";
  figureIndex: number;
  createdAt: number;
}>();

// TTL: 30 min（超过 idle timeout 10min + 缓冲）
const REPLAY_TOKEN_TTL_MS = 30 * 60 * 1000;
```

- `render()` 完成后服务端生成 `replayToken`，记录上下文
- Save API 按 token 查找 → 校验 TTL → 生成 save 脚本 → 执行
- 不依赖 `AgentSessionWrapper` 是否还活着
- 每 5 分钟自动清理过期 token

### 安全边界

- `scriptPath` 必须是服务端 `render()` 时写入的已知路径
- `outputDir` 必须在服务端 tmp root 下
- 不让前端指定或回传任意路径

---

## A6. 前端集成点修正

**审核意见**：设计说在 `MessageView.tsx` 检测 `details.schema`，但实际 tool result 渲染链路经过 `ToolCallContent → ToolResultPreview → ToolCallPanel`，`ToolResultPreview` 拿不到 details 和 sessionId。

**回应**：在 `ToolResultPreview` 层集成。

### 修正后的 integration plan

实际 touched files：

| 文件 | 改动 |
|---|---|
| `lib/types.ts` | `ToolResultMessage.details` 类型扩展，`ImageContent` 增加 `renderMeta` |
| `components/ToolResultPreview.tsx` | 读 `details.schema`，匹配 `kernel-plot.render.v1` 时渲染 `ImagePreviewWithSave` |
| `components/ImagePreviewWithSave.tsx` | 新组件（不变） |
| `components/ToolCallPanel.tsx` | 透传 `sessionId` 和 `saveDefaults` 到 `ToolResultPreview` |
| `components/AppShell.tsx` | 读取 settings `saveDefaults` 传给 ChatWindow → ToolCallPanel |
| `lib/annovibe-settings.ts` | 新增 `saveFormat/dpi/width/height` |
| `components/PlotKernelsConfig.tsx` | 新增保存默认值配置 UI |

### 数据流

```
AppShell (settings.saveDefaults)
  → ChatWindow (props)
    → ToolCallPanel (props)
      → ToolResultPreview (props: sessionId, saveDefaults, details)
        → ImagePreviewWithSave (props: imageData, replayToken, saveDefaults)
```

---

## A7. 工具未加入 Workbench preset，模型不会主动用

**审核意见**：`PRESET_WORKBENCH` 只有 `kernel_plot_run / stop / artifacts`，新工具不会生效。提示词也偏向老工具。

**回应**：同步更新。

### 改动清单

1. **`lib/tool-presets.ts`**：`PRESET_WORKBENCH` 中加入 `"kernel_plot_render"`
2. **`components/AppShell.tsx`**：Workbench 启动 prompt 更新，同时点名 `kernel_plot_render` 和 `kernel_plot_run`
3. **`lib/plot-prompt.ts`**：Workbench guideline 更新，指导模型何时用哪个工具
4. **`lib/plot-kernel-extension.ts`**：prompt guidelines 同步更新

### Workbench 启动 prompt 草案

```
Workbench session start.

Use kernel_plot_render for quick iterative plotting — images render inline
without writing to disk. Use kernel_plot_run for final artifact saves or
when the plot depends on objects already loaded in the warm kernel memory.

First, verify inputs and prepare the session for iterative analysis.
Keep the first response concise and operational.
```

---

# Part B: Workbench Session 生命周期管理

## 问题诊断

用户场景：

```
1. Launch Workbench → 创建 workbench session (id=abc123, tools=workbench)
2. 和 AI 对话，画了几张图
3. 点击侧栏另一个 Session → 切换到普通 chat
4. 想回到 workbench session

当前体验：
- 侧栏能找到 session abc123，点击可打开
- 但如果 AgentSessionWrapper 已被 idle timeout 销毁（10min）
  → startRpcSession(abc123) 被调用时没有传 toolNames
  → 工具回退到 DEFAULT_ACTIVE_TOOL_NAMES = PRESET_FULL
  → session 的工具预设从 workbench 变成了 full
  → 用户看不到 workbench 按钮（顶部按钮变灰），kernel_plot_* 工具不在
- 而且 session 在侧栏没有 visual indicator 表示它是 workbench 会话
```

**根因**：

1. **工具预设信息丢失**：`startRpcSession()` 的 `toolNames` 参数只在初次创建时传入，revival 时不传 → 回退到默认
2. **元数据未持久化**：workbench 创建时的 `sessionName` 写入了 `.jsonl` 的 `session_info` 行，但 `toolPreset` 没写入
3. **侧栏无区分**：SessionInfo 没有字段指示该 session 是 workbench 模式

## 设计方案

### B1. Session 级别的 toolPreset 持久化

在 session 的 `.jsonl` 文件 header 中记录初始 `toolPreset`。

**方案选择**：pi 的 SessionManager 已经在 header 中支持了若干字段：

```jsonl
{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"/path","parentSession":"..."}
```

最轻量的方式：在 header 的 JSON 对象中增加 `toolPreset` 字段：

```jsonl
{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"/path","parentSession":"...","toolPreset":"workbench"}
```

这需要 pi-core（`@earendil-works/pi-coding-agent`）的 `SessionManager` 支持 header 中的自定义字段。如果不改 pi-core，可以用 `session_info` 行来存储：

```jsonl
{"type":"session_info","id":"8hex","parentId":"8hex","name":"Workbench · R","toolPreset":"workbench"}
```

**推荐方案**：用 `session_info` 的 `name` + 新增的 `toolPreset` 字段。因为 pi-core 的 `session_info` 是一个通用的 key-value entry，通常可以写自定义字段。

**创建时写入**（在 `POST /api/agent/new` 中）：

```ts
if (typeof sessionName === "string" && sessionName.trim()) {
  const sm = SessionManager.open(session.sessionFile);
  // 附加 toolPreset 到 session_info
  sm.appendSessionInfo(sessionName.trim(), { toolPreset: "workbench" });
}
```

**Revival 时读取**（在 `startRpcSession` 中）：

```ts
export async function startRpcSession(
  sessionId: string,
  sessionFile: string,
  cwd: string,
  toolNames?: string[]
) {
  // ...
  
  // 如果调用方没有指定 toolNames，从 session file 中读取
  if (!toolNames && sessionFile) {
    const sm = SessionManager.open(sessionFile);
    const sessionInfo = getLastSessionInfo(sm); // 读取最后一条 session_info
    if (sessionInfo?.toolPreset) {
      toolNames = getToolNamesForPreset(sessionInfo.toolPreset);
    }
  }
  
  const startupToolNames = filterAvailableStartupToolNames(toolNames, agentDir);
  // ...
}
```

### B2. SessionInfo 类型扩展

`lib/types.ts` 中 `SessionInfo` 增加字段：

```ts
export interface SessionInfo {
  // ... existing ...
  /** 创建时指定的 tool preset */
  toolPreset?: ToolPreset;
  /** 是否 workbench 会话 */
  isWorkbench?: boolean;
}
```

`lib/session-reader.ts` 的 `listAllSessions()` 中解析 `session_info`：

```ts
// 解析每个 session 的最后一条 session_info 获取 name 和 toolPreset
const sessionInfoEntry = entries.findLast(e => e.type === "session_info");
return {
  // ...
  name: sessionInfoEntry?.name ?? undefined,
  toolPreset: sessionInfoEntry?.toolPreset as ToolPreset | undefined,
  isWorkbench: sessionInfoEntry?.toolPreset === "workbench",
};
```

### B3. 侧栏视觉区分

`components/SessionSidebar.tsx` 中 workbench session 行增加图标/颜色区分：

```tsx
{session.isWorkbench && (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" 
       stroke="var(--accent)" strokeWidth="2" strokeLinecap="round">
    <path d="M4 19V5" />
    <path d="M4 19h16" />
    <path d="m7 16 3-5 4 3 4-7" />
  </svg>
)}
<span style={{ color: session.isWorkbench ? "var(--accent)" : undefined }}>
  {session.name ?? "Untitled"}
</span>
```

效果：workbench session 带蓝色图表图标，名称蓝色高亮。

### B4. 顶部 Workbench 按钮的行为增强

当前顶部 Workbench 按钮只有单一行为：打开 Launcher。

增强为：

```
┌──────────────────────────┐
│ Workbench            [▼] │  ← 蓝色（toolPresetIsWorkbench 时）
└──────────────────────────┘
       │
       ▼ 点击展开下拉（如果有活跃 workbench session）
┌──────────────────────────┐
│ │ 图表  Workbench · R     │  ← 点击切回已有 workbench
│ │      2 hours ago        │
│ ├─────────────────────── │
│ │ +  New Workbench        │  ← 打开 Launcher
└──────────────────────────┘
```

**实现**：

```tsx
// AppShell.tsx
const [workbenchSessions, setWorkbenchSessions] = useState<SessionInfo[]>([]);

// 从侧栏数据中过滤 workbench session
useEffect(() => {
  // sidebar 数据定期刷新（现在 15s），这里取最新
  // 可以通过一个 shared state 或直接 fetch /api/sessions
}, [/* ... */]);
```

### B5. 切换到已有 Workbench Session 时的工具恢复

当用户点击侧栏的 workbench session 或通过顶部按钮切换：

```ts
const handleSwitchToWorkbench = useCallback((sessionId: string) => {
  // 同 handleSelectSession，但确保 toolPreset 被正确恢复
  handleSelectSession(workbenchSession, true);
}, []);
```

`handleSelectSession` 调用 `router.replace(?session=...)` → ChatWindow 卸载旧 session 并加载新 session → `useAgentSession` 的 mount effect 触发：

```ts
// useAgentSession.ts - mount effect
useEffect(() => {
  if (session) {
    void (async () => {
      const agentState = await loadSession(session.id, true, true);
      if (sessionIdRef.current !== session.id) return;
      await loadTools(session.id);  // ← 这里 get_tools 回来的工具
  
      // 如果工具不对（不是 workbench preset），发送 set_tools 修正
      const loadedPreset = getPresetFromToolEntries(tools);
      if (session.toolPreset === "workbench" && loadedPreset !== "workbench") {
        const toolNames = getToolNamesForPreset("workbench");
        await sendAgentCommand(session.id, { type: "set_tools", toolNames });
      }
      // ...
    })();
  }
}, [/* ... */]);
```

### B6. AgentSessionWrapper 的 idle timeout 行为调整

当前：idle 10min → `destroy()` → wrapper 从 registry 移除 → 下次访问重新创建 → toolNames 丢失。

改进：idle timeout 触发时，不直接 destroy，而是先保存状态标志，然后在重新创建时恢复：

```ts
// rpc-manager.ts
private resetIdleTimer(): void {
  if (this.idleTimer) clearTimeout(this.idleTimer);
  this.idleTimer = setTimeout(() => {
    if (this.isBusy()) {
      this.resetIdleTimer();
      return;
    }
    // Graceful: persist state before destroy
    this.destroy();
  }, 10 * 60 * 1000);
}

// startRpcSession 中同步读取 session file 的 toolPreset
// （见 B1 的 revival 逻辑）
```

### B7. 完整生命周期状态机

```
                         Launch Workbench
                              │
                              ▼
                    ┌──────────────────┐
                    │  CREATING         │
                    │  POST /agent/new  │
                    │  + toolPreset     │
                    │  + sessionName     │
                    └──────┬───────────┘
                           │ sessionId returned
                           ▼
                    ┌──────────────────┐
                    │  ACTIVE           │
                    │  wrapper alive    │
                    │  tools=workbench  │
                    │  kernel warm      │
                    └──┬────┬──────┬───┘
          switch away │    │      │ user clicks sidebar
                      │    │      │ → handleSelectSession
                      ▼    │      ▼
              ┌──────────┐│┌──────────────────┐
              │ OTHER    │││ REVIVED           │
              │ SESSION  │││ startRpcSession()  │
              │ ACTIVE   │││ + read toolPreset  │
              └──────────┘││ from session_info  │
                          │└──────────────────┘
                    10min idle timeout
                          │
                          ▼
              ┌───────────────────┐
              │ DORMANT            │
              │ wrapper destroyed  │
              │ session file       │
              │   in .jsonl        │
              │ toolPreset saved   │
              │   in session_info  │
              └───────────────────┘
```

---

# Part C: 修订后的实现计划

## C1. kernel-lite-core（warmplot）

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 1 | `src/types.ts` | 新增 `InlineImage`, `ExecuteRenderInput/Result`, `ExecuteSaveInput/Result` | ~80 |
| 2 | `src/render-helpers.ts` | R/Python helper 生成 + reentrancy guard | ~150 |
| 3 | `src/marker-parser.ts` | stdout `__ANNOVIBE_IMAGE__` 标记解析 | ~40 |
| 4 | `src/core.ts` | 新增 `render()` 方法（worker-only v1） | ~80 |
| 5 | `src/save-runner.ts` | 新增 `save()` + `generateSaveDirective` + replay token store | ~120 |
| 6 | `src/index.ts` | 导出新 API | ~10 |

## C2. pi-kernel-plot（warmplot）

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 7 | `src/types.ts` | 新增 `InlineImage`, `KernelPlotRenderDetails` | ~40 |
| 8 | `src/tools.ts` | 新增 `kernel_plot_render` 工具定义 | ~100 |
| 9 | `extensions/kernel-plot.ts` | 注册 render 工具 | ~5 |

## C3. annovibe

| # | 文件 | 改动 | 行数 |
|---|---|---|---|
| 10 | `lib/tool-presets.ts` | `PRESET_WORKBENCH` 加入 `kernel_plot_render` | ~3 |
| 11 | `lib/plot-kernel-extension.ts` | import + 注册 `kernel_plot_render`；更新 prompt guidelines | ~30 |
| 12 | `lib/plot-prompt.ts` | workbench guideline 更新：render vs run 使用指南 | ~30 |
| 13 | `lib/types.ts` | `SessionInfo.toolPreset/isWorkbench`, `ImageContent.renderMeta` | ~15 |
| 14 | `lib/session-reader.ts` | 解析 `session_info.toolPreset`，填充 `SessionInfo` | ~25 |
| 15 | `lib/rpc-manager.ts` | `startRpcSession()`  revival 时读取 toolPreset | ~20 |
| 16 | `lib/replay-token-store.ts` | 新建：replay token 生命周期管理 | ~50 |
| 17 | `lib/annovibe-settings.ts` | 新增 `saveFormat/dpi/width/height` 字段 | ~15 |
| 18 | `components/ImagePreviewWithSave.tsx` | 新建组件 | ~220 |
| 19 | `components/ToolResultPreview.tsx` | 检测 `details.schema` → 渲染 `ImagePreviewWithSave` | ~40 |
| 20 | `components/ToolCallPanel.tsx` | 透传 `sessionId` + `saveDefaults` | ~20 |
| 21 | `components/SessionSidebar.tsx` | workbench session 视觉区分 | ~20 |
| 22 | `components/AppShell.tsx` | 顶部 Workbench 按钮增强（下拉 + 切回） | ~80 |
| 23 | `components/AppShell.tsx` | Workbench launch prompt 更新 | ~20 |
| 24 | `components/ChatWindow.tsx` | toolPreset 恢复逻辑（set_tools if mismatch） | ~20 |
| 25 | `hooks/useAgentSession.ts` | mount 时检查并恢复 toolPreset | ~20 |
| 26 | `app/api/plot-kernels/save/route.ts` | Save API（token-based） | ~55 |
| 27 | `app/api/agent/new/route.ts` | 创建 session 时写 `session_info.toolPreset` | ~10 |
| 28 | `components/PlotKernelsConfig.tsx` | 新增保存默认值配置 UI | ~40 |

**总计**：~1330 行新代码，28 个改动文件

---

# Part D: 验收标准

### Render & Save

1. `kernel_plot_render` 工具可用，AI 调用后图片直接出现在聊天界面（不写项目目录）
2. `PRESET_WORKBENCH` 包含 `kernel_plot_render`，Workbench 启动 prompt 引导模型使用
3. 图片 hover 显示 Save 控件：格式下拉、DPI/宽高输入
4. 点击 Save → 服务端按 replayToken 定位 → 回放脚本 → 保存 → 显示路径
5. Save API 不依赖前端传来的绝对路径，不依赖 wrapper 是否还活着
6. v1 限制一次 render 最多一张图
7. R/Python helper 不会递归调用死循环

### Lifecycle Management

8. Workbench session 创建时 `toolPreset="workbench"` 写入 `session_info`
9. 侧栏 workbench session 显示蓝色图表图标 + 蓝色名称
10. 从侧栏点击 workbench session 后，工具预设自动恢复为 workbench
11. `AgentSessionWrapper` 被 idle timeout 销毁后 revival，`startRpcSession` 自动从 session file 读取 toolPreset 并恢复工具
12. 顶部 Workbench 按钮支持下拉切回到已有 workbench session
13. 从任意 session 切换到 workbench session 后，顶栏按钮变蓝
