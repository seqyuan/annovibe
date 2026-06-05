"use client";

import { useMemo, useState } from "react";
import {
  extractLocalImagePreviewPaths,
  ToolResultPreview,
  uniqueImagePaths,
  visibleToolResultText,
} from "@/components/ToolResultPreview";
import type { ImageContent, ToolCallContent, ToolResultMessage } from "@/lib/types";

type ToolStatus = "running" | "success" | "error" | "unknown";
type ToolKind = "terminal" | "edit" | "read" | "search" | "agent" | "tool";

interface ThinkingItem {
  content: string;
  duration?: number;
}

interface ToolMeta {
  label: string;
  summary: string;
  kind: ToolKind;
}

interface ToolItem {
  type: "tool";
  tool: ToolCallContent;
  result?: ToolResultMessage;
  status: ToolStatus;
  duration?: number;
  meta: ToolMeta;
}

interface ThinkingRowItem {
  type: "thinking";
  key: string;
  content: string;
  duration?: number;
}

type ProcessItem = ToolItem | ThinkingRowItem;

interface ContextGroupItem {
  type: "contextGroup";
  key: string;
  tools: ToolItem[];
}

type DisplayItem = ToolItem | ThinkingRowItem | ContextGroupItem;

interface ProcessPanelProps {
  tools: ToolCallContent[];
  results?: Map<string, ToolResultMessage>;
  durations?: Map<string, number>;
  thinkingBlocks?: ThinkingItem[];
  isStreaming?: boolean;
  cwd?: string;
}

const EMPTY_THINKING_BLOCKS: ThinkingItem[] = [];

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

function Icon({ name }: { name: ToolKind | "thinking" | "success" | "error" | "running" | "unknown" | "chevron" }) {
  const common = {
    width: 13,
    height: 13,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };

  if (name === "terminal") return <svg {...common}><polyline points="4 7 10 12 4 17" /><line x1="12" y1="17" x2="20" y2="17" /></svg>;
  if (name === "edit") return <svg {...common}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>;
  if (name === "read") return <svg {...common}><path d="M4 19.5V5a2 2 0 0 1 2-2h11.5a1.5 1.5 0 0 1 0 3H6" /><path d="M6 6v15h12" /></svg>;
  if (name === "search") return <svg {...common}><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>;
  if (name === "agent") return <svg {...common}><path d="M12 8V4" /><rect x="5" y="8" width="14" height="11" rx="3" /><path d="M9 13h.01" /><path d="M15 13h.01" /><path d="M10 17h4" /></svg>;
  if (name === "thinking") return <svg {...common}><path d="M9 18h6" /><path d="M10 22h4" /><path d="M8.5 14.5a6 6 0 1 1 7 0c-.8.6-1.5 1.6-1.5 2.5h-4c0-.9-.7-1.9-1.5-2.5Z" /></svg>;
  if (name === "success") return <svg {...common}><polyline points="20 6 9 17 4 12" /></svg>;
  if (name === "error") return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="m15 9-6 6" /><path d="m9 9 6 6" /></svg>;
  if (name === "unknown") return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.8 2.8 0 0 1 5 1.8c0 1.8-2.5 2.1-2.5 3.7" /><path d="M12 18h.01" /></svg>;
  if (name === "chevron") return <svg {...common}><polyline points="8 10 12 14 16 10" /></svg>;
  if (name === "running") {
    return (
      <svg {...common} style={{ animation: "spin 0.8s linear infinite" }}>
        <path d="M21 12a9 9 0 0 1-9 9" />
        <path d="M3 12a9 9 0 0 1 9-9" />
      </svg>
    );
  }
  return <svg {...common}><path d="M12 3v18" /><path d="M3 12h18" /><circle cx="12" cy="12" r="3" /></svg>;
}

function canonicalToolName(name: string): string {
  const parts = name.toLowerCase().split("__").filter(Boolean);
  return parts[parts.length - 1] ?? name.toLowerCase();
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

function getToolMeta(tool: ToolCallContent): ToolMeta {
  const rawName = tool.toolName || "tool";
  const name = canonicalToolName(rawName);
  const input = tool.input ?? {};

  if (["bash", "execute", "run", "shell", "exec_command", "execute_command"].includes(name)) {
    return { label: "Shell", summary: truncate(firstString(input, ["command", "cmd"]) ?? rawName), kind: "terminal" };
  }
  if (["read", "readfile", "read_file"].includes(name)) {
    return { label: "Read", summary: truncate(firstString(input, ["file_path", "path"]) ?? rawName), kind: "read" };
  }
  if (["write", "edit", "write_file", "create_file", "notebook_edit"].includes(name)) {
    const path = firstString(input, ["file_path", "path", "notebook_path", "filename"]);
    return { label: "Edit", summary: truncate(path ? filename(path) : rawName), kind: "edit" };
  }
  if (["search", "grep", "glob", "find", "find_files", "websearch"].includes(name)) {
    return { label: "Search", summary: truncate(firstString(input, ["pattern", "query", "glob"]) ?? rawName), kind: "search" };
  }
  if (["subagent", "agent"].includes(name)) {
    const agent = firstString(input, ["agent", "name", "agentName"]);
    const prompt = firstString(input, ["prompt", "task", "message"]);
    return { label: "Agent", summary: truncate([agent, prompt].filter(Boolean).join(": ") || rawName), kind: "agent" };
  }

  const fallback =
    firstString(input, ["command", "cmd", "path", "file_path", "pattern", "query", "glob", "prompt", "description"]) ??
    compactJson(input) ??
    rawName;
  return { label: truncate(rawName, 60), summary: truncate(fallback, 60), kind: "tool" };
}

function getToolStatus(result: ToolResultMessage | undefined, isStreaming?: boolean): ToolStatus {
  if (result?.isError) return "error";
  if (result) return "success";
  return isStreaming ? "running" : "unknown";
}

function isContextTool(tool: ToolCallContent): boolean {
  return CONTEXT_TOOL_NAMES.has(canonicalToolName(tool.toolName));
}

function groupDisplayItems(items: ProcessItem[], isStreaming?: boolean): DisplayItem[] {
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

function formatDuration(duration?: number): string | null {
  if (duration === undefined) return null;
  if (duration < 60) return `~${duration}s`;
  const mins = Math.floor(duration / 60);
  const secs = duration % 60;
  return `~${mins}m${secs ? ` ${secs}s` : ""}`;
}

function statusColor(status: ToolStatus): string {
  if (status === "success") return "#16a34a";
  if (status === "error") return "#f87171";
  if (status === "running") return "var(--accent)";
  return "var(--text-dim)";
}

function getResultParts(result?: ToolResultMessage) {
  const resultText = result
    ? result.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("\n")
    : null;
  const resultImages = result
    ? result.content.filter((b): b is ImageContent => b.type === "image")
    : [];
  const displayResultText = visibleToolResultText(resultText, resultImages.length > 0);
  const resultIsEmpty = displayResultText === null ? false : (displayResultText.trim() === "(no output)" || displayResultText.trim() === "");
  return { displayResultText, resultImages, resultIsEmpty };
}

export function ProcessPanel({ tools, results, durations, thinkingBlocks = EMPTY_THINKING_BLOCKS, isStreaming, cwd }: ProcessPanelProps) {
  const items = useMemo<ProcessItem[]>(() => {
    const next: ProcessItem[] = [];
    thinkingBlocks.forEach((block, index) => {
      next.push({ type: "thinking", key: `thinking-${index}`, content: block.content, duration: block.duration });
    });
    tools.forEach((tool) => {
      const result = results?.get(tool.toolCallId);
      next.push({
        type: "tool",
        tool,
        result,
        status: getToolStatus(result, isStreaming),
        duration: durations?.get(tool.toolCallId),
        meta: getToolMeta(tool),
      });
    });
    return next;
  }, [durations, isStreaming, results, thinkingBlocks, tools]);

  const displayItems = useMemo(() => groupDisplayItems(items, isStreaming), [isStreaming, items]);
  const toolItems = items.filter((item): item is ToolItem => item.type === "tool");
  const runningTools = toolItems.filter((item) => item.status === "running");
  const hasRunning = runningTools.length > 0;
  const [manuallyExpanded, setManuallyExpanded] = useState<boolean | null>(null);
  const expanded = manuallyExpanded ?? (!!isStreaming || hasRunning);
  const completed = toolItems.filter((item) => item.status === "success").length;
  const failed = toolItems.filter((item) => item.status === "error").length;
  const unknown = toolItems.filter((item) => item.status === "unknown").length;
  const total = toolItems.length + thinkingBlocks.length;
  const runningDescription = runningTools[runningTools.length - 1]?.meta.summary;

  if (total === 0) return null;

  const summaryParts = [
    toolItems.length > 0 ? `${toolItems.length} ${toolItems.length === 1 ? "tool" : "tools"}` : null,
    thinkingBlocks.length > 0 ? `${thinkingBlocks.length} ${thinkingBlocks.length === 1 ? "thought" : "thoughts"}` : null,
    runningTools.length > 0 ? `${runningTools.length} running` : null,
    completed > 0 ? `${completed} completed` : null,
    failed > 0 ? `${failed} failed` : null,
    unknown > 0 ? `${unknown} unknown` : null,
  ].filter(Boolean);

  return (
    <div
      style={{
        borderLeft: "2px solid var(--border)",
        paddingLeft: 8,
        minWidth: 0,
      }}
    >
      <button
        onClick={() => setManuallyExpanded((value) => !(value ?? (!!isStreaming || hasRunning)))}
        title={expanded ? "Collapse process" : "Expand process"}
        style={{
          width: "100%",
          minHeight: 30,
          display: "flex",
          alignItems: "center",
          gap: 8,
          border: "1px solid var(--border)",
          borderRadius: 6,
          background: expanded ? "var(--bg-panel)" : "transparent",
          color: "var(--text-muted)",
          padding: "5px 8px",
          cursor: "pointer",
          textAlign: "left",
          minWidth: 0,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            minWidth: 22,
            height: 18,
            borderRadius: 5,
            background: "var(--bg-selected)",
            color: "var(--text-muted)",
            fontSize: 11,
            fontFamily: "var(--font-mono)",
            flexShrink: 0,
          }}
        >
          {total}
        </span>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, fontSize: 12, flex: 1 }}>
          {summaryParts.join(" · ")}
        </span>
        {runningDescription && (
          <span
            className="process-running-text"
            title={runningDescription}
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              maxWidth: 220,
              minWidth: 0,
              fontSize: 11,
              flexShrink: 1,
            }}
          >
            {runningDescription}
          </span>
        )}
        <span
          style={{
            display: "inline-flex",
            color: "var(--text-dim)",
            flexShrink: 0,
            transform: expanded ? "rotate(180deg)" : "none",
            transition: "transform 0.15s",
          }}
        >
          <Icon name="chevron" />
        </span>
      </button>

      {expanded && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 4,
            paddingTop: 6,
          }}
        >
          {displayItems.map((item) => {
            if (item.type === "thinking") return <ThinkingRow key={item.key} item={item} />;
            if (item.type === "contextGroup") return <ContextGroup key={item.key} item={item} cwd={cwd} />;
            return <ToolRow key={item.tool.toolCallId} item={item} cwd={cwd} />;
          })}
        </div>
      )}
    </div>
  );
}

function ThinkingRow({ item }: { item: ThinkingRowItem }) {
  const [expanded, setExpanded] = useState(false);
  const duration = formatDuration(item.duration);
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 6, overflow: "hidden", background: "var(--bg-panel)" }}>
      <button
        onClick={() => setExpanded((value) => !value)}
        style={{
          width: "100%",
          minHeight: 28,
          display: "flex",
          alignItems: "center",
          gap: 7,
          padding: "5px 8px",
          border: "none",
          background: "transparent",
          color: "var(--text-muted)",
          cursor: "pointer",
          textAlign: "left",
          minWidth: 0,
        }}
      >
        <span style={{ display: "inline-flex", color: "var(--text-dim)", flexShrink: 0 }}><Icon name="thinking" /></span>
        <span style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, flex: 1 }}>
          Thinking
        </span>
        {duration && <span style={{ fontSize: 11, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{duration}</span>}
        <span style={{ display: "inline-flex", color: "var(--text-dim)", transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}>
          <Icon name="chevron" />
        </span>
      </button>
      {expanded && (
        <div
          style={{
            padding: "8px 10px",
            borderTop: "1px solid var(--border)",
            color: "var(--text-muted)",
            fontSize: 12,
            lineHeight: 1.6,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {item.content}
        </div>
      )}
    </div>
  );
}

function ContextGroup({ item, cwd }: { item: ContextGroupItem; cwd?: string }) {
  const [expanded, setExpanded] = useState(false);
  const running = item.tools.some((tool) => tool.status === "running");
  const failed = item.tools.some((tool) => tool.status === "error");
  const unknown = item.tools.every((tool) => tool.status === "unknown");
  const label = running ? "Gathering context" : "Gathered context";
  const status: ToolStatus = running ? "running" : failed ? "error" : unknown ? "unknown" : "success";
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 6, overflow: "hidden", background: "var(--bg-panel)" }}>
      <button
        onClick={() => setExpanded((value) => !value)}
        style={{
          width: "100%",
          minHeight: 28,
          display: "flex",
          alignItems: "center",
          gap: 7,
          padding: "5px 8px",
          border: "none",
          background: "transparent",
          color: "var(--text-muted)",
          cursor: "pointer",
          textAlign: "left",
          minWidth: 0,
        }}
      >
        <span style={{ display: "inline-flex", color: statusColor(status), flexShrink: 0 }}><Icon name={status} /></span>
        <span style={{ display: "inline-flex", color: "var(--text-dim)", flexShrink: 0 }}><Icon name="read" /></span>
        <span style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, flex: 1 }}>
          {label} ({item.tools.length})
        </span>
        <span style={{ display: "inline-flex", color: "var(--text-dim)", transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}>
          <Icon name="chevron" />
        </span>
      </button>
      {expanded && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "4px 6px 6px", borderTop: "1px solid var(--border)" }}>
          {item.tools.map((tool) => <ToolRow key={tool.tool.toolCallId} item={tool} cwd={cwd} nested />)}
        </div>
      )}
    </div>
  );
}

function ToolRow({ item, cwd, nested }: { item: ToolItem; cwd?: string; nested?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const inputStr = useMemo(() => JSON.stringify(item.tool.input ?? {}, null, 2), [item.tool.input]);
  const { displayResultText, resultImages, resultIsEmpty } = getResultParts(item.result);
  const inputImagePaths = useMemo(() => extractLocalImagePreviewPaths(inputStr, cwd), [cwd, inputStr]);
  const resultImagePaths = useMemo(() => extractLocalImagePreviewPaths(displayResultText, cwd), [cwd, displayResultText]);
  const duration = formatDuration(item.duration);

  return (
    <div
      style={{
        border: nested ? "1px solid color-mix(in srgb, var(--border) 70%, transparent)" : "1px solid var(--border)",
        borderRadius: 6,
        overflow: "hidden",
        background: nested ? "var(--bg)" : "var(--bg-panel)",
        minWidth: 0,
      }}
    >
      <button
        onClick={() => setExpanded((value) => !value)}
        style={{
          width: "100%",
          minHeight: 28,
          display: "flex",
          alignItems: "center",
          gap: 7,
          padding: "5px 8px",
          border: "none",
          background: "transparent",
          color: "var(--text-muted)",
          cursor: "pointer",
          textAlign: "left",
          minWidth: 0,
        }}
      >
        <span style={{ display: "inline-flex", color: statusColor(item.status), flexShrink: 0 }}><Icon name={item.status} /></span>
        <span style={{ display: "inline-flex", color: "var(--text-dim)", flexShrink: 0 }}><Icon name={item.meta.kind} /></span>
        <span
          title={item.tool.toolName}
          style={{
            color: item.status === "error" ? "#f87171" : "var(--text-muted)",
            fontFamily: "var(--font-mono)",
            fontWeight: 600,
            fontSize: 11,
            maxWidth: 120,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flexShrink: 0,
          }}
        >
          {item.meta.label}
        </span>
        <span
          title={item.meta.summary}
          style={{
            color: "var(--text-dim)",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: 1,
            minWidth: 0,
          }}
        >
          {item.meta.summary}
        </span>
        {duration && <span style={{ fontSize: 11, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{duration}</span>}
        <span style={{ display: "inline-flex", color: "var(--text-dim)", transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}>
          <Icon name="chevron" />
        </span>
      </button>
      {expanded && (
        <>
          <pre
            style={{
              margin: 0,
              padding: "8px 10px",
              color: "var(--text-muted)",
              fontSize: 12,
              lineHeight: 1.5,
              overflow: "auto",
              background: "var(--bg-subtle)",
              borderTop: "1px solid var(--border)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {inputStr}
          </pre>
          {item.result && (
            <ToolResultPreview
              text={displayResultText ?? ""}
              isEmpty={resultIsEmpty}
              isError={item.status === "error"}
              images={resultImages}
              imagePaths={uniqueImagePaths([...resultImagePaths, ...inputImagePaths])}
            />
          )}
          {!item.result && item.status === "unknown" && (
            <div
              style={{
                padding: "8px 10px",
                borderTop: "1px solid var(--border)",
                color: "var(--text-dim)",
                fontSize: 12,
                fontStyle: "italic",
              }}
            >
              Result not available
            </div>
          )}
        </>
      )}
    </div>
  );
}
