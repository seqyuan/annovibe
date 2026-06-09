# Workbench Render & Save — Design

## Problem

当前 Workbench 模式下，AI 通过 `kernel_plot_run` 生成图表时有几个体验问题：

1. **图不自动展示** — AI 可能只保存 PDF/SVG 到本地却没有 PNG 预览，聊天界面只有文字「kernel_plot_run succeeded, artifacts: - output/plot.pdf」，用户需要提醒 AI 才展示
2. **无法迭代调图** — 每次执行都写文件到 artifact 目录，产生大量中间产物
3. **没有保存控件** — 没有交互式的方式选择格式、DPI、尺寸来保存最终版图

## Goal

- **Render 路径**：`kernel_plot_render` 快速渲染 → base64 图片流 → 直接注入聊天界面，**不写磁盘**
- **Save 路径**：用户满意后，通过聊天界面的保存按钮选择格式/DPI/尺寸 → 回放脚本 → 写入永久 artifact
- AI 绘图代码自动产出预览，无需用户手动提醒

---

## Architecture

```
User 发送 "画UMAP按celltype着色"
  ↓
Agent 调用 kernel_plot_render(language="r", code="...")
  ↓
kernel-lite-core :: render()
  ├── 注入 R/Python helper 函数 (render_plot)
  ├── 执行脚本 (worker runtime)
  ├── 解析 stdout 中的 __ANNOVIBE_IMAGE__ 标记
  └── 返回 { images: InlineImage[], stdout, stderr }
  ↓
pi-kernel-plot :: kernel_plot_render.execute()
  └── 将所有 images 内嵌为 tool content
  ↓
ChatWindow / MessageView
  ├── 渲染所有图片
  └── 每张图挂 Save 控件
        ├── Format: [PDF ▼ | PNG | SVG]
        ├── DPI: [300]
        ├── Width: [800]  Height: [600]
        └── [Save] 按钮
            ↓
        POST /api/plot-kernels/save
            ↓
        kernel-lite-core :: save()
          ├── 回放原始脚本
          ├── 追加 save 参数指令
          ├── 写入 artifact 目录
          └── 返回文件路径
```

---

## Implementation Plan

### Repos Involved

| Repo | Path | Role |
|---|---|---|
| warmplot (monorepo) | `../warmplot/packages/kernel-lite-core/` | 核心运行时：render/save 逻辑 |
| warmplot (monorepo) | `../warmplot/packages/pi-kernel-plot/` | Pi 工具注册：`kernel_plot_render` |
| annovibe | `.` | 前端组件 + Save API + Settings |

---

## Layer 1: kernel-lite-core

### 1.1 新增类型 (`types.ts`)

```ts
/**
 * 一次 render 调用产生的单张图片数据（base64，不写磁盘）。
 */
export interface InlineImage {
  data: string;       // base64 (不含 "data:xxx;base64," 前缀)
  mimeType: string;   // image/png | image/svg+xml
  width: number | null;
  height: number | null;
}

/**
 * render() 返回的结果。
 */
export interface ExecuteRenderResult {
  /** stdout 减去图片标记后的纯文本 */
  stdout: string;
  /** 原始 stderr */
  stderr: string;
  /** 内嵌图片列表 */
  images: InlineImage[];
  /** 保存回放所需的上下文（无图片时 null） */
  replayContext: {
    scriptPath: string;
    outputDir: string;
    language: KernelLanguage;
  } | null;
}

/**
 * render() 的输入参数。
 */
export interface ExecuteRenderInput {
  cwd: string;
  ownerId: string;
  language: KernelLanguage;
  code: string;
  title?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * save() 的输入参数。保存回放 render 脚本并输出永久 artifact。
 */
export interface ExecuteSaveInput {
  scriptPath: string;
  outputDir: string;
  language: KernelLanguage;
  /** 保存格式 */
  format: "png" | "pdf" | "svg";
  dpi: number;
  width: number;
  height: number;
  /** 可选：归档目录（默认用 archiveRoot） */
  archiveRoot?: string;
  ownerId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * save() 的返回结果。
 */
export interface ExecuteSaveResult {
  artifacts: KernelArtifact[];
  savedPath: string;
}
```

同时扩展 `KernelLiteCore` 接口：

```ts
export interface KernelLiteCore {
  run(input: ExecuteKernelRunInput): Promise<ExecuteKernelRunResult>;
  stopSession(input: { ownerId: string; language?: KernelLanguage }): Promise<void>;
  cancelRun(runId: string, reason?: string): Promise<boolean>;
  listArtifacts(...): Promise<KernelArtifact[]>;
  dispose(): Promise<void>;

  // === 新增 ===
  render(input: ExecuteRenderInput): Promise<ExecuteRenderResult>;
  save(input: ExecuteSaveInput): Promise<ExecuteSaveResult>;
}
```

### 1.2 R/Python Helper 注入 (`render-helpers.ts` — 新文件)

**设计原则**：AI 写标准绘图代码（`ggplot()`, `plt.plot()` 等），**不需要显式调用 `render_plot()`**。Helper 通过以下方式自动捕获：

- **R**: hook `print.ggplot`，在每次 ggplot 打印时自动输出 `__ANNOVIBE_IMAGE__`
- **Python**: monkey-patch `plt.show()` 和 `Figure.savefig()`，拦截后自动编码

#### R helper（注入在用户代码前）

```r
# --- auto-injected by kernel-lite-core render ---
library(base64enc)

.render_plot <- function(plot = NULL, width = 800, height = 600, dpi = 100) {
  if (is.null(plot)) {
    if (exists("last_plot", envir = globalenv())) {
      plot <- get("last_plot", envir = globalenv())
    } else {
      message("render_plot: no plot object available")
      return(invisible(NULL))
    }
  }
  tmp <- tempfile(fileext = ".png")
  png(tmp, width = width, height = height, res = dpi, bg = "white")
  tryCatch(print(plot), finally = dev.off())
  raw <- readBin(tmp, "raw", file.info(tmp)$size)
  b64 <- base64encode(raw)
  unlink(tmp)
  meta <- sprintf('{"mime":"image/png","w":%d,"h":%d}', width, height)
  cat(sprintf("__ANNOVIBE_IMAGE__%s__%s__END__\n", meta, b64))
  invisible(plot)
}

# Hook ggplot2 print to auto-capture
if ("ggplot2" %in% .packages()) {
  .render_original_print_ggplot <- get("print.ggplot", envir = asNamespace("ggplot2"))
  unlockBinding("print.ggplot", asNamespace("ggplot2"))
  assign("print.ggplot", function(x, ...) {
    .render_original_print_ggplot(x, ...)
    .render_plot(x)
  }, envir = asNamespace("ggplot2"))
}
# Also hook last_plot setter
setHook("before.plot.new", function(...) {
  .render_plot()
}, action = "append")
# --- end injected ---
```

#### Python helper（注入在用户代码前）

```python
# --- auto-injected by kernel-lite-core render ---
import io, base64, json, functools

def _render_plot(fig=None, width=800, height=600, dpi=100):
    import matplotlib.pyplot as plt
    if fig is None:
        fig = plt.gcf()
    fig.set_size_inches(width / dpi, height / dpi)
    buf = io.BytesIO()
    fig.savefig(buf, format='png', dpi=dpi, bbox_inches='tight',
                facecolor='white', edgecolor='none')
    buf.seek(0)
    b64 = base64.b64encode(buf.read()).decode('ascii')
    buf.close()
    meta = json.dumps({"mime":"image/png","w":width,"h":height})
    print(f"__ANNOVIBE_IMAGE__{meta}__{b64}__END__")

# Monkey-patch plt.show() and figure savefig
import matplotlib.pyplot as _plt
_original_show = _plt.show
def _patched_show(*args, **kwargs):
    _render_plot()
    _original_show(*args, **kwargs)
_plt.show = _patched_show

_original_savefig = _plt.Figure.savefig
def _patched_savefig(self, *args, **kwargs):
    _render_plot(self)
    return _original_savefig(self, *args, **kwargs)
_plt.Figure.savefig = _patched_savefig
# --- end injected ---
```

### 1.3 stdout 标记解析器

```ts
const IMAGE_MARKER_RE =
  /__ANNOVIBE_IMAGE__(\{[^}]+\})__([A-Za-z0-9+/=]+)__END__\n?/g;

function parseImageMarkers(stdout: string): {
  images: InlineImage[];
  textOutput: string;
} {
  const images: InlineImage[] = [];
  const textOutput = stdout.replace(IMAGE_MARKER_RE, (_, metaStr, b64) => {
    try {
      const meta = JSON.parse(metaStr);
      images.push({
        data: b64,
        mimeType: meta.mime ?? "image/png",
        width: meta.w ?? null,
        height: meta.h ?? null,
      });
    } catch { /* ignore malformed marker */ }
    return "";
  }).trim();
  return { images, textOutput };
}
```

### 1.4 `render()` 方法 (`core.ts`)

```ts
async render(input: ExecuteRenderInput): Promise<ExecuteRenderResult> {
  if (!this.policy.enabled) throw new Error("Kernel plotting is disabled");
  assertLanguage(input.language);

  const runId = createRunId();
  const tmpDir = join(this.tmpRoot, `render-${runId}`);
  mkdirSync(tmpDir, { recursive: true });

  const codeWithHelpers = injectRenderHelpers(input.language, input.code);
  const scriptPath = join(tmpDir, `render.${input.language === "python" ? "py" : "R"}`);
  writeFileSync(scriptPath, codeWithHelpers);

  const result = await runWorkerRuntime({
    run: {
      id: runId,
      language: input.language,
      code: codeWithHelpers,
      cwd: input.cwd,
      outputDir: tmpDir,
      scriptPath,
      stdoutPath: join(tmpDir, "stdout.txt"),
      stderrPath: join(tmpDir, "stderr.txt"),
      timeoutMs: input.timeoutMs ?? this.policy.timeoutMs,
      env: input.env ?? {},
      signal: input.signal,
    },
    policy: this.policy,
  });

  const { images, textOutput } = parseImageMarkers(result.stdout);

  return {
    stdout: textOutput,
    stderr: result.stderr,
    images,
    replayContext:
      images.length > 0
        ? { scriptPath, outputDir: tmpDir, language: input.language }
        : null,
  };
}
```

### 1.5 `save()` 方法 (`core.ts`)

```ts
async save(input: ExecuteSaveInput): Promise<ExecuteSaveResult> {
  const originalCode = readFileSync(input.scriptPath, "utf-8");
  const saveDirective = generateSaveDirective({
    language: input.language,
    format: input.format,
    dpi: input.dpi,
    width: input.width,
    height: input.height,
  });

  const fullCode = `${originalCode}\n${saveDirective}`;

  const runId = createRunId();
  const archive = await prepareRunArchive({
    cwd: dirname(input.outputDir),
    archiveRoot: input.archiveRoot,
    ownerId: input.ownerId ?? "save",
    runId,
    language: input.language,
    code: fullCode,
  });

  const result = await runWorkerRuntime({
    run: {
      id: runId,
      language: input.language,
      code: fullCode,
      cwd: dirname(input.outputDir),
      outputDir: archive.outputDir,
      scriptPath: archive.scriptPath,
      stdoutPath: archive.stdoutPath,
      stderrPath: archive.stderrPath,
      timeoutMs: input.timeoutMs ?? this.policy.timeoutMs,
      env: {},
      signal: input.signal,
    },
    policy: this.policy,
  });

  const artifacts = await scanArtifacts({
    archiveRoot: archive.archiveRoot,
    outputDir: archive.outputDir,
    maxArtifactBytes: this.policy.maxArtifactBytes,
    maxArtifactsPerRun: this.policy.maxArtifactsPerRun,
  });

  return {
    artifacts,
    savedPath: artifacts[0]?.path ?? archive.outputDir,
  };
}

function generateSaveDirective(input: {
  language: KernelLanguage;
  format: "png" | "pdf" | "svg";
  dpi: number;
  width: number;
  height: number;
}): string {
  const outName = `save_${Date.now()}.${input.format}`;
  const outPath =
    input.language === "python"
      ? `os.path.join(WARMPLOT_OUTPUT_DIR, "${outName}")`
      : `file.path(WARMPLOT_OUTPUT_DIR, "${outName}")`;

  if (input.language === "python") {
    return [
      `import matplotlib.pyplot as plt`,
      `import os`,
      `fig = plt.gcf()`,
      `fig.set_size_inches(${input.width / input.dpi}, ${input.height / input.dpi})`,
      `fig.savefig(${outPath}, format="${input.format}", dpi=${input.dpi}, bbox_inches="tight", facecolor="white")`,
      `print(f"Saved: " + ${outPath})`,
    ].join("\n");
  }

  return [
    `library(ggplot2)`,
    `p <- last_plot()`,
    `ggsave(file.path(WARMPLOT_OUTPUT_DIR, "${outName}"), plot = p,`,
    `  width = ${input.width / input.dpi}, height = ${input.height / input.dpi},`,
    `  dpi = ${input.dpi}, device = "${input.format === "svg" ? "svg" : input.format}")`,
    `cat("Saved:", file.path(WARMPLOT_OUTPUT_DIR, "${outName}"))`,
  ].join("\n");
}
```

---

## Layer 2: pi-kernel-plot

### 2.1 新增类型 (`types.ts`)

```ts
export interface InlineImage {
  data: string;
  mimeType: string;
  width: number | null;
  height: number | null;
}

export interface ExecuteRenderResult {
  stdout: string;
  stderr: string;
  images: InlineImage[];
  replayContext: {
    scriptPath: string;
    outputDir: string;
    language: KernelLanguage;
  } | null;
}

export interface ExecuteRenderInput {
  cwd: string;
  ownerId: string;
  language: KernelLanguage;
  code: string;
  title?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ExecuteSaveInput {
  scriptPath: string;
  outputDir: string;
  language: KernelLanguage;
  format: "png" | "pdf" | "svg";
  dpi: number;
  width: number;
  height: number;
  archiveRoot?: string;
  ownerId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ExecuteSaveResult {
  artifacts: KernelArtifact[];
  savedPath: string;
}

/** render 的 tool details schema */
export interface KernelPlotRenderDetails {
  schema: "kernel-plot.render.v1";
  kind: "render";
  imageCount: number;
  replayContext: {
    scriptPath: string;
    outputDir: string;
    language: KernelLanguage;
  } | null;
}
```

扩展 `KernelLiteCore` 接口和 `ToolContent` 类型。

### 2.2 新增 `kernel_plot_render` 工具 (`tools.ts`)

```ts
const render = defineTool({
  name: "kernel_plot_render",
  label: "Workbench Render",
  description:
    "Quickly render R/Python plots and return them inline in chat without saving to disk. " +
    "Use this for fast iteration and preview. When satisfied with the result, " +
    "use the Save button in the UI to persist as PDF/PNG/SVG.",
  promptSnippet:
    "Render plots inline in chat with kernel_plot_render for fast previews.",
  promptGuidelines: [
    "Prefer kernel_plot_render for iterative plot development — results appear inline immediately.",
    "Use kernel_plot_run only when you need to save final artifacts (PDF, SVG, data files).",
    "In kernel_plot_render code, use standard plotting functions (ggplot, matplotlib) — previews are auto-captured.",
    "Explicit render_plot() calls are optional but available for fine-grained control.",
  ],
  executionMode: "sequential",
  parameters: Type.Object({
    language: LanguageSchema,
    code: Type.String({
      description:
        "R or Python plotting code. Plot outputs are automatically captured as inline previews. " +
        "Use standard ggplot/matplotlib/seaborn — no special wrapper needed.",
    }),
    title: Type.Optional(
      Type.String({ description: "Short descriptive title for this render." })
    ),
    timeoutMs: Type.Optional(
      Type.Number({ description: "Execution timeout in ms." })
    ),
  }),

  async execute(
    _toolCallId: string,
    params: RunParams,
    signal: AbortSignal,
    _onUpdate: unknown,
    ctx: ExtensionContext
  ) {
    const core = await getKernelLiteCore();
    if (!core.render) {
      throw new Error(
        "The installed version of @seqyuan/kernel-lite-core does not support render(). " +
          "Update the package or rebuild from source."
      );
    }

    const result = await core.render({
      cwd: ctx.cwd,
      ownerId: ownerIdFromContext(ctx),
      language: params.language,
      code: params.code,
      title: params.title,
      timeoutMs: params.timeoutMs,
      signal,
    });

    const content: ToolContent = [];

    // text summary
    const lines = [
      `kernel_plot_render: ${result.images.length} image(s)`,
    ];
    if (result.stdout.trim()) {
      lines.push("stdout:", result.stdout.trim());
    }
    if (result.stderr.trim()) {
      lines.push("stderr:", result.stderr.trim());
    }
    content.push({ type: "text", text: lines.join("\n") });

    // all images inline
    for (const img of result.images) {
      content.push({
        type: "image",
        data: img.data,
        mimeType: img.mimeType,
        renderMeta: {
          width: img.width,
          height: img.height,
        },
      });
    }

    return {
      content,
      details: {
        schema: "kernel-plot.render.v1",
        kind: "render",
        imageCount: result.images.length,
        replayContext: result.replayContext,
      } as KernelPlotRenderDetails,
    };
  },

  renderResult: renderKernelPlotRenderResult, // TUI renderer (text-only fallback)
});
```

### 2.3 注册工具 (`extensions/kernel-plot.ts`)

```ts
export default function (pi: ExtensionAPI) {
  const tools = createKernelPlotTools();
  pi.registerTool(tools.run);
  pi.registerTool(tools.render);    // NEW
  pi.registerTool(tools.stop);
  pi.registerTool(tools.artifacts);
  pi.registerTool(tools.configure);
  // ...
}
```

### 2.4 Prompt 更新

workbench prompt 中强调：

```
Use kernel_plot_render for iterative plotting — images auto-render inline in chat without saving files.
Use kernel_plot_run only for final artifacts with explicit save.
```

---

## Layer 3: annovibe

### 3.1 ImagePreviewWithSave 组件 (`components/ImagePreviewWithSave.tsx` — 新文件)

```tsx
interface ImagePreviewWithSaveProps {
  /** base64 图片数据 */
  imageData: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  /** save 需要的回放上下文 */
  replayContext: {
    scriptPath: string;
    outputDir: string;
    language: "r" | "python";
  } | null;
  /** 当前 session id */
  sessionId: string;
  /** 默认保存设置 */
  saveDefaults?: {
    format: "png" | "pdf" | "svg";
    dpi: number;
    width: number;
    height: number;
  };
}
```

**UI 结构：**

```
┌────────────────────────────────────────────┐
│                                            │
│     [ inline image rendered here ]          │
│                                            │
│────────────────────────────────────────────│ ← hover 时展开
│  Format: [PDF ▼ PNG SVG]  DPI: [300__]    │
│  W: [800___]  H: [600___]                 │
│                              [Save] [✕]    │
└────────────────────────────────────────────┘
```

**行为**：
- 默认紧凑模式（只显示图片）
- 鼠标 hover 到图片区域时展开保存栏
- `Save` 按钮 → `POST /api/plot-kernels/save` → loading → 显示保存路径
- 若无 `replayContext`，隐藏保存栏

### 3.2 Save API (`app/api/plot-kernels/save/route.ts` — 新文件)

```ts
// POST /api/plot-kernels/save
export async function POST(req: Request) {
  const body = await req.json() as {
    sessionId: string;
    scriptPath: string;
    outputDir: string;
    language: "r" | "python";
    format: "png" | "pdf" | "svg";
    dpi: number;
    width: number;
    height: number;
  };

  // Validate session exists
  const session = getRpcSession(body.sessionId);
  if (!session?.isAlive()) {
    return NextResponse.json({ error: "Session not active" }, { status: 404 });
  }

  // Get kernel-lite-core
  const { createKernelLiteCore } = await import("@seqyuan/kernel-lite-core");
  const core = await createKernelLiteCore();

  if (!core.save) {
    return NextResponse.json(
      { error: "kernel-lite-core does not support save" },
      { status: 501 }
    );
  }

  const result = await core.save({
    scriptPath: body.scriptPath,
    outputDir: body.outputDir,
    language: body.language,
    format: body.format,
    dpi: body.dpi,
    width: body.width,
    height: body.height,
    ownerId: body.sessionId,
  });

  return NextResponse.json(result);
}
```

### 3.3 MessageView 集成 (`components/MessageView.tsx`)

在 `MessageView` 中检测 tool result 的 `details.schema`：

```tsx
if (details?.schema === "kernel-plot.render.v1" && details.kind === "render") {
  // Replace plain <img> with <ImagePreviewWithSave>
  return (
    <ImagePreviewWithSave
      imageData={imgData}
      mimeType={imgMime}
      width={imgWidth}
      height={imgHeight}
      replayContext={details.replayContext}
      sessionId={session.id}
      saveDefaults={settings.saveDefaults}
    />
  );
}
```

### 3.4 Settings (`lib/annovibe-settings.ts` + `components/PlotKernelsConfig.tsx`)

新增 setting 字段：

```ts
interface AnnoVibeSettings {
  // ... existing ...
  /** 默认保存格式 */
  saveFormat: "png" | "pdf" | "svg";
  /** 默认保存 DPI */
  saveDpi: number;
  /** 默认保存宽度 (px) */
  saveWidth: number;
  /** 默认保存高度 (px) */
  saveHeight: number;
}

// defaults
export const DEFAULT_SETTINGS = {
  saveFormat: "pdf" as const,
  saveDpi: 300,
  saveWidth: 800,
  saveHeight: 600,
};
```

Workbench Runtime 设置面板中添加保存默认值配置。

---

## Implementation Order

| Step | Module | What | Est. Lines | Depends On |
|---|---|---|---|---|
| 1 | kernel-lite-core | `types.ts` 新增类型 | ~80 | - |
| 2 | kernel-lite-core | `render-helpers.ts` — R/Python helper 生成 | ~200 | 1 |
| 3 | kernel-lite-core | `core.ts` — `render()` 方法 | ~100 | 1, 2 |
| 4 | kernel-lite-core | `core.ts` — `save()` 方法 | ~100 | 1 |
| 5 | kernel-lite-core | `index.ts` — 导出 render/save | ~10 | 3, 4 |
| 6 | pi-kernel-plot | `types.ts` 新增类型 | ~50 | 1 |
| 7 | pi-kernel-plot | `tools.ts` — `kernel_plot_render` 工具 | ~120 | 6 |
| 8 | pi-kernel-plot | `extensions/kernel-plot.ts` — 注册工具 | ~5 | 7 |
| 9 | pi-kernel-plot | Prompt 更新 | ~30 | 7 |
| 10 | annovibe | `ImagePreviewWithSave.tsx` 组件 | ~250 | 7 |
| 11 | annovibe | `app/api/plot-kernels/save/route.ts` | ~60 | 5 |
| 12 | annovibe | `MessageView.tsx` 集成 | ~50 | 10 |
| 13 | annovibe | `annovibe-settings.ts` + `PlotKernelsConfig.tsx` | ~80 | - |
| **Total** | | | **~1135** | |

---

## Non-Goals (for this pass)

- 不替换现有的 `kernel_plot_run` 行为
- 不修改 annovibe 的 `plot-kernel-extension.ts`（annovibe 侧一层薄封装即可，不重复 pi-kernel-plot 逻辑）
- 不支持 Jupyter runtime 的 render 模式
- 不自动清理临时 render 目录（由 OS tmp 自动回收）

---

## Acceptance Criteria

1. Workbench 模式下 AI 调用 `kernel_plot_render`，图片直接出现在聊天界面（不写项目目录）
2. 图片 hover 显示 Save 控件：格式下拉、DPI 输入、宽高输入
3. 点击 Save → 回放脚本 → 保存为指定格式/DPI/尺寸 → 显示保存路径
4. Workbench Runtime 设置中可配置默认保存格式/DPI/宽高
5. 现有 `kernel_plot_run` 行为不受影响
