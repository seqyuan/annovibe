import type { ToolCallContent } from "@/lib/types";

export type ToolKind = "terminal" | "edit" | "read" | "search" | "agent" | "tool";

export interface ToolPresentation {
  canonicalName: string;
  kind: ToolKind;
  label: string;
  summary: string;
}

function firstString(input: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = input[key];
    if (value !== undefined && value !== null && value !== "") return String(value);
  }
  return null;
}

function compactJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function truncate(value: string, max = 60): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(0, max - 3))}...`;
}

function filename(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? value;
}

export function canonicalToolName(name: string): string {
  const parts = name.toLowerCase().split("__").filter(Boolean);
  return parts[parts.length - 1] ?? name.toLowerCase();
}

export function summarizeToolInput(input: Record<string, unknown>, max = 120): string {
  const keys = Object.keys(input);
  if (keys.length === 0) return "";

  if ("command" in input) return String(input.command).slice(0, max);
  if ("cmd" in input) return String(input.cmd).slice(0, max);
  if ("path" in input) return String(input.path).slice(0, max);
  if ("file_path" in input) return String(input.file_path).slice(0, max);
  if ("pattern" in input) return String(input.pattern).slice(0, max);
  if ("query" in input) return String(input.query).slice(0, max);

  const first = input[keys[0]];
  return String(first).slice(0, max);
}

export function presentToolCall(tool: Pick<ToolCallContent, "toolName" | "input">): ToolPresentation {
  const rawName = tool.toolName || "tool";
  const canonicalName = canonicalToolName(rawName);
  const input = tool.input ?? {};

  if (["bash", "execute", "run", "shell", "exec_command", "execute_command"].includes(canonicalName)) {
    return {
      canonicalName,
      kind: "terminal",
      label: "Shell",
      summary: truncate(firstString(input, ["command", "cmd"]) ?? rawName, 60),
    };
  }
  if (["read", "readfile", "read_file"].includes(canonicalName)) {
    return {
      canonicalName,
      kind: "read",
      label: "Read",
      summary: truncate(firstString(input, ["file_path", "path"]) ?? rawName, 60),
    };
  }
  if (["write", "edit", "write_file", "create_file", "notebook_edit"].includes(canonicalName)) {
    const path = firstString(input, ["file_path", "path", "notebook_path", "filename"]);
    return {
      canonicalName,
      kind: "edit",
      label: "Edit",
      summary: truncate(path ? filename(path) : rawName, 60),
    };
  }
  if (["search", "grep", "glob", "find", "find_files", "websearch"].includes(canonicalName)) {
    return {
      canonicalName,
      kind: "search",
      label: "Search",
      summary: truncate(firstString(input, ["pattern", "query", "glob"]) ?? rawName, 60),
    };
  }
  if (["subagent", "agent"].includes(canonicalName)) {
    const agent = firstString(input, ["agent", "name", "agentName"]);
    const prompt = firstString(input, ["prompt", "task", "message"]);
    return {
      canonicalName,
      kind: "agent",
      label: "Agent",
      summary: truncate([agent, prompt].filter(Boolean).join(": ") || rawName, 60),
    };
  }

  const fallback =
    firstString(input, ["command", "cmd", "path", "file_path", "pattern", "query", "glob", "prompt", "description"]) ??
    compactJson(input) ??
    rawName;

  return {
    canonicalName,
    kind: "tool",
    label: truncate(rawName, 60),
    summary: truncate(fallback, 60),
  };
}
