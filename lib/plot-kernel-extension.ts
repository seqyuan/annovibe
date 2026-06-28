import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createKernelLiteCore, type ExecuteKernelRunResult, type KernelArtifact, type KernelLanguage, type KernelLiteCoreService } from "@seqyuan/kernel-lite-core";
import { readFile, stat } from "fs/promises";
import { readAnnoVibeSettings } from "./annovibe-settings";
import { getSessionMeta } from "./session-meta-store";
import { issueReplayToken } from "./replay-token-store";

type KernelRuntime = "kernel-lite" | "worker";

interface RunParams {
  language: KernelLanguage;
  code: string;
  runtime?: KernelRuntime;
  kernelId?: string;
  title?: string;
  timeoutMs?: number;
}

interface InspectParams {
  language: KernelLanguage;
  kernelId?: string;
  timeoutMs?: number;
}

interface StopParams {
  language?: KernelLanguage;
}

interface ArtifactsParams {
  limit?: number;
}

const MAX_PREVIEW_CHARS = 4000;
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;

const kernelPlotRunPromptSnippet = "Run short R/Python Workbench code in a warm kernel and save artifacts to disk.";
const kernelPlotPromptGuidelines = [
  "Use kernel_plot_run for iterative R/Python Workbench analysis when data should stay in memory across turns.",
  "When a project default R/Python kernel is configured, use it for bioinformatics analysis unless the user requests a different runtime.",
  "Use kernel_plot_run with runtime: \"worker\" for one-shot reproducible scripts.",
  "kernel-lite memory persistence: packages imported and variables assigned in one kernel_plot_run call remain available in all subsequent kernel-lite calls. Do NOT re-import the same packages (import scanpy, library(Seurat), etc.) in every call — import each package only once, in the first run that needs it.",
  "kernel-lite data persistence: large objects loaded (sc.read, readRDS, qread, pd.read_csv, etc.) stay in memory across turns. Before reloading data, check if the object still exists: Python: if 'adata' not in globals(): adata = sc.read(...). R: if (!exists('seurat_obj')) seurat_obj <- readRDS(...). Print a message when reusing in-memory data vs reloading.",
  "Do NOT blindly reload h5ad/rds/qs files at the top of every call — this wastes time and memory. Only reload when the object is genuinely missing or the user explicitly asks for a fresh load.",
  "In kernel_plot_run code, save every output under WARMPLOT_OUTPUT_DIR.",
  "Do not rely on notebook display; explicitly save PNG/JPEG/WebP previews plus any SVG, PDF, HTML, CSV, TSV, or JSON files.",
  "When an image artifact is produced, the web chat renders the returned image inline; do not claim images cannot be displayed.",
  "Do not use open, xdg-open, or other desktop viewers to show plots; return or reference the saved preview image path instead.",
  "If a plot also has a PDF/SVG version, include the PNG/JPEG/WebP preview path in the final answer, not only the PDF/SVG path.",
  "After a failed kernel_plot_run, inspect stderr and rerun only the minimal corrected code.",
  "Do not use bash to run Python or R scripts (conda run python, Rscript, etc.) when kernel_plot_run is available. Always prefer kernel_plot_run for analysis code.",
  "Use kernel_plot_stop when the user is done with a large object or asks to free memory.",
];

const kernelPlotRenderGuidelines = [
  "Use kernel_plot_render for one-shot iterative plot previews — images render inline in chat.",
  "Use kernel_plot_run when plots depend on objects already in warm kernel memory.",
  "Use kernel_plot_run for final artifact saves (PDF, SVG, data files).",
  "In kernel_plot_render code, call render_plot() to mark which plot to preview.",
  "For ggplot2 (R) and plt.show() (Python), previews are auto-captured as a convenience.",
  "For non-ggplot2 R plots (base, ComplexHeatmap), you MUST call render_plot() explicitly.",
  "For Python plots without plt.show(), you MUST call render_plot() explicitly.",
  "After a failed render, inspect stderr and rerun only the minimal corrected code.",
];

const kernelPlotInspectGuidelines = [
  "Use kernel_plot_inspect after resuming a workbench session, after a suspected kernel restart, or when unsure whether objects like adata/seurat_obj are still in memory.",
  "If inspect shows a required large object is present, reuse it and do not reload the source file.",
  "If inspect shows the required object is missing, reload only that missing object from the known source path, then continue.",
];

let corePromise: Promise<KernelLiteCoreService> | null = null;
let coreIdleTimeoutMs: number | null = null;

function getCore(): Promise<KernelLiteCoreService> {
  const idleTimeoutMs = readAnnoVibeSettings().plotIdleTimeoutMs;
  if (corePromise && coreIdleTimeoutMs === idleTimeoutMs) return corePromise;
  const previous = corePromise;
  coreIdleTimeoutMs = idleTimeoutMs;
  corePromise = Promise.resolve(createKernelLiteCore({
    policy: { idleTimeoutMs },
  }));
  previous?.then((core) => core.dispose()).catch(() => {});
  return corePromise;
}

function ownerIdFromContext(ctx: ExtensionContext): string {
  return ctx.sessionManager.getSessionId();
}

/**
 * Resolve the kernel ID to use for a run/render call.
 * Prefers the explicit kernelId from the tool call params.
 * Falls back to the session's initialKernelId from sidecar metadata
 * (set when the workbench was launched via the launcher modal).
 * Returns undefined if neither is available — kernel-lite-core will
 * fall back to its own project/global config resolution.
 */
function resolveKernelId(params: { kernelId?: string }, ctx: ExtensionContext): string | undefined {
  if (params.kernelId) return params.kernelId;
  const sessionId = ownerIdFromContext(ctx);
  const meta = getSessionMeta(sessionId);
  return meta?.initialKernelId;
}

/**
 * Resolve the runtime mode for a kernel_plot_run call.
 * If the model didn't specify a runtime and the session is a workbench session,
 * default to kernel-lite so data and packages persist across turns.
 */
function resolveRuntime(params: { runtime?: string }, ctx: ExtensionContext): string | undefined {
  if (params.runtime) return params.runtime;
  const sessionId = ownerIdFromContext(ctx);
  const meta = getSessionMeta(sessionId);
  if (meta?.sessionKind === "workbench") return "kernel-lite";
  return undefined;
}

function preview(text: string | undefined, maxChars = MAX_PREVIEW_CHARS): string {
  const value = text ?? "";
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n[truncated ${value.length - maxChars} chars]`;
}

function formatArtifactPaths(artifacts: KernelArtifact[]): string[] {
  if (artifacts.length === 0) return ["artifacts: none"];
  return ["artifacts:", ...artifacts.map((artifact) => `- ${artifact.path}`)];
}

function resultToText(result: ExecuteKernelRunResult): string {
  const lines = [
    `kernel_plot_run ${result.status}`,
    `run_id: ${result.runId}`,
    `runtime: ${result.runtime}`,
    `script: ${result.scriptPath}`,
    `stdout: ${result.stdoutPath}`,
    `stderr: ${result.stderrPath}`,
  ];
  const stdout = preview(result.stdout, 1200).trim();
  const stderr = preview(result.stderr, 1200).trim();
  if (stdout) lines.push("stdout:", stdout);
  if (stderr) lines.push("stderr:", stderr);
  if (result.error) lines.push(`error: ${result.error}`);
  lines.push(...formatArtifactPaths(result.artifacts));
  return lines.join("\n");
}

async function maybeReadFirstImage(artifacts: KernelArtifact[]) {
  const image = artifacts.find(
    (artifact) =>
      artifact.kind === "image" &&
      (artifact.mimeType === "image/png" || artifact.mimeType === "image/jpeg" || artifact.mimeType === "image/webp"),
  );
  if (!image) return undefined;

  try {
    const info = await stat(image.path);
    if (!info.isFile() || info.size > MAX_INLINE_IMAGE_BYTES) return undefined;
    const data = await readFile(image.path);
    return { type: "image" as const, data: data.toString("base64"), mimeType: image.mimeType };
  } catch {
    return undefined;
  }
}

function runDetails(result: ExecuteKernelRunResult) {
  return {
    schema: "kernel-plot.result.v1",
    kind: "run",
    run: {
      runId: result.runId,
      status: result.status,
      language: result.language,
      runtime: result.runtime,
      title: result.title,
      stdoutPath: result.stdoutPath,
      stderrPath: result.stderrPath,
      scriptPath: result.scriptPath,
      outputDir: result.outputDir,
      stdoutPreview: preview(result.stdout),
      stderrPreview: preview(result.stderr),
      error: result.error,
    },
    artifacts: result.artifacts,
    nextAction:
      result.status === "succeeded"
        ? "Inspect the artifact paths or continue iterating with kernel_plot_run."
        : "Inspect stderr and rerun only the minimal corrected code.",
  };
}

function artifactsText(artifacts: KernelArtifact[]): string {
  return ["kernel_plot_artifacts", ...formatArtifactPaths(artifacts)].join("\n");
}

function inspectCode(language: KernelLanguage): string {
  if (language === "python") {
    return `import inspect as _av_inspect
print("WORKBENCH_INSPECT_BEGIN")
for _name, _val in sorted(globals().items()):
    if _name.startswith("_"):
        continue
    if _av_inspect.ismodule(_val) or _av_inspect.isfunction(_val) or _av_inspect.isclass(_val):
        continue
    try:
        _typ = type(_val).__name__
        _shape = getattr(_val, "shape", None)
        _shape_s = "x".join(map(str, _shape)) if _shape is not None else ""
        _attrs = []
        if hasattr(_val, "obs"):
            _attrs.append("obs=" + ",".join(map(str, list(_val.obs.columns)[:20])))
        if hasattr(_val, "columns"):
            _attrs.append("columns=" + ",".join(map(str, list(_val.columns)[:20])))
        if isinstance(_val, dict):
            _attrs.append("keys=" + ",".join(map(str, list(_val.keys())[:20])))
        if isinstance(_val, (list, tuple, set)):
            _attrs.append("len=" + str(len(_val)))
        print(f"{_name}\t{_typ}\t{_shape_s}\t{' ; '.join(_attrs)}")
    except Exception as _e:
        print(f"{_name}\t<inspect-error>\t\t{type(_e).__name__}: {_e}")
print("WORKBENCH_INSPECT_END")`;
  }

  return `cat("WORKBENCH_INSPECT_BEGIN\\n")
for (.name in sort(ls(envir=.GlobalEnv))) {
  if (startsWith(.name, ".")) next
  .val <- get(.name, envir=.GlobalEnv)
  .class <- paste(class(.val), collapse=",")
  .dim <- tryCatch(dim(.val), error=function(e) NULL)
  .shape <- if (!is.null(.dim)) paste(.dim, collapse="x") else ""
  .attrs <- character()
  .cols <- tryCatch(colnames(.val), error=function(e) NULL)
  if (!is.null(.cols)) .attrs <- c(.attrs, paste0("columns=", paste(head(.cols, 20), collapse=",")))
  .names <- tryCatch(names(.val), error=function(e) NULL)
  if (!is.null(.names) && length(.names) > 0) .attrs <- c(.attrs, paste0("names=", paste(head(.names, 20), collapse=",")))
  cat(.name, "\\t", .class, "\\t", .shape, "\\t", paste(.attrs, collapse=" ; "), "\\n", sep="")
}
cat("WORKBENCH_INSPECT_END\\n")`;
}

function parseInspectObjects(stdout: string) {
  const start = stdout.indexOf("WORKBENCH_INSPECT_BEGIN");
  const end = stdout.indexOf("WORKBENCH_INSPECT_END");
  if (start < 0 || end < 0 || end <= start) return [];
  const body = stdout.slice(start + "WORKBENCH_INSPECT_BEGIN".length, end).trim();
  if (!body) return [];
  return body.split(/\r?\n/).map((line) => {
    const [name = "", type = "", shape = "", attrs = ""] = line.split("\t");
    return { name, type, shape: shape || null, attrs: attrs || null };
  }).filter((item) => item.name);
}

function inspectText(result: ExecuteKernelRunResult): string {
  const objects = parseInspectObjects(result.stdout);
  const lines = [
    `kernel_plot_inspect ${result.status}`,
    `run_id: ${result.runId}`,
    `runtime: ${result.runtime}`,
    `objects: ${objects.length}`,
  ];
  for (const obj of objects.slice(0, 80)) {
    lines.push(`- ${obj.name}: ${obj.type}${obj.shape ? ` (${obj.shape})` : ""}${obj.attrs ? ` — ${obj.attrs}` : ""}`);
  }
  const stderr = preview(result.stderr, 1200).trim();
  if (stderr) lines.push("stderr:", stderr);
  if (result.error) lines.push(`error: ${result.error}`);
  return lines.join("\n");
}

export function registerAnnoVibePlotKernelExtension(pi: ExtensionAPI): void {
  pi.registerTool(defineTool({
    name: "kernel_plot_run",
    label: "Workbench Run",
    description: "Execute short R or Python Workbench code in a warm kernel-lite runtime or one-shot worker and archive generated artifacts.",
    promptSnippet: kernelPlotRunPromptSnippet,
    promptGuidelines: kernelPlotPromptGuidelines,
    executionMode: "sequential",
    parameters: Type.Object({
      language: Type.Union([Type.Literal("python"), Type.Literal("r")], {
        description: "Runtime language for the plotting code.",
      }),
      code: Type.String({
        description: "R or Python code. Save files under WARMPLOT_OUTPUT_DIR or PI_KERNEL_PLOT_OUTPUT_DIR.",
      }),
      runtime: Type.Optional(Type.Union([Type.Literal("kernel-lite"), Type.Literal("worker")], {
        description: "kernel-lite keeps language state warm; worker runs a one-shot script.",
      })),
      kernelId: Type.Optional(Type.String({ description: "Optional configured Workbench kernel id to use for this run." })),
      title: Type.Optional(Type.String({ description: "Short title for the run." })),
      timeoutMs: Type.Optional(Type.Number({ description: "Execution timeout in milliseconds." })),
    }),
    async execute(_toolCallId: string, params: RunParams, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionContext) {
      const core = await getCore();
      const result = await core.run({
        cwd: ctx.cwd,
        ownerId: ownerIdFromContext(ctx),
        language: params.language,
        runtime: resolveRuntime(params, ctx),
        sessionKernelId: resolveKernelId(params, ctx),
        code: params.code,
        title: params.title,
        timeoutMs: params.timeoutMs,
        signal,
      } as Parameters<typeof core.run>[0] & { sessionKernelId?: string });
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [{ type: "text", text: resultToText(result) }];
      const image = await maybeReadFirstImage(result.artifacts);
      if (image) content.push(image);
      return { content, details: runDetails(result) };
    },
  }));

  pi.registerTool(defineTool({
    name: "kernel_plot_render",
    label: "Workbench Render",
    description: "Quick one-shot R/Python plot render — returns inline preview in chat without saving to disk. Call render_plot() to mark the preview target.",
    promptSnippet: "Render a plot inline with kernel_plot_render.",
    promptGuidelines: kernelPlotRenderGuidelines,
    executionMode: "sequential",
    parameters: Type.Object({
      language: Type.Union([Type.Literal("python"), Type.Literal("r")], {
        description: "Runtime language.",
      }),
      code: Type.String({
        description: "R or Python code. Call render_plot() to mark the preview target. ggplot2 and plt.show() are auto-captured as convenience.",
      }),
      kernelId: Type.Optional(Type.String({ description: "Optional configured Workbench kernel id to use for this render." })),
      title: Type.Optional(Type.String({ description: "Short title for the run." })),
      timeoutMs: Type.Optional(Type.Number({ description: "Execution timeout in milliseconds." })),
    }),
    async execute(_toolCallId: string, params: { language: KernelLanguage; code: string; kernelId?: string; title?: string; timeoutMs?: number }, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionContext) {
      const core = await getCore();
      // render/save are optional methods in KernelLiteCore interface; cast to access them
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const renderFn = (core as any).render as ((input: Record<string, unknown>) => Promise<Record<string, any>>) | undefined;
      if (!renderFn) throw new Error("kernel-lite-core does not support render() — update @seqyuan/kernel-lite-core");

      const result = await renderFn({
        cwd: ctx.cwd,
        ownerId: ownerIdFromContext(ctx),
        language: params.language,
        sessionKernelId: resolveKernelId(params, ctx),
        code: params.code,
        title: params.title,
        timeoutMs: params.timeoutMs,
        signal,
      });

      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
        { type: "text", text: `kernel_plot_render: ${result.images.length} image(s)` },
      ];
      if (result.stdout.trim()) content.push({ type: "text", text: result.stdout.trim() });
      if (result.stderr.trim()) content.push({ type: "text", text: result.stderr.trim() });
      for (const img of result.images) content.push({ type: "image", data: img.data, mimeType: img.mimeType });

      const replayToken = result.replayContext
        ? issueReplayToken({
            scriptPath: result.replayContext.scriptPath,
            outputDir: result.replayContext.outputDir,
            language: result.replayContext.language as "r" | "python",
            saveTargetKind: result.images[0]?.saveTargetKind ?? null,
          })
        : null;

      return {
        content,
        details: {
          schema: "kernel-plot.render.v1",
          kind: "render",
          imageCount: result.images.length,
          replayToken,
          saveTargetKind: result.images[0]?.saveTargetKind ?? null,
        },
      };
    },
  }));

  pi.registerTool(defineTool({
    name: "kernel_plot_inspect",
    label: "Workbench Inspect",
    description: "Inspect live variables in the current warm Workbench kernel without reloading data.",
    promptSnippet: "Inspect live warm-kernel variables before reloading large data.",
    promptGuidelines: kernelPlotInspectGuidelines,
    executionMode: "sequential",
    parameters: Type.Object({
      language: Type.Union([Type.Literal("python"), Type.Literal("r")], {
        description: "Runtime language to inspect.",
      }),
      kernelId: Type.Optional(Type.String({ description: "Optional configured Workbench kernel id to inspect." })),
      timeoutMs: Type.Optional(Type.Number({ description: "Execution timeout in milliseconds." })),
    }),
    async execute(_toolCallId: string, params: InspectParams, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionContext) {
      const core = await getCore();
      const result = await core.run({
        cwd: ctx.cwd,
        ownerId: ownerIdFromContext(ctx),
        language: params.language,
        runtime: "kernel-lite",
        sessionKernelId: resolveKernelId(params, ctx),
        code: inspectCode(params.language),
        title: "Inspect live workbench kernel state",
        timeoutMs: params.timeoutMs ?? 15000,
        signal,
      } as Parameters<typeof core.run>[0] & { sessionKernelId?: string });
      return {
        content: [{ type: "text" as const, text: inspectText(result) }],
        details: {
          schema: "kernel-plot.inspect.v1",
          kind: "inspect",
          run: {
            runId: result.runId,
            status: result.status,
            language: result.language,
            runtime: result.runtime,
            title: result.title,
          },
          objects: parseInspectObjects(result.stdout),
          stderrPreview: preview(result.stderr),
          error: result.error,
        },
      };
    },
  }));

  pi.registerTool(defineTool({
    name: "kernel_plot_stop",
    label: "Workbench Stop",
    description: "Stop the current Pi session's warm Workbench kernel for one language or all languages.",
    promptSnippet: "Stop warm R/Python Workbench kernels and release their memory.",
    promptGuidelines: kernelPlotPromptGuidelines,
    executionMode: "sequential",
    parameters: Type.Object({
      language: Type.Optional(Type.Union([Type.Literal("python"), Type.Literal("r")])),
    }),
    async execute(_toolCallId: string, params: StopParams, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionContext) {
      const core = await getCore();
      const ownerId = ownerIdFromContext(ctx);
      await core.stopSession({ ownerId, language: params.language });
      return {
        content: [{ type: "text" as const, text: `kernel_plot_stop stopped ${params.language ?? "all languages"}` }],
        details: {
          schema: "kernel-plot.result.v1",
          kind: "stop",
          stopped: { ownerId, language: params.language },
          artifacts: [],
          nextAction: "Use kernel_plot_run to start a fresh warm kernel when needed.",
        },
      };
    },
  }));

  pi.registerTool(defineTool({
    name: "kernel_plot_artifacts",
    label: "Workbench Artifacts",
    description: "List recent archived Workbench artifacts for the current Pi session.",
    promptSnippet: "List recent R/Python Workbench artifact paths for this session.",
    promptGuidelines: kernelPlotPromptGuidelines,
    parameters: Type.Object({
      limit: Type.Optional(Type.Number({ description: "Maximum number of recent artifacts to list." })),
    }),
    async execute(_toolCallId: string, params: ArtifactsParams, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionContext) {
      const core = await getCore();
      const ownerId = ownerIdFromContext(ctx);
      const artifactList = await core.listArtifacts({ cwd: ctx.cwd, ownerId, limit: params.limit });
      return {
        content: [{ type: "text" as const, text: artifactsText(artifactList) }],
        details: {
          schema: "kernel-plot.result.v1",
          kind: "artifacts",
          ownerId,
          artifacts: artifactList,
          nextAction: "Open or inspect the listed artifact paths, or continue plotting with kernel_plot_run.",
        },
      };
    },
  }));

  pi.on("session_shutdown", async (_event, ctx) => {
    const core = await getCore();
    await core.stopSession({ ownerId: ownerIdFromContext(ctx) }).catch((error: unknown) => {
      ctx.ui.notify(`kernel plot cleanup failed: ${error instanceof Error ? error.message : String(error)}`, "warning");
    });
  });
}
