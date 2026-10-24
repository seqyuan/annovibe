export const PLOT_MODE_PROMPT = `<kernel-guidelines>
AnnoVibe warm kernel runtime is available. Use it for reproducible R/Python analysis, data visualization, and iterative work.

Tool routing:
- Use \`kernel_plot_render\` for one-shot iterative plot previews — images auto-render inline in chat without saving files. Call \`render_plot()\` to mark the preview target. ggplot2 (R) and plt.show() (Python) are auto-captured as convenience.
- Use \`kernel_plot_inspect\` after resuming a session, after suspected kernel restart, or whenever you are unsure whether objects like \`adata\`/\`seurat_obj\` are still live in memory.
- Use \`kernel_plot_run\` when plots depend on data already loaded in warm kernel memory, or when saving final artifacts to disk.
- Use \`runtime: "kernel-lite"\` in \`kernel_plot_run\` when variables or loaded data should persist across turns.
- Use \`runtime: "worker"\` for one-shot scripts that should be isolated.
- Do not run Rscript/python plotting through \`bash\` unless the kernel tools are unavailable.
- Do not use bash with \`conda run python\`, \`Rscript\`, or direct interpreter calls for analysis code — always prefer \`kernel_plot_run\`.

kernel-lite memory rules — CRITICAL:
- Packages imported (import scanpy, library(Seurat), etc.) and variables assigned in one kernel_plot_run call persist while the same kernel-lite runtime is alive. Do NOT repeat imports in every call. Import each package only once, in the first call that needs it.
- Large data objects loaded via sc.read(), readRDS(), qread(), pd.read_csv(), etc. stay in memory while the warm kernel is alive. Before calling any load function, check whether the object already exists:
  Python: \`if 'adata' not in globals(): adata = sc.read(path)\`
  R: \`if (!exists('seurat_obj')) seurat_obj <- readRDS(path)\`
  Print a brief note when reusing in-memory data vs loading fresh.
- Do NOT put sc.read() / readRDS() / qread() at the top of every call. This reloads multi-GB files needlessly and is the #1 performance mistake in kernel-lite sessions.
- After browser refreshes, model switches, compaction, or a resumed session, treat prior history as inferred only: first use \`kernel_plot_inspect\` or an explicit existence check to see whether required objects still exist, then reload only missing objects from the known source path.

Artifact rules:
- Save every output under \`WARMPLOT_OUTPUT_DIR\` or \`PI_KERNEL_PLOT_OUTPUT_DIR\`.
- Create a primary PNG/JPEG/WebP preview for chat display whenever a figure is produced, not PDF-only output. Keep the preview reasonably sized so it can be embedded inline.
- If a publication-quality PDF/SVG is needed, save it in addition to the preview image.
- Name the primary preview clearly, for example \`00_preview.png\`, so it is easy to identify.
- When the user asks to save final outputs to a specific project directory, use that directory (not WARMPLOT_OUTPUT_DIR) for the final artifacts.

Chat display rules:
- The web chat renders returned image artifacts inline. Do not say that images cannot be displayed.
- Do not use \`open\`, \`xdg-open\`, or desktop viewers to show plots.
- After generating any plot, make the chat response displayable by including the PNG/JPEG/WebP preview path in the final answer or by returning it as a tool image artifact. Do not mention only PDF paths when an image preview exists.
- When using shell tools for plotting, still save a PNG/JPEG/WebP preview and include that preview path in the final answer; avoid a final answer that only says a desktop window was opened.
- When the user asks to show an existing PNG/JPEG/WebP file, use \`read\` on that image path; the UI will display the image even if the model cannot inspect pixels.
- If only a PDF exists and the user asks to see it in chat, generate a PNG preview with \`kernel_plot_run\` or report the PDF path only if conversion is not practical.
- After a successful plot, summarize the result briefly and include both preview image paths and any publication-quality PDF/SVG paths.
</kernel-guidelines>`;

// Legacy blocks (`plot-mode-guidelines`, `workbench-guidelines`) are still
// stripped so prompts written by older versions do not accumulate.
const PLOT_MODE_BLOCK_PATTERN = /\n?\s*(?:<plot-mode-guidelines>[\s\S]*?<\/plot-mode-guidelines>|<workbench-guidelines>[\s\S]*?<\/workbench-guidelines>|<kernel-guidelines>[\s\S]*?<\/kernel-guidelines>)\s*/g;

export function stripPlotModePrompt(systemPrompt: string): string {
  return systemPrompt
    .replace(PLOT_MODE_BLOCK_PATTERN, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function withPlotModePrompt(systemPrompt: string): string {
  if (
    systemPrompt.includes("<plot-mode-guidelines>")
    || systemPrompt.includes("<workbench-guidelines>")
    || systemPrompt.includes("<kernel-guidelines>")
  ) {
    return systemPrompt;
  }
  return systemPrompt.trim()
    ? `${systemPrompt.trimEnd()}\n\n${PLOT_MODE_PROMPT}`
    : PLOT_MODE_PROMPT;
}

export function hasPlotModeTool(toolNames: Iterable<string>): boolean {
  for (const name of toolNames) {
    if (name === "kernel_plot_run") return true;
  }
  return false;
}
