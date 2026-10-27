# Workbench Render & Save — Review Response Round 5

## 概述

本文档响应 review 对 response4 的 4 条阻断级问题 + 3 条实现级风险。该版完成最后一轮 contract 闭合。

---

## 阻断修复

### 1. `saveTargetKind` 跨进程传递

**问题**：`.__annovibe_last_save_target_kind` 只在 R/Python 进程内，TypeScript 无法读取。

**修正**：把 `saveTargetKind` 放入 `__ANNOVIBE_IMAGE__` meta JSON，随 base64 一起传回 TS。

#### marker 协议（唯一 marker）

```text
__ANNOVIBE_IMAGE__{"mime":"image/png","w":800,"h":600,"saveTargetKind":"object"}__BASE64STRING__END__
```

meta JSON 字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `mime` | string | `image/png` |
| `w` | number | 预览宽度 px |
| `h` | number | 预览高度 px |
| `saveTargetKind` | `"object"` \| `"device"` \| `null` | Save 可行性标记 |

#### TS 侧

```ts
// marker-parser.ts

interface ImageMarkerMeta {
  mime: string;
  w: number;
  h: number;
  saveTargetKind: "object" | "device" | null;
}

const MARKER_RE =
  /__ANNOVIBE_IMAGE__(\{[^}]+\})__([A-Za-z0-9+/=]+)__END__\n?/g;

function parseImageMarkers(stdout: string): { images: InlineImage[]; textOutput: string } {
  const images: InlineImage[] = [];
  const textOutput = stdout.replace(MARKER_RE, (_, metaStr, b64) => {
    try {
      const meta: ImageMarkerMeta = JSON.parse(metaStr);
      images.push({
        data: b64,
        mimeType: meta.mime,
        width: meta.w,
        height: meta.h,
        saveTargetKind: meta.saveTargetKind ?? null,
      });
    } catch { /* skip */ }
    return "";
  }).trim();
  return { images, textOutput };
}
```

#### `InlineImage` 类型

```ts
export interface InlineImage {
  data: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  /** "object" = 可 Save, "device" = 仅 Preview, null = 未知 */
  saveTargetKind: "object" | "device" | null;
}
```

#### tokenStore 储存

```ts
interface ReplayEntry {
  token: string;
  scriptPath: string;
  outputDir: string;
  language: "r" | "python";
  saveTargetKind: "object" | "device" | null;
  expiresAt: number;
}
```

---

### 2. Save 回放模式（helper mode flag）

**问题**：save 回放脚本时 helper 可能再次输出 image marker，污染 stdout。且 `last_save_target` 不是在 preview 时穿越的，需在回放时重新产生。

**修正**：helper 支持 `mode` 参数。

#### kernel-lite-core save() 注入

```ts
function buildSaveScript(language: KernelLanguage, originalCode: string, saveParams: SaveParams): string {
  if (language === "r") {
    return [
      `mode <- "save"`,
      ``,
      originalCode,
      ``,
      `if (exists(".__annovibe_last_save_target") &&`,
      `    exists(".__annovibe_last_save_target_kind") &&`,
      `    .__annovibe_last_save_target_kind == "object") {`,
      `  out <- file.path(WARMPLOT_OUTPUT_DIR, "save_${Date.now()}.${saveParams.format}")`,
      `  ggsave(out, plot = .__annovibe_last_save_target,`,
      `    dpi = ${saveParams.dpi},`,
      `    width = ${saveParams.width / saveParams.dpi},`,
      `    height = ${saveParams.height / saveParams.dpi})`,
      `  cat("Saved:", out)`,
      `} else if (exists(".__annovibe_last_save_target_kind") &&`,
      `           .__annovibe_last_save_target_kind == "device") {`,
      `  stop("Save not supported for device-type renders in v1")`,
      `} else {`,
      `  out <- file.path(WARMPLOT_OUTPUT_DIR, "save_${Date.now()}.${saveParams.format}")`,
      `  ggsave(out, dpi = ${saveParams.dpi})`,
      `  cat("Saved (fallback):", out)`,
      `}`,
    ].join("\n");
  }

  return [
    `_mode = "save"`,
    ``,
    originalCode,
    ``,
    `target_kind = globals().get('__annovibe_last_save_target_kind')`,
    `if target_kind == 'object':`,
    `    target = globals().get('__annovibe_last_save_target')`,
    `    out = os.path.join(WARMPLOT_OUTPUT_DIR, f"save_${Date.now()}.${saveParams.format}")`,
    `    target.savefig(out, dpi=${saveParams.dpi}, bbox_inches='tight', facecolor='white')`,
    `    print(f"Saved: {out}")`,
    `elif target_kind == 'device':`,
    `    raise RuntimeError("Save not supported for device-type renders in v1")`,
    `else:`,
    `    out = os.path.join(WARMPLOT_OUTPUT_DIR, f"save_${Date.now()}.${saveParams.format}")`,
    `    plt.gcf().savefig(out, dpi=${saveParams.dpi}, bbox_inches='tight', facecolor='white')`,
    `    print(f"Saved (fallback): {out}")`,
  ].join("\n");
}
```

#### R helper mode support

```r
# 读取 mode 环境变量（render 时 "render"，save 时 "save"）
mode <- if (exists("mode")) mode else "render"

render_plot <- function(plot = NULL, width = 800, height = 600, dpi = 100) {
  # 识别目标类型
  is_device <- is.null(plot)
  
  # 维护 save target
  if (is_device) {
    # 设备型：不做对象缓存
    .__annovibe_last_save_target_kind <<- "device"
    .__annovibe_last_save_target <<- NULL
  } else {
    .__annovibe_last_save_target_kind <<- "object"
    .__annovibe_last_save_target <<- plot
  }
  
  # render mode 才输出 image marker；save mode 只维护 target
  if (mode == "save") return(invisible(plot))
  
  tmp <- tempfile(fileext = ".png")
  png(tmp, width = width, height = height, res = dpi, bg = "white")
  tryCatch({
    if (is_device) {
      # 设备型：捕获当前 device
      dev.copy(device = png, ...)  # 或直接用当前 device 内容
    } else {
      .__original_print_ggplot(plot)
    }
  }, finally = dev.off())
  
  raw <- readBin(tmp, "raw", file.info(tmp)$size)
  b64 <- base64encode(raw)
  unlink(tmp)
  
  kind <- if (is_device) '"device"' else '"object"'
  meta <- sprintf('{"mime":"image/png","w":%d,"h":%d,"saveTargetKind":%s}', 
                  width, height, kind)
  cat(sprintf("__ANNOVIBE_IMAGE__%s__%s__END__\n", meta, b64))
  invisible(plot)
}
```

#### Python helper mode support

```python
_mode = globals().get('_mode', 'render')

def render_plot(fig=None, width=800, height=600, dpi=100):
    global __annovibe_last_save_target, __annovibe_last_save_target_kind
    
    is_device = fig is None
    
    if is_device:
        __annovibe_last_save_target_kind = 'device'
        __annovibe_last_save_target = None
    else:
        __annovibe_last_save_target_kind = 'object'
        __annovibe_last_save_target = fig
    
    # save mode: 只维护 target，不输出
    if _mode == 'save':
        return
    
    if fig is None:
        fig = plt.gcf()
    
    fig.set_size_inches(width / dpi, height / dpi)
    buf = io.BytesIO()
    _original_savefig(fig, buf, format='png', dpi=dpi,
                      bbox_inches='tight', facecolor='white', edgecolor='none')
    buf.seek(0)
    b64 = base64.b64encode(buf.read()).decode('ascii')
    buf.close()
    
    kind = '"device"' if is_device else '"object"'
    meta = json.dumps({
        "mime": "image/png", "w": width, "h": height,
        "saveTargetKind": kind.strip('"')
    })
    print(f"__ANNOVIBE_IMAGE__{meta}__{b64}__END__")
```

---

### 3. `plt.show()` auto-capture 明确为对象型

**问题**：文档说 auto-capture 是对象型，但 helper 实现时可能不当成 device capture。需要写死。

**修正**：

```python
# Python helper 中 plt.show() patch
_original_show = plt.show

def _patched_show(*args, **kwargs):
    if _in_capture[0]:
        return _original_show(*args, **kwargs)
    _in_capture[0] = True
    try:
        _original_show(*args, **kwargs)
        # plt.show() → 等价于 render_plot(plt.gcf()), 对象型
        render_plot(plt.gcf())
    finally:
        _in_capture[0] = False

plt.show = _patched_show
```

明确：`plt.show()` patch 等价于 `render_plot(plt.gcf())`，`saveTargetKind = "object"`。

---

### 4. `lastToolNames` 恢复路径简化

**问题**：`getAllAvailableToolNames()` 在 `createAgentSession` 前不存在。

**修正**：不预过滤。把 `lastToolNames` 直接传给 `createAgentSession({ tools })`，后续统一走 `filterAvailableStartupToolNames`。

```ts
// startRpcSession

const meta = getSessionMeta(sessionId);

let startupToolNames = toolNames;
if (!startupToolNames && meta?.lastToolNames?.length) {
  startupToolNames = meta.lastToolNames;
}
// filterAvailableStartupToolNames 统一过滤 subagent 等规则
startupToolNames = filterAvailableStartupToolNames(startupToolNames, agentDir);
```

`filterAvailableStartupToolNames` 已经处理 subagent 不可用的情况，其他工具名原样传递。

---

## 实现风险修复

### 5. `set_tools` 后保存实际工具名

**问题**：`inner.setActiveToolsByName(toolNames)` 可能内部过滤。

**修正**：设置后读取真实值再写 sidecar。

```ts
case "set_tools": {
  const toolNames = this.filterAvailableToolNames(command.toolNames);
  this.inner.setActiveToolsByName(toolNames);
  this.applyRuntimePrompts();

  // 读取实际注册的工具名（兜底内部过滤）
  const actualToolNames = this.inner.getActiveToolNames();
  updateSessionMeta(this.sessionId, { lastToolNames: actualToolNames });

  return null;
}
```

---

### 6. 工具恢复职责归属后端

**问题**：前端 mount 时 `set_tools` 可能覆盖用户有意关闭的工具。

**修正**：恢复职责完全放在后端 `startRpcSession`。前端只展示状态，不主动修改。

删除 `hooks/useAgentSession.ts` 中的 mount 恢复逻辑：

```diff
- // 在 mount effect 中（loadSession 之后）
- const meta = d.sessionMeta;
- if (meta?.lastToolNames?.length && toolsLoaded) {
-   const currentNames = toolsLoaded.map(t => t.name);
-   const missing = meta.lastToolNames.filter(n => !currentNames.includes(n));
-   if (missing.length > 0) {
-     await sendAgentCommand(sid, { type: "set_tools", toolNames: meta.lastToolNames });
-   }
- }
```

改为仅供展示：

```ts
// 仅用于侧栏 visual indicator 和前端 preset 显示
if (d.sessionMeta?.sessionKind) {
  setSessionKind(d.sessionMeta.sessionKind);
}
```

后端的 `startRpcSession` revival 已恢复工具。前端 `loadTools()` 返回的结果即实际状态，不需要再做 `set_tools`。

---

### 7. token 过期 UI 行为

**问题**：初始渲染历史消息时不知道 token 是否有效。

**修正**：按钮初始可用，点击 Save 后收到 410 再降级。

```tsx
// ImagePreviewWithSave.tsx

const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "expired">("idle");

const handleSave = async (params: SaveParams) => {
  setSaveStatus("saving");
  try {
    const res = await fetch("/api/plot-kernels/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ replayToken, ...params }),
    });
    
    if (res.status === 410) {
      setSaveStatus("expired");
      return;
    }
    
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    setSaveStatus("saved");
  } catch (e) {
    setSaveStatus("idle"); // 网络错误等，允许重试
  }
};
```

按钮文案和状态：

| `saveStatus` | 按钮状态 | tooltip |
|---|---|---|
| `"idle"` | 可点击 [Save] | — |
| `"saving"` | 灰掉 + spinner | "Saving..." |
| `"saved"` | 灰掉 + ✓ | "Saved" |
| `"expired"` | 灰掉 | "Save session expired. Re-render the plot." |

---

## 修订后的实现计划

### kernel-lite-core（warmplot）

| # | 文件 | 改动 |
|---|---|---|
| 1 | `src/types.ts` | `InlineImage.saveTargetKind`；`ExecuteRenderInput/Result`；`ExecuteSaveInput/Result` |
| 2 | `src/render-helpers.ts` | R/Python helper：正式签名 + `mode` 支持 + reentrancy guard + `saveTargetKind` 写入 marker meta |
| 3 | `src/marker-parser.ts` | 解析 `__ANNOVIBE_IMAGE__` marker（含 `saveTargetKind`） |
| 4 | `src/core.ts` | `render()`：worker-only v1，注入 `mode = "render"` 前缀 |
| 5 | `src/save-runner.ts` | `save()`：注入 `mode = "save"` 前缀 + 追加 save directive，按 kind 分派 |
| 6 | `src/index.ts` | 导出新 API |

### annovibe

| # | 文件 | 改动 |
|---|---|---|
| 7 | `lib/types.ts` | `SessionInfo.sessionKind/createdBy`；`ImageContent.renderMeta` |
| 8 | `lib/session-meta-store.ts` | **新建**：`SessionMeta (sessionKind, lastToolNames, createdBy)` + atomic write + 进程内锁 |
| 9 | `lib/rpc-manager.ts` | `startRpcSession` 按 `lastToolNames` 恢复（不经 getAllAvailable 预过滤）；fork 继承 meta；`set_tools` 后读 `getActiveToolNames()` 写 sidecar |
| 10 | `lib/session-reader.ts` | `listAllSessions` 批量加载 sidecar，填充 `sessionKind`/`createdBy` |
| 11 | `lib/tool-presets.ts` | `PRESET_WORKBENCH` 加入 `kernel_plot_render` |
| 12 | `lib/plot-kernel-extension.ts` | **本地实现** `kernel_plot_render`；从 `InlineImage.saveTargetKind` 写 replayToken |
| 13 | `lib/plot-prompt.ts` | workbench guideline + render_plot() 签名示例 |
| 14 | `lib/replay-token-store.ts` | **新建**：issue/resolve/TTL（`saveTargetKind` in entry） |
| 15 | `lib/annovibe-settings.ts` | 新增 `saveFormat/dpi/width/height` |
| 16 | `components/ImagePreviewWithSave.tsx` | **新建** + token 过期点击后降级 |
| 17 | `components/ToolResultPreview.tsx` | 检测 `details.schema === "kernel-plot.render.v1"`，渲染 ImagePreviewWithSave |
| 18 | `components/ToolCallContent.tsx` | 透传 `details`/`sessionId`/`saveDefaults` |
| 19 | `components/ToolCallPanel.tsx` | 接收并透传 `saveDefaults` |
| 20 | `components/SessionSidebar.tsx` | 基于 `sessionKind` 的 visual indicator |
| 21 | `components/AppShell.tsx` | Workbench launch prompt 更新 + saveDefaults 传 ChatWindow |
| 22 | `hooks/useAgentSession.ts` | 前端不再主动恢复工具（line 移除），仅读取 `sessionKind` 用于显示 |
| 23 | `app/api/plot-kernels/save/route.ts` | **新建**：token → resolve → save；`410` on expired token |
| 24 | `app/api/agent/new/route.ts` | 创建 session 时写 sidecar meta |
| 25 | `app/api/sessions/[id]/route.ts` | GET 返回 `sessionMeta`；DELETE 清理 sidecar |
| 26 | `components/PlotKernelsConfig.tsx` | 保存默认值配置 UI |

### pi-kernel-plot（warmplot）

本轮**不加新工具**。仅补 export：

| # | 文件 | 改动 |
|---|---|---|
| 27 | `src/index.ts` | re-export 类型（`KernelLanguage` 从 kernel-lite-core 引用也可） |

---

## 验收标准（终版）

### Render

1. `kernel_plot_render` 在 annovibe 本地注册，读 AnnoVibe settings
2. `PRESET_WORKBENCH` 包含 `kernel_plot_render`，launch prompt + plot prompt 同步
3. `render_plot()` API 有正式 R/Python 签名，prompt 含示例
4. `saveTargetKind` 经 `__ANNOVIBE_IMAGE__` marker meta 传回 TS
5. 自动捕获：`ggplot2 print.ggplot` / `plt.show()`（均为 `saveTargetKind = "object"`）
6. 其他绘图路径需显式 `render_plot()`

### Save

7. 仅 `saveTargetKind === "object"` 的 render 可 Save
8. 设备型 render（`saveTargetKind === "device"`）Save 按钮不出现
9. Save 走 opaque `replayToken`，不传裸路径
10. Save API 不依赖 `AgentSessionWrapper` 存活
11. replay token 30 min TTL；到期后点击返回 `410`，按钮降级为 expired
12. v1 单图
13. Save UI 仅覆盖 tool result image
14. Save 回放使用 `mode = "save"`，helper 不输出重复 image marker

### 生命周期

15. sidecar 存储 `sessionKind + lastToolNames + createdBy`，进程内锁 + 原子写
16. `set_tools` 后保存 `inner.getActiveToolNames()` 实际结果
17. Fork 继承 parent session meta
18. `startRpcSession` revival 按 `lastToolNames` 恢复；不调用 `getAllAvailableToolNames`
19. 前端 mount **不**主动 `set_tools`（恢复职责在后端）
20. `GET /api/sessions/[id]` 返回 `sessionMeta`
21. Session delete → sidecar 清理
22. 侧栏基于 `sessionKind` 显示 visual indicator

### Helper

23. R/Python helper 不递归（reentrancy guard + 原始引用 + `mode` flag）
24. `render_plot()` 正确维护 `last_save_target(_kind)` 并在 `saveTargetKind` meta 中暴露
