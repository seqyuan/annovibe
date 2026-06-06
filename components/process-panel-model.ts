import { canonicalToolName, presentToolCall } from "@/lib/tool-presenter";
import type { ToolCallContent } from "@/lib/types";
import type { DisplayItem, ProcessItem, ThinkingItem, ToolItem, ToolMeta } from "@/components/process-panel-types";

const CONTEXT_TOOL_NAMES = new Set([
  "read",
  "read_file",
  "readfile",
  "search",
  "grep",
  "glob",
  "find",
  "find_files",
  "ls",
  "list",
  "list_files",
]);

export function getProcessToolMeta(tool: ToolCallContent): ToolMeta {
  const presentation = presentToolCall(tool);
  return {
    label: presentation.label,
    summary: presentation.summary,
    kind: presentation.kind,
  };
}

export function isContextTool(tool: ToolCallContent): boolean {
  return CONTEXT_TOOL_NAMES.has(canonicalToolName(tool.toolName));
}

export function groupProcessDisplayItems(items: ProcessItem[], isStreaming?: boolean): DisplayItem[] {
  const display: DisplayItem[] = [];
  let contextRun: ToolItem[] = [];

  const flush = () => {
    if (contextRun.length >= 3) {
      display.push({ type: "contextGroup", key: contextRun.map((item) => item.tool.toolCallId).join(":"), tools: contextRun });
    } else {
      display.push(...contextRun);
    }
    contextRun = [];
  };

  for (const item of items) {
    if (item.type === "tool" && isContextTool(item.tool) && (!isStreaming || item.status !== "running")) {
      contextRun.push(item);
      continue;
    }
    flush();
    display.push(item);
  }
  flush();
  return display;
}

export function buildProcessSummaryParts(toolItems: ToolItem[], thinkingBlocks: ThinkingItem[]): string[] {
  const runningTools = toolItems.filter((item) => item.status === "running");
  const completed = toolItems.filter((item) => item.status === "success").length;
  const failed = toolItems.filter((item) => item.status === "error").length;
  const unknown = toolItems.filter((item) => item.status === "unknown").length;

  return [
    toolItems.length > 0 ? `${toolItems.length} ${toolItems.length === 1 ? "tool" : "tools"}` : null,
    thinkingBlocks.length > 0 ? `${thinkingBlocks.length} ${thinkingBlocks.length === 1 ? "thought" : "thoughts"}` : null,
    runningTools.length > 0 ? `${runningTools.length} running` : null,
    completed > 0 ? `${completed} completed` : null,
    failed > 0 ? `${failed} failed` : null,
    unknown > 0 ? `${unknown} unknown` : null,
  ].filter(Boolean) as string[];
}
