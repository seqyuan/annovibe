import { readFileSync } from "fs";
import type { WorkbenchArtifactRecord } from "./workbench-artifacts";
import type { WorkbenchNote } from "./workbench-notes";
import type { WorkbenchReview } from "./workbench-review";

// ============================================================================
// Types
// ============================================================================

export interface WorkbenchCell {
  index: number;
  toolCallId: string;
  runId?: string;
  language: "python" | "r";
  runtime?: "kernel-lite" | "worker";
  kernelId?: string;
  title: string;
  code: string;
  status: "succeeded" | "failed" | "unknown";
  stdoutPreview: string;
  stderrPreview: string;
  artifacts: WorkbenchArtifact[];
  createdAt?: string;
}

export interface WorkbenchArtifact {
  path: string;
  kind?: string;
  mimeType?: string;
}

export interface WorkbenchKernelState {
  freshness: "live" | "inferred";
  language: "python" | "r" | null;
  kernelId: string | null;
  totalRuns: number;
  imports: string[];
  liveObjects: WorkbenchLiveObject[];
  loadedObjects: LoadedObject[];
  recentRuns: { index: number; title: string; status: string }[];
  cells: WorkbenchCell[];
  artifacts?: WorkbenchArtifactRecord[];
  notes?: WorkbenchNote[];
  review?: WorkbenchReview;
}

export interface WorkbenchLiveObject {
  name: string;
  type: string;
  shape?: string | null;
  attrs?: string | null;
}

interface LoadedObject {
  name: string;
  source: string;
  loadedInRun: number;
}

// ============================================================================
// Parsing helpers
// ============================================================================

function parseJsonLine(line: string): Record<string, unknown> | null {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function getToolInput(block: Record<string, unknown>): Record<string, unknown> | null {
  const input = block["input"] ?? block["arguments"];
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  if (typeof input === "string") {
    try {
      return JSON.parse(input) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

function extractImports(code: string, language: string): string[] {
  const lines = code.split("\n");
  const imports: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (language === "python") {
      if (trimmed.startsWith("import ") || trimmed.startsWith("from ")) {
        // Normalize to short form
        imports.push(trimmed.replace(/\s*#.*$/, "").trim());
      }
    } else if (language === "r") {
      if (trimmed.match(/^(library|require)\(/)) {
        imports.push(trimmed);
      }
    }
  }
  return imports;
}

function extractDataLoads(code: string, language: string): LoadedObject[] {
  const lines = code.split("\n");
  const loads: LoadedObject[] = [];
  const patterns =
    language === "python"
      ? [
          /^(\w+)\s*=\s*(?:sc\.read|scanpy\.read|pd\.read_csv|pd\.read_parquet|pd\.read_excel|pd\.read_table|pd\.read_hdf|dd\.read_csv)\(/,
          /^(\w+)\s*=\s*(?:np\.load|pickle\.load)\(/,
        ]
      : [
          /^(\w+)\s*<-\s*(?:readRDS|read\.rds|qread|qs::qread|read\.qs|read_csv|read\.csv|read_parquet)\(/,
          /^(\w+)\s*=\s*(?:readRDS|read\.rds|qread|qs::qread|read\.qs|read_csv|read\.csv)\(/,
        ];

  for (const line of lines) {
    const trimmed = line.trim();
    for (const pattern of patterns) {
      const match = trimmed.match(pattern);
      if (match) {
        loads.push({ name: match[1], source: line.trim(), loadedInRun: -1 });
        break;
      }
    }
  }
  return loads;
}

function extractTitle(code: string): string {
  const firstLine = code.split("\n")[0]?.trim() ?? "";
  // Remove imports and common boilerplate to find actual title
  if (firstLine.startsWith("import ") || firstLine.startsWith("from ") || firstLine.startsWith("library(")) {
    return "";
  }
  return firstLine.replace(/^#\s*/, "").slice(0, 80);
}

function decodeDetails(details: unknown): Record<string, unknown> | null {
  if (typeof details === "string") {
    try { return JSON.parse(details) as Record<string, unknown>; } catch { return null; }
  }
  if (typeof details === "object" && details !== null && !Array.isArray(details)) {
    return details as Record<string, unknown>;
  }
  return null;
}

function normalizeArtifacts(raw: unknown): WorkbenchArtifact[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((a: unknown) => {
    if (typeof a === "string") return { path: a };
    if (typeof a === "object" && a !== null) {
      const obj = a as Record<string, unknown>;
      return {
        path: (typeof obj["path"] === "string" ? obj["path"] : "") || (typeof obj["filePath"] === "string" ? obj["filePath"] : ""),
        kind: typeof obj["kind"] === "string" ? obj["kind"] : undefined,
        mimeType: typeof obj["mimeType"] === "string" ? obj["mimeType"] : undefined,
      };
    }
    return { path: "" };
  }).filter((a) => a.path);
}

// ============================================================================
// Main parser
// ============================================================================

export function parseWorkbenchKernelState(sessionJsonlPath: string): WorkbenchKernelState | null {
  let raw: string;
  try {
    raw = readFileSync(sessionJsonlPath, "utf-8");
  } catch {
    return null;
  }

  const lines = raw.split("\n").filter((l) => l.trim());
  const cells: WorkbenchCell[] = [];
  const toolResults = new Map<string, Record<string, unknown>>();
  const inspectCallIds = new Set<string>();
  const allImports = new Set<string>();
  const loadedObjectsMap = new Map<string, LoadedObject>();
  let liveObjects: WorkbenchLiveObject[] = [];

  let language: "python" | "r" | null = null;
  let kernelId: string | null = null;

  // Pass 1: collect tool calls and results
  for (const line of lines) {
    const entry = parseJsonLine(line);
    if (!entry || entry["type"] !== "message") continue;

    const msg = entry["message"] as Record<string, unknown> | undefined;
    if (!msg) continue;

    const role = msg["role"] as string | undefined;
    const content = msg["content"] as Array<Record<string, unknown>> | undefined;
    if (!content) continue;

    if (role === "assistant") {
      for (const block of content) {
        const blockType = block["type"];
        if (blockType !== "toolCall" && blockType !== "tool_call") continue;

        const name = (block["name"] ?? block["toolName"]) as string | undefined;
        if (name !== "kernel_plot_run" && name !== "kernel_plot_render" && name !== "kernel_plot_inspect") continue;

        const toolCallId = (block["toolCallId"] ?? block["id"]) as string | undefined;
        const input = getToolInput(block);
        if (!input || !toolCallId) continue;

        if (name === "kernel_plot_inspect") {
          inspectCallIds.add(toolCallId);
          const inspectLang = typeof input["language"] === "string" ? input["language"] as "python" | "r" : null;
          const inspectKernelId = typeof input["kernelId"] === "string" ? input["kernelId"] : undefined;
          if (inspectLang) language = inspectLang;
          if (inspectKernelId) kernelId = inspectKernelId;
          continue;
        }

        const code = typeof input["code"] === "string" ? input["code"] : "";
        const createdAt = typeof entry["timestamp"] === "string" ? entry["timestamp"] : undefined;
        const cellLang = (typeof input["language"] === "string" ? input["language"] : null) as "python" | "r" | null;
        const cellRuntime = typeof input["runtime"] === "string" ? input["runtime"] as "kernel-lite" | "worker" : undefined;
        const cellKernelId = typeof input["kernelId"] === "string" ? input["kernelId"] : undefined;
        const title = typeof input["title"] === "string" && input["title"].trim()
          ? input["title"].trim()
          : extractTitle(code) || (name === "kernel_plot_run" ? "kernel_plot_run" : "kernel_plot_render");

        if (cellLang) language = cellLang;
        if (cellKernelId) kernelId = cellKernelId;

        // Extract imports and data loads
        if (cellLang) {
          for (const imp of extractImports(code, cellLang)) {
            allImports.add(imp);
          }
          for (const load of extractDataLoads(code, cellLang)) {
            loadedObjectsMap.set(load.name, load);
          }
        }

        const cell: WorkbenchCell = {
          index: cells.length + 1,
          toolCallId,
          language: cellLang ?? "python",
          runtime: cellRuntime,
          kernelId: cellKernelId,
          title,
          code,
          status: "unknown",
          stdoutPreview: "",
          stderrPreview: "",
          artifacts: [],
          createdAt,
        };

        cells.push(cell);
        toolResults.set(toolCallId, { cell });
      }
    } else if (role === "toolResult" || role === "tool_result") {
      const toolCallId = (msg["toolCallId"] ?? msg["id"]) as string | undefined;
      if (!toolCallId) continue;

      // Parse result content
      let resultText = "";
      for (const block of content) {
        if (block["type"] === "text" && typeof block["text"] === "string") {
          resultText += block["text"] + "\n";
        }
      }

      if (inspectCallIds.has(toolCallId)) {
        const details = decodeDetails(msg["details"]);
        if (details?.["objects"] && Array.isArray(details["objects"])) {
          liveObjects = details["objects"].reduce<WorkbenchLiveObject[]>((items, obj) => {
            if (!obj || typeof obj !== "object") return items;
            const record = obj as Record<string, unknown>;
            const name = typeof record["name"] === "string" ? record["name"] : "";
            const type = typeof record["type"] === "string" ? record["type"] : "";
            if (!name) return items;
            items.push({
              name,
              type,
              shape: typeof record["shape"] === "string" ? record["shape"] : null,
              attrs: typeof record["attrs"] === "string" ? record["attrs"] : null,
            });
            return items;
          }, []);
        }
        continue;
      }

      const pending = toolResults.get(toolCallId);
      if (pending) {
        const cell = pending["cell"] as WorkbenchCell | undefined;
        const details = decodeDetails(msg["details"]);

        if (cell) {
          // Extract runId from details.run.runId (sent by kernel_plot_run's runDetails())
          if (details?.["run"] && typeof details["run"] === "object" && !Array.isArray(details["run"])) {
            const run = details["run"] as Record<string, unknown>;
            if (typeof run["runId"] === "string") cell.runId = run["runId"];
          }

          // Parse stdout/stderr from result text
          const stdoutMatch = resultText.match(/stdout:\n?([\s\S]*?)(?:\nstderr:|\nerror:|\n?$)/);
          const stderrMatch = resultText.match(/stderr:\n?([\s\S]*?)(?:\nartifacts:|\nerror:|\n?$)/);

          cell.stdoutPreview = (stdoutMatch?.[1] ?? "").trim().slice(0, 2000);
          cell.stderrPreview = (stderrMatch?.[1] ?? "").trim().slice(0, 2000);
          cell.status = resultText.includes("succeeded") || resultText.includes("kernel_plot_run succeeded")
            ? "succeeded"
            : resultText.includes("failed") || resultText.includes("error")
              ? "failed"
              : "unknown";

          // Artifacts from details
          if (details?.["artifacts"]) {
            cell.artifacts = normalizeArtifacts(details["artifacts"]);
          }
        }
      }
    }
  }

  if (cells.length === 0) return null;

  // Update loadedObject run indices
  for (const cell of cells) {
    for (const load of extractDataLoads(cell.code, cell.language)) {
      const existing = loadedObjectsMap.get(load.name);
      if (existing && existing.loadedInRun === -1) {
        existing.loadedInRun = cell.index;
      }
    }
  }

  return {
    freshness: liveObjects.length > 0 ? "live" : "inferred",
    language,
    kernelId,
    totalRuns: cells.length,
    imports: [...allImports],
    liveObjects,
    loadedObjects: [...loadedObjectsMap.values()].filter((o) => o.loadedInRun >= 0),
    recentRuns: cells.slice(-5).map((c) => ({ index: c.index, title: c.title, status: c.status })),
    cells,
  };
}

// ============================================================================
// Summary generator (for model context injection)
// ============================================================================

export function buildKernelStateSummary(state: WorkbenchKernelState): string {
  const parts: string[] = [`<workbench-kernel-state freshness=\"${state.freshness}\">`];

  // Header
  const lang = state.language ?? "?";
  const kernelStr = state.kernelId ? ` · kernel: ${state.kernelId}` : "";
  parts.push(`${lang === "python" ? "Python" : "R"} kernel-lite has executed ${state.totalRuns} runs${kernelStr}.`);
  if (state.freshness === "live") {
    parts.push("This state comes from the latest kernel_plot_inspect live runtime inspection.");
  } else {
    const langLabel = lang === "python" ? "python" : "r";
    parts.push("This state is inferred from prior code cells, not live-inspected. If the workbench session/kernel may have restarted, verify required objects before using or reloading them.");
    parts.push(`Suggestion: if this session has just been resumed or the kernel may have restarted, run kernel_plot_inspect(language="${langLabel}") to check which objects are still live.`);
  }

  // Imports
  if (state.imports.length > 0) {
    const deduped = state.imports
      .map((i) => i.replace(/\s*#.*$/, "").trim())
      .filter((i, idx, arr) => arr.indexOf(i) === idx);
    parts.push(`\nHistorically imported packages (inferred):`);
    for (const imp of deduped.slice(0, 15)) {
      parts.push(`  ${imp}`);
    }
    if (deduped.length > 15) parts.push(`  ... and ${deduped.length - 15} more`);
  }

  // Live or inferred objects
  if (state.freshness === "live" && state.liveObjects.length > 0) {
    parts.push(`\nLive objects currently in memory:`);
    for (const obj of state.liveObjects.slice(0, 12)) {
      parts.push(`  ${obj.name}: ${obj.type}${obj.shape ? ` (${obj.shape})` : ""}${obj.attrs ? ` — ${obj.attrs}` : ""}`);
    }
  } else if (state.loadedObjects.length > 0) {
    parts.push(`\nHistorically loaded objects (may still be in memory — verify before reloading):`);
    for (const obj of state.loadedObjects.slice(0, 8)) {
      parts.push(`  ${obj.name} (loaded in run #${obj.loadedInRun})`);
    }
  }

  // Recent runs
  if (state.recentRuns.length > 0) {
    parts.push(`\nRecent runs:`);
    for (const run of state.recentRuns) {
      const icon = run.status === "succeeded" ? "✅" : run.status === "failed" ? "❌" : "⬜";
      parts.push(`  #${run.index} ${icon} ${run.title}`);
    }
  }

  // Rules
  parts.push(`
Rules:
- If freshness is live and a required object is listed, reuse it and do not reload.
- If freshness is inferred or a required object is not listed, first inspect/check existence before loading.
- Cheap package imports are acceptable after a resume if needed, but avoid repeating boilerplate in every call.
- For large objects, first check existence: Python: if 'name' not in globals() — R: if (!exists('name')).
- Do NOT call sc.read() / readRDS() / qread() blindly at the top of every call.
- If a required object is missing after a resumed session, reload only that missing object from its known source path, then continue using it.`);

  parts.push("</workbench-kernel-state>");
  return parts.join("\n");
}
