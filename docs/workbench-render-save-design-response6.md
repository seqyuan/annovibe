# Workbench Render & Save — Review Response Round 6

## 概述

response5 把工具恢复职责全推到后端 `startRpcSession`，review 提出不同意见：**用户不应感知后端状态，恢复应该在前端可操作**。本文档用 status bar + resume button 方案替代后端静默恢复。

---

## 核心设计：Workbench Status Bar + Resume

### 行为模型

```
用户打开旧 Workbench session
  ↓
sessionKind=workbench 检测到，但当前工具 ≠ workbench
  ↓
ChatWindow 顶部出现 status bar
  ┌──────────────────────────────────────────────────┐
  │ 🧪 This is a Workbench session                  │
  │ Tools: default · Source: data/sample.rds        │
  │                             [Resume Workbench]  │
  │                             [Dismiss]            │
  └──────────────────────────────────────────────────┘
  ↓ 用户点击 Resume
  ↓
  1. set_tools(PRESET_WORKBENCH)
  2. 发送一条系统消息: "Reloading initial data: data/sample.rds"
  3. agent 在 warm kernel 中加载 rds → 内存态恢复
  4. 用户可以基于聊天历史继续分析
```

### 三种状态

| 状态 | 条件 | UI |
|---|---|---|
| **active** | `sessionKind=workbench` 且工具 = workbench | 无 banner（正常工作模式） |
| **dormant** | `sessionKind=workbench` 且工具 ≠ workbench | status bar + Resume 按钮 + Dismiss |
| **dismissed** | 用户点了 Dismiss | status bar 消失，session 当普通 chat 使用 |

用户不操作 → 保持 dormant，不影响正常聊天。Resume 是显式行为。

---

## 实现细节

### 1. SessionMeta 扩展

```ts
// lib/session-meta-store.ts

interface SessionMeta {
  sessionKind: "workbench" | "chat";
  lastToolNames: string[];
  createdBy: "launcher" | "fork" | "manual";
  createdAt: string;

  /** Workbench 专属：初始数据文件路径 */
  initialSourcePath?: string;
  /** Workbench 专属：初始 kernel */
  initialKernel?: "r" | "python";
}
```

创建时写入（`POST /api/agent/new`）：

```ts
if (sessionName?.startsWith("Workbench")) {
  setSessionMeta(realSessionId, {
    sessionKind: "workbench",
    lastToolNames: getToolNamesForPreset("workbench"),
    createdBy: "launcher",
    createdAt: new Date().toISOString(),
    initialSourcePath: body.sourcePath ?? undefined,
    initialKernel: body.kernel ?? "r",
  });
}
```

### 2. `GET /api/sessions/[id]` 返回体

```ts
return NextResponse.json({
  // ... existing ...
  sessionMeta: {
    sessionKind: "workbench" | "chat" | null,
    lastToolNames: string[] | null,
    initialSourcePath: string | null,
    initialKernel: "r" | "python" | null,
  },
});
```

### 3. WorkbenchStatusBar 组件

```tsx
// components/WorkbenchStatusBar.tsx  — 新建

interface Props {
  sessionKind: "workbench" | "chat" | null;
  toolPreset: ToolPreset;
  initialSourcePath: string | null;
  initialKernel: "r" | "python" | null;
  isNew: boolean;
  onResume: () => void;
  onDismiss: () => void;
}
```

**渲染逻辑**：

```tsx
export function WorkbenchStatusBar({ sessionKind, toolPreset, initialSourcePath, initialKernel, isNew, onResume, onDismiss }: Props) {
  const [dismissed, setDismissed] = useState(false);

  // 不需要 status bar 的情况
  if (dismissed) return null;
  if (isNew) return null;  // 新建 session，不显示
  if (sessionKind !== "workbench") return null;
  if (toolPreset === "workbench") return null;  // 已活跃

  // dormant 状态
  const sourceLabel = initialSourcePath
    ? initialSourcePath.split("/").pop()
    : null;

  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 12,
      padding: "8px 14px",
      background: "rgba(37,99,235,0.06)",
      borderBottom: "1px solid rgba(37,99,235,0.18)",
      fontSize: 12,
    }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
           stroke="var(--accent)" strokeWidth="2" strokeLinecap="round"
           style={{ flexShrink: 0 }}>
        <path d="M4 19V5" /><path d="M4 19h16" />
        <path d="m7 16 3-5 4 3 4-7" />
      </svg>
      <span style={{ color: "var(--text)" }}>
        This is a <strong>Workbench</strong> session
        {sourceLabel && <span style={{ color: "var(--text-muted)" }}>
          {" "}· Source: <code style={{
            fontFamily: "var(--font-mono)", fontSize: 11,
            color: "var(--accent)",
          }}>{sourceLabel}</code>
        </span>}
        {initialKernel && <span style={{ color: "var(--text-dim)" }}>
          {" "}· Kernel: {initialKernel.toUpperCase()}
        </span>}
      </span>
      <div style={{ flex: 1 }} />
      <button
        type="button"
        onClick={() => { setDismissed(true); onDismiss(); }}
        style={{
          border: "1px solid var(--border)", borderRadius: 6,
          padding: "2px 10px", height: 26,
          background: "var(--bg-panel)", color: "var(--text-muted)",
          cursor: "pointer", fontSize: 11,
        }}
      >
        Dismiss
      </button>
      <button
        type="button"
        onClick={onResume}
        style={{
          border: "1px solid rgba(37,99,235,0.45)", borderRadius: 6,
          padding: "2px 12px", height: 26,
          background: "rgba(37,99,235,0.12)", color: "var(--accent)",
          cursor: "pointer", fontSize: 11, fontWeight: 600,
        }}
      >
        Resume Workbench
      </button>
    </div>
  );
}
```

### 4. ChatWindow 集成

```tsx
// ChatWindow.tsx

const [workbenchDismissed, setWorkbenchDismissed] = useState(false);

const handleResumeWorkbench = useCallback(async () => {
  if (!session?.id) return;

  const toolNames = getToolNamesForPreset("workbench");
  await sendAgentCommand(session.id, { type: "set_tools", toolNames });
  setToolPreset("workbench");  // 本地状态同步

  // 如果有初始数据文件，发一条系统消息让 agent 加载
  const meta = data?.sessionMeta;
  if (meta?.initialSourcePath && meta?.initialKernel) {
    const loadMessage = [
      `Workbench resumed.`,
      `Reload initial data: \`${meta.initialSourcePath}\` (${meta.initialKernel.toUpperCase()}).`,
      `Only load this file — do not re-analyze unless instructed.`,
    ].join(" ");
    // 发送为 steer，不产用户消息气泡
    await sendAgentCommand(session.id, {
      type: "steer",
      message: loadMessage,
    });
  }
}, [session?.id, data?.sessionMeta, setToolPreset]);

const handleDismissWorkbench = useCallback(() => {
  setWorkbenchDismissed(true);
}, []);

// 重置 dismiss 状态当 session 切换
useEffect(() => {
  setWorkbenchDismissed(false);
}, [session?.id]);

return (
  <div>
    {!workbenchDismissed && (
      <WorkbenchStatusBar
        sessionKind={data?.sessionMeta?.sessionKind ?? null}
        toolPreset={toolPreset}
        initialSourcePath={data?.sessionMeta?.initialSourcePath ?? null}
        initialKernel={data?.sessionMeta?.initialKernel ?? null}
        isNew={isNew}
        onResume={handleResumeWorkbench}
        onDismiss={handleDismissWorkbench}
      />
    )}
    {/* ... existing chat content ... */}
  </div>
);
```

### 5. Resume 行为的语义

| 行为 | 说明 |
|---|---|
| `set_tools(workbench)` | 恢复 workbench 工具集（含 `kernel_plot_render` / `kernel_plot_run` 等） |
| steer 消息 | 不产生用户消息气泡，不污染聊天历史 |
| 只加载初始文件 | 不加载中间产物、不重新运行之前的分析 |
| 用户继续对话 | 聊天历史已存在，用户可引用之前的分析结果，agent 根据上下文继续 |

**resume 后的期望**：

```
User resumes workbench
  → Agent: kernel_plot_run(language="r", code="readRDS('data/sample.rds')")
  → seurat_obj loaded in warm kernel memory
  → User: "继续画之前那个 UMAP，把 celltype 标注换一下"
  → Agent 看到聊天历史中有 UMAP 代码，基于 seurat_obj 重新画
```

### 6. 前端 mount 恢复策略（最终版）

| 恢复层级 | 职责 | 方式 |
|---|---|---|
| **后端 `startRpcSession`** | 如果 wrapper 不存在，用 `lastToolNames` 初始化工具 | 静默，保证工具状态不丢 |
| **前端 mount** | 检测 `sessionKind=workbench` 且工具不对 | 显示 status bar，让用户选择 Resume 或 Dismiss |
| **用户 Resume** | 显式操作 | 恢复工具 + steer 重新加载初始数据 |

**不再做**：
- ~~前端 mount 时自动 `set_tools`~~
- ~~后端静默恢复后前端无感知~~

**改为**：
- 后端 revival 仍用 `lastToolNames` 初始化（新 wrapper 不会丢工具）
- 前端检测到工具确实不对时才提示（例如 wrapper 已销毁重新创建但 sidecar 也丢了，或用户手动改了预设）
- 提示方式是显式的 status bar，用户有主动权

### 7. 侧栏 visual indicator

基于 `sessionKind`（不可变），不依赖 `toolPreset`（可变）：

```tsx
// SessionSidebar.tsx
{session.sessionKind === "workbench" && (
  <>
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none"
         stroke="var(--accent)" strokeWidth="2" strokeLinecap="round"
         style={{ flexShrink: 0 }}>
      <path d="M4 19V5" /><path d="M4 19h16" />
      <path d="m7 16 3-5 4 3 4-7" />
    </svg>
    <span style={{ color: "var(--accent)" }}>
      {session.name ?? "Workbench"}
    </span>
  </>
)}
```

蓝色图表图标 + 蓝色名称，无论工具是否活跃。

---

## Response5 → Response6 变更摘要

| Response5 | Response6 |
|---|---|
| 后端 `startRpcSession` 静默恢复工具 | 后端仍用 `lastToolNames` 初始化 wrapper（不丢工具） |
| 前端 mount 不主动恢复，无感知 | 前端检测 mismatch → status bar + Resume/Dismiss |
| 无前端可操作入口 | `WorkbenchStatusBar` 组件 + Resume 按钮 |
| 不区分初始数据 | `SessionMeta.initialSourcePath/initialKernel` |
| token 过期等细节一致 | 不变 |

---

## 修订后的实现计划

### kernel-lite-core（warmplot）

| # | 文件 | 改动 |
|---|---|---|
| 1 | `src/types.ts` | `InlineImage.saveTargetKind`；`ExecuteRenderInput/Result`；`ExecuteSaveInput/Result` |
| 2 | `src/render-helpers.ts` | R/Python helper：正式签名 + `mode` flag + reentrancy guard + `saveTargetKind` in marker meta |
| 3 | `src/marker-parser.ts` | 解析 `__ANNOVIBE_IMAGE__`（含 `saveTargetKind`） |
| 4 | `src/core.ts` | `render()`：worker-only v1，注入 `mode = "render"` |
| 5 | `src/save-runner.ts` | `save()`：注入 `mode = "save"` + save directive，按 kind 分派 |
| 6 | `src/index.ts` | 导出新 API |

### annovibe

| # | 文件 | 改动 | 新增/修改 |
|---|---|---|---|
| 7 | `lib/types.ts` | `SessionInfo.sessionKind/createdBy`；`ImageContent.renderMeta` | 修改 |
| 8 | `lib/session-meta-store.ts` | **新建**：`SessionMeta` + atomic write + lock + `initialSourcePath/initialKernel` | **新增** |
| 9 | `lib/rpc-manager.ts` | `startRpcSession` 按 `lastToolNames` 恢复；fork 继承 meta；`set_tools` 后写实际工具名 | 修改 |
| 10 | `lib/session-reader.ts` | `listAllSessions` 批量加载 sidecar，填充 `sessionKind`/`createdBy` | 修改 |
| 11 | `lib/tool-presets.ts` | `PRESET_WORKBENCH` 加入 `kernel_plot_render` | 修改 |
| 12 | `lib/plot-kernel-extension.ts` | **本地实现** `kernel_plot_render`；`KernelLanguage` from kernel-lite-core | 修改 |
| 13 | `lib/plot-prompt.ts` | workbench guideline + `render_plot()` 签名示例 | 修改 |
| 14 | `lib/replay-token-store.ts` | **新建**：issue/resolve/TTL，`saveTargetKind` in entry | **新增** |
| 15 | `lib/annovibe-settings.ts` | 新增 `saveFormat/dpi/width/height` | 修改 |
| 16 | `components/ImagePreviewWithSave.tsx` | **新建**：图片 + Save 控件 + token 过期降级 | **新增** |
| 17 | `components/WorkbenchStatusBar.tsx` | **新建**：status bar + Resume/Dismiss | **新增** |
| 18 | `components/ToolResultPreview.tsx` | 检测 `details.schema` → `ImagePreviewWithSave` | 修改 |
| 19 | `components/ToolCallContent.tsx` | 透传 `details`/`sessionId`/`saveDefaults` | 修改 |
| 20 | `components/ToolCallPanel.tsx` | 接收并透传 `saveDefaults` | 修改 |
| 21 | `components/SessionSidebar.tsx` | 基于 `sessionKind` 的 visual indicator | 修改 |
| 22 | `components/AppShell.tsx` | Workbench launch prompt 更新 + saveDefaults 传 ChatWindow | 修改 |
| 23 | `components/ChatWindow.tsx` | 集成 `WorkbenchStatusBar` + `handleResumeWorkbench` | 修改 |
| 24 | `hooks/useAgentSession.ts` | 前端**不**主动 `set_tools`；透传 `sessionMeta` 给 ChatWindow | 修改 |
| 25 | `app/api/plot-kernels/save/route.ts` | **新建**：token → resolve → save；`410` on expired | **新增** |
| 26 | `app/api/agent/new/route.ts` | 创建时写 sidecar meta（含 `initialSourcePath/initialKernel`） | 修改 |
| 27 | `app/api/sessions/[id]/route.ts` | GET 返回 `sessionMeta`；DELETE 清理 sidecar | 修改 |
| 28 | `components/PlotKernelsConfig.tsx` | 保存默认值配置 UI | 修改 |

### pi-kernel-plot（warmplot）

| # | 文件 | 改动 |
|---|---|---|
| 29 | `src/index.ts` | re-export 类型 |

---

## 验收标准（终版）

### Render

1. `kernel_plot_render` 在 annovibe 本地注册
2. `PRESET_WORKBENCH` 包含 `kernel_plot_render`
3. `render_plot()` API 有正式 R/Python 签名
4. `saveTargetKind` 经 `__ANNOVIBE_IMAGE__` marker meta 传回 TS
5. 自动捕获覆盖 `ggplot2 print.ggplot` / `plt.show()`（均为 `object` 型）

### Save

6. 仅 `saveTargetKind === "object"` 可 Save
7. 设备型不显示 Save 按钮
8. Save 走 opaque `replayToken`
9. Save API 不依赖 `AgentSessionWrapper` 存活
10. replay token 30 min TTL；过期 `410`，按钮降级
11. v1 单图
12. Save UI 仅覆盖 tool result image
13. Save 回放用 `mode = "save"`，不输出重复 marker

### 生命周期

14. sidecar 存储 `sessionKind + lastToolNames + createdBy + initialSourcePath + initialKernel`
15. 进程内锁 + 原子写入
16. `set_tools` 后保存 `inner.getActiveToolNames()`
17. Fork 继承 parent meta
18. `startRpcSession` 读 `lastToolNames` 初始化 wrapper
19. **前端 mount 不自动恢复工具**
20. **dormant 状态显示 `WorkbenchStatusBar` + Resume/Dismiss**
21. **Resume：set_tools(workbench) + steer 加载 `initialSourcePath`**
22. **Dismiss：status bar 消失，session 按普通 chat 使用**
23. `GET /api/sessions/[id]` 返回 `sessionMeta`
24. Session delete → sidecar 清理
25. 侧栏基于 `sessionKind` 显示 visual indicator

### Helper

26. R/Python helper 不递归（reentrancy guard + mode flag）
27. `render_plot()` 正确维护 `last_save_target(_kind)`，写入 marker meta
