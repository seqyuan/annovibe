# Workbench Render & Save — Review Response Round 4

## 概述

本文档对第三轮 6 条审核意见逐条批判回应，并进行最后一轮结构性收口。

---

## 1. `render_plot()` 语义闭合：对象型 vs 设备型

**审核意见**：save directive 只覆盖 `ggsave(plot = .__annovibe_last_save_target)`（对象型），但示例也包含 ComplexHeatmap "capture current device"（设备型），两者不统一。

**批判**：同意。render_plot() 实际上混了两类目标，但 save 只定义了对象型。要么收窄，要么引入 saveTargetKind。

### 修正：引入 `saveTargetKind`，v1 Save 只承诺对象型

```r
render_plot(
  plot = NULL,        # ggplot / recordedplot / trellis 对象；NULL → device capture
  width = 800,
  height = 600,
  dpi = 100
)
```

render_plot() 内部维护两个全局变量：

```r
.__annovibe_last_save_target      # 最后一次对象型目标（ggplot 等）
.__annovibe_last_save_target_kind # "object" | "device" | NULL
```

行为：

| 调用方式 | 预览 | saveTargetKind | v1 Save |
|---|---|---|---|
| `render_plot(p)` 传 ggplot 对象 | ✅ | `"object"` | ✅ |
| `render_plot()` 无参数→当前 device | ✅ | `"device"` | ❌ |
| `print.ggplot` auto-capture | ✅ | `"object"` | ✅ |
| `plt.show()` auto-capture | ✅ | `"object"` | ✅ |

### Save directive 按 kind 分派

```r
# R save — 仅 object 型可保存
if (exists(".__annovibe_last_save_target_kind") &&
    .__annovibe_last_save_target_kind == "object") {
  ggsave(save_path, plot = .__annovibe_last_save_target, ...)
} else if (exists(".__annovibe_last_save_target_kind") &&
           .__annovibe_last_save_target_kind == "device") {
  stop("Save is not supported for device-type renders in v1. Re-render with an explicit plot object.")
} else {
  # fallback: 尝试 last_plot()，但标注不确定
  ggsave(save_path, ...)
}
```

```python
# Python save — 仅 object 型可保存
target_kind = globals().get('__annovibe_last_save_target_kind')
if target_kind == 'object':
    target = globals().get('__annovibe_last_save_target')
    target.savefig(save_path, ...)
elif target_kind == 'device':
    raise RuntimeError("Save not supported for device-type renders in v1")
else:
    plt.gcf().savefig(save_path, ...)  # fallback
```

### render_plot() 签名正式文档

#### R

```r
render_plot <- function(
  plot = NULL,    # ggplot / recordedplot / trellis；NULL = capture current device
  width = 800,    # 预览 px
  height = 600,   # 预览 px
  dpi = 100       # 预览 DPI
)
```

示例：

```r
# 对象型 — v1 可 Save
library(ggplot2)
p <- ggplot(mtcars, aes(wt, mpg)) + geom_point()
render_plot(p)

# 设备型 — v1 不可 Save（可 Preview）
library(ComplexHeatmap)
ht <- Heatmap(matrix(rnorm(100), 10))
draw(ht)
render_plot()  # capture device, saveTargetKind = "device"
```

#### Python

```python
render_plot(
  fig = None,     # matplotlib Figure；None = capture current figure
  width = 800,
  height = 600,
  dpi = 100
)
```

示例：

```python
# 对象型 — v1 可 Save
fig, ax = plt.subplots()
sns.scatterplot(data=df, x="wt", y="mpg", ax=ax)
render_plot(fig)

# 设备型 — v1 不可 Save，图直接画在 current figure 上
# （但 plt.show() 自动捕获为对象型）
```

### 验收标准更新

```
Save v1：仅支持 saveTargetKind === "object" 的渲染
  - ggplot 对象 ✅
  - matplotlib Figure 对象 ✅
  - current device capture ❌ → Save 按钮灰掉 + tooltip "v1 不支持设备型保存"
  - base R plot() ❌（设备型）
  - ComplexHeatmap draw() ❌（设备型）
```

---

## 2. sidecar 存储完整工具状态

**审核意见**：只存 `lastToolPreset` 会丢掉 memory tools（retain/recall/reflect）的独立开关状态。revival 时工具集不完整。

**批判**：同意。`lastToolPreset` 不覆盖 memory tools。应该存 `lastToolNames`。

### 修正

```ts
// lib/session-meta-store.ts

interface SessionMeta {
  /** 创建意图（不可变） */
  sessionKind: "workbench" | "chat";
  /** 最后一次 set_tools 成功的工具名列表 */
  lastToolNames: string[];
  /** 创建来源 */
  createdBy: "launcher" | "fork" | "manual";
  createdAt: string;
}
```

### 写入时机

```ts
// AgentSessionWrapper.send() — "set_tools" case
case "set_tools": {
  const toolNames = this.filterAvailableToolNames(command.toolNames);
  this.inner.setActiveToolsByName(toolNames);
  this.applyRuntimePrompts();

  // 同步到 sidecar
  updateSessionMeta(this.sessionId, { lastToolNames: toolNames });

  return null;
}
```

### 读取时机

```ts
// startRpcSession 中
const meta = getSessionMeta(sessionId);

let startupToolNames = toolNames;
if (!startupToolNames && meta?.lastToolNames?.length) {
  // 按 lastToolNames 恢复（包含 memory tools）
  startupToolNames = meta.lastToolNames.filter(name => 
    getAllAvailableToolNames().includes(name)
  );
}
```

### `useAgentSession` mount 时

从现有的 `GET /api/sessions/[id]` 返回体中拿 meta，而不是开新路由。检查当前工具集是否与 `lastToolNames` 严重偏离：

```ts
// 在 mount effect 中（loadSession 之后）
const meta = d.sessionMeta;  // 从 session API 返回体取
if (meta?.lastToolNames?.length && toolsLoaded) {
  const currentNames = toolsLoaded.map(t => t.name);
  const missing = meta.lastToolNames.filter(n => !currentNames.includes(n));
  if (missing.length > 0) {
    // 温和恢复：补充缺失的工具
    await sendAgentCommand(sid, { type: "set_tools", toolNames: meta.lastToolNames });
  }
}
```

---

## 3. meta API 路由

**审核意见**：useAgentSession 的恢复代码依赖 `GET /api/sessions/[id]/meta`，但实现清单里没有这条路。

**批判**：接受。不新增路由，把 meta 嵌入现有 API 返回体。

### 修正

#### `GET /api/sessions/[id]`

```ts
// app/api/sessions/[id]/route.ts
// 在现有返回体中追加 sessionMeta 字段

const sessionMeta = getSessionMeta(id);

return NextResponse.json({
  ...existingFields,
  sessionMeta: sessionMeta ?? null,
});
```

#### `GET /api/sessions` (listAll)

```ts
// lib/session-reader.ts - listAllSessions()
// 批量加载 sidecar metadata

const allMeta = loadSessionMetaAll();
return piSessions.map(s => ({
  ...existing,
  sessionKind: allMeta[s.id]?.sessionKind,
  createdBy: allMeta[s.id]?.createdBy,
}));
```

前端 `useAgentSession.loadSession()` 已经在调用 `GET /api/sessions/[id]`，自然拿到 `sessionMeta`。

---

## 4. sidecar 并发写安全

**审核意见**：`read → mutate → write` 即使 rename 原子，也不能解决两个请求同时读到旧值、后写覆盖前写的问题。

**批判**：同意。原子 rename 只解决文件损坏（半写），不解决并发覆盖。

### 修正：进程内锁

```ts
// lib/session-meta-store.ts

let writeLock: Promise<void> = Promise.resolve();

async function withLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const prev = writeLock;
  let release: () => void;
  writeLock = new Promise<void>(resolve => { release = resolve; });
  await prev;
  try {
    return await fn();
  } finally {
    release!();
  }
}

async function updateSessionMeta(
  sessionId: string,
  patch: Partial<Pick<SessionMeta, "lastToolNames">>
): Promise<void> {
  await withLock(() => {
    const data = loadAll();
    data[sessionId] = { ...(data[sessionId] || {}), ...patch } as SessionMeta;
    atomicWriteSync(data);
  });
}
```

- 所有 `setSessionMeta` / `updateSessionMeta` / `removeSessionMeta` 都经过同一个 `withLock` 队列
- 进程内线性化，不丢写
- 不处理多进程并发（AnnoVibe 是单 Next.js server，不需要）

---

## 5. replay token 生命周期明确化

**审核意见**：token 是内存 TTL，replayContext 指向 temp 文件，服务器重启或 TTL 到期后历史消息上的 Save 按钮都失效。

**批判**：接受。需要把这件事说清楚，并设计过期行为。

### 决策：短期有效 save handle

v1 接受 "replay token 有 TTL，过期后历史消息 Save 按钮降级"。

### 具体设计

```ts
// lib/replay-token-store.ts

const REPLAY_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 min

interface ReplayEntry {
  token: string;
  scriptPath: string;
  outputDir: string;
  language: "r" | "python";
  saveTargetKind: "object" | "device" | null;
  expiresAt: number;
}

// 每 5 min 清理过期 token
setInterval(() => {
  for (const [token, entry] of tokenStore) {
    if (Date.now() > entry.expiresAt) tokenStore.delete(token);
  }
}, 5 * 60 * 1000);
```

### 前端行为

```tsx
// ImagePreviewWithSave.tsx

if (!replayToken) {
  // 本图不可保存（设备型 etc.）
  return <ImagePreview image={data} />; // 只有图，无 Save 按钮
}

const handleSave = async (params) => {
  const res = await fetch("/api/plot-kernels/save", {
    body: JSON.stringify({ replayToken, ...params }),
  });
  if (res.status === 410) {
    // token 过期
    setSaveError("Save session expired. Please re-render the plot.");
    return;
  }
  // ...
};
```

### 验收标准

```
Save handle：
  - replay token 有效期为 30 min
  - 过期后 Save 按钮灰掉，tooltip "Save session expired"
  - 设备型 render（saveTargetKind !== "object"）Save 按钮不出现
```

---

## 6. 清理 `__ANNOVIBE_SAVE_TARGET__` 残留

**审核意见**：设计已放弃 id/target 标记机制转为 "最后一次 render_plot()"，但实现计划里 marker-parser 仍写着要解析 `__ANNOVIBE_SAVE_TARGET__`。

**批判**：同意。这是方案迭代过程中的残留。

### 修正

删除 marker-parser 中所有与 `__ANNOVIBE_SAVE_TARGET__` 相关的逻辑。marker-parser 只解析：

- `__ANNOVIBE_IMAGE__{meta}__{base64}__END__` → inline images

`saveTargetKind` 通过 `render_plot()` 内部维护的全局变量 `.__annovibe_last_save_target_kind` 传递，不需额外标记协议。

---

## 补充收紧

### render_plot() helper 内部变量规范

| 全局变量 | 读写方 | 生命周期 |
|---|---|---|
| `.__annovibe_last_save_target` | `render_plot()` 写；save directive 读 | 单次 render 内 |
| `.__annovibe_last_save_target_kind` | `render_plot()` 写；save directive 读 | 单次 render 内 |
| `.__in_capture` | `render_plot()` / patch 函数读写 | 单次捕获内 |

Save 回放时，先执行原始脚本（维护 `__annovibe_last_save_target`），然后追加 save directive。

### sidecar 批量加载

`listAllSessions()` 需要填充 `sessionKind`/`createdBy`，避免逐文件 `getSessionMeta()`：

```ts
// lib/session-reader.ts
import { loadAll as loadSessionMetaAll } from "./session-meta-store";

export async function listAllSessions(): Promise<SessionInfo[]> {
  const allMeta = loadSessionMetaAll();
  return piSessions.map(s => ({
    // ... existing ...
    sessionKind: allMeta[s.id]?.sessionKind,
    createdBy: allMeta[s.id]?.createdBy,
  }));
}
```

---

## 修订后的实现计划

### kernel-lite-core（warmplot）

| # | 文件 | 改动 |
|---|---|---|
| 1 | `src/types.ts` | 新增 `InlineImage`, `ExecuteRenderInput/Result`, `ExecuteSaveInput/Result`, `saveTargetKind` |
| 2 | `src/render-helpers.ts` | R/Python helper 正式签名 + reentrancy guard + `__annovibe_last_save_target(_kind)` 维护；**不含** SAVE_TARGET marker |
| 3 | `src/marker-parser.ts` | **仅**解析 `__ANNOVIBE_IMAGE__` marker |
| 4 | `src/core.ts` | 新增 `render()`（worker-only v1） |
| 5 | `src/save-runner.ts` | 新增 `save(replayContext, saveParams)`，按 `saveTargetKind` 分派 |
| 6 | `src/index.ts` | 导出新 API |

### annovibe

| # | 文件 | 改动 |
|---|---|---|
| 7 | `lib/types.ts` | `SessionInfo.sessionKind/createdBy`；`ImageContent.renderMeta` |
| 8 | `lib/session-meta-store.ts` | **新建**：`SessionMeta (sessionKind, lastToolNames, createdBy)` + atomic write + 进程内锁 |
| 9 | `lib/rpc-manager.ts` | `startRpcSession` revival 读 sidecar；fork 继承 meta；`set_tools` 同步 lastToolNames |
| 10 | `lib/session-reader.ts` | `listAllSessions` 填充 `sessionKind`/`createdBy`（批量加载 meta） |
| 11 | `lib/tool-presets.ts` | `PRESET_WORKBENCH` 加入 `kernel_plot_render` |
| 12 | `lib/plot-kernel-extension.ts` | **本地实现** `kernel_plot_render`；import `KernelLanguage` 从 kernel-lite-core |
| 13 | `lib/plot-prompt.ts` | workbench guideline 更新 + render_plot() 签名文档 |
| 14 | `lib/replay-token-store.ts` | **新建**：replay token issue/resolve/TTL（内存 + 定时清理） |
| 15 | `lib/annovibe-settings.ts` | 新增 `saveFormat/dpi/width/height` |
| 16 | `components/ImagePreviewWithSave.tsx` | **新建**：图片 + Save 控件 + token 过期降级 |
| 17 | `components/ToolResultPreview.tsx` | 检测 `details.schema`，渲染 `ImagePreviewWithSave` |
| 18 | `components/ToolCallContent.tsx` | 透传 `details`/`sessionId`/`saveDefaults` |
| 19 | `components/ToolCallPanel.tsx` | 接收并透传 `saveDefaults` |
| 20 | `components/SessionSidebar.tsx` | 基于 `sessionKind` 的 visual indicator |
| 21 | `components/AppShell.tsx` | Workbench launch prompt 更新 + saveDefaults 传 ChatWindow |
| 22 | `hooks/useAgentSession.ts` | mount 时温和恢复（`lastToolNames` mismatch 修正） |
| 23 | `app/api/plot-kernels/save/route.ts` | **新建**：Save API（token → resolve → save；410 on expiry） |
| 24 | `app/api/agent/new/route.ts` | 创建 session 时写 meta |
| 25 | `app/api/sessions/[id]/route.ts` | GET 返回 `sessionMeta`；DELETE 清理 sidecar |
| 26 | `components/PlotKernelsConfig.tsx` | 保存默认值配置 UI |

### pi-kernel-plot（warmplot）

| # | 文件 | 改动 |
|---|---|---|
| 27 | `src/index.ts` | re-export `KernelLanguage`（或本轮走 kernel-lite-core direct import） |

---

## 验收标准（最终版）

### Render

1. `kernel_plot_render` 在 annovibe 本地注册，读 AnnoVibe settings
2. `PRESET_WORKBENCH` 包含 `kernel_plot_render`，launch prompt + plot prompt 同步
3. `render_plot()` API 有正式 R/Python 签名，prompt 含示例
4. 自动捕获覆盖 `ggplot2 print.ggplot` / `plt.show()`（便利路径）
5. 其他绘图路径需显式 `render_plot()`；设备型 capture 可 Preview 但不可 Save

### Save

6. Save 目标源为 `render_plot()` 标记的最后一幅**对象型**目标（`saveTargetKind === "object"`）
7. 设备型 render 不出现 Save 按钮
8. Save 走 opaque `replayToken`，不传裸路径
9. Save API 不依赖 `AgentSessionWrapper` 存活
10. replay token 有效期 30 min；过期返回 410，前端降级显示
11. v1 一次 render 最多一张图
12. Save UI 仅覆盖 tool result image

### 生命周期

13. sidecar 存储 `sessionKind` + `lastToolNames` + `createdBy`，进程内锁 + 原子写入
14. `set_tools` 成功后同步更新 `lastToolNames`
15. Fork 继承 parent session meta
16. `startRpcSession` revival 按 `lastToolNames` 恢复完整工具集
17. `useAgentSession` mount 检测 `lastToolNames` mismatch，温和补全缺失工具
18. `GET /api/sessions/[id]` 返回 `sessionMeta`
19. Session delete → sidecar 清理
20. 侧栏基于 `sessionKind` 显示 visual indicator

### Helper 代码

21. R/Python helper 不递归（reentrancy guard + 原始引用）
22. `render_plot()` 正确维护 `.__annovibe_last_save_target(_kind)`
