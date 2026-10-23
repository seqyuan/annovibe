"use client";

import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { useState } from "react";
import { DisclosureSurface, DisclosureSurfaceBody } from "@/components/DisclosureSurface";
import { Thinking } from "@/components/ThinkingPanel";
import { StatusDisclosureHeader } from "@/components/StatusDisclosureHeader";
import { ToolCall } from "@/components/ToolCallPanel";
import { getToolStatusColor, type ToolStatus } from "@/components/ToolStatusBadge";
import type { ToolKind } from "@/lib/tool-presenter";
import type { ContextGroupItem, ThinkingRowItem, ToolItem } from "@/components/process-panel-types";

export interface ProcessPanelRootProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  style?: CSSProperties;
}

export interface ProcessPanelContentProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  style?: CSSProperties;
}

export function ProcessPanelRoot({
  children,
  style,
  ...props
}: ProcessPanelRootProps) {
  return (
    <div
      {...props}
      style={{
        borderLeft: "2px solid var(--border)",
        paddingLeft: 8,
        minWidth: 0,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function ProcessPanelContent({
  children,
  style,
  ...props
}: ProcessPanelContentProps) {
  return (
    <div
      {...props}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        paddingTop: 6,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function ProcessIcon({ name }: { name: ToolKind | "thinking" | "success" | "error" | "running" | "unknown" | "chevron" }) {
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

export function formatProcessDuration(duration?: number): string | null {
  if (duration === undefined) return null;
  if (duration < 60) return `~${duration}s`;
  const mins = Math.floor(duration / 60);
  const secs = duration % 60;
  return `~${mins}m${secs ? ` ${secs}s` : ""}`;
}

export interface ProcessSummaryHeaderProps {
  expanded: boolean;
  total: number;
  summary: string;
  runningDescription?: string;
  onToggle: () => void;
}

export function ProcessSummaryHeader({
  expanded,
  total,
  summary,
  runningDescription,
  onToggle,
}: ProcessSummaryHeaderProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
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
        {summary}
      </span>
      {runningDescription && (
        <span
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
        <ProcessIcon name="chevron" />
      </span>
    </button>
  );
}

export function ProcessThinkingRow({
  item,
  isStreaming = false,
}: {
  item: ThinkingRowItem;
  isStreaming?: boolean;
}) {
  const duration = formatProcessDuration(item.duration);
  return (
    <Thinking
      content={item.content}
      durationLabel={duration}
      isStreaming={isStreaming}
      deferred={item.deferred}
      blockIndex={item.blockIndex}
      entryId={item.entryId}
      sessionId={item.sessionId}
      leading={<span style={{ display: "inline-flex", color: "var(--text-dim)", flexShrink: 0 }}><ProcessIcon name="thinking" /></span>}
      buttonStyle={{
        minHeight: 28,
        padding: "5px 8px",
      }}
    />
  );
}

export function ProcessContextGroup({ item, cwd }: { item: ContextGroupItem; cwd?: string }) {
  const [expanded, setExpanded] = useState(false);
  const running = item.tools.some((tool) => tool.status === "running");
  const failed = item.tools.some((tool) => tool.status === "error");
  const unknown = item.tools.every((tool) => tool.status === "unknown");
  const label = running ? "Gathering context" : "Gathered context";
  const status: ToolStatus = running ? "running" : failed ? "error" : unknown ? "unknown" : "success";

  return (
    <DisclosureSurface kind="context-group">
      <StatusDisclosureHeader
        expanded={expanded}
        onToggle={() => setExpanded((value) => !value)}
        status={status}
        title={`${label} (${item.tools.length})`}
        leading={(
          <>
            <span style={{ display: "inline-flex", color: getToolStatusColor(status), flexShrink: 0 }}><ProcessIcon name={status} /></span>
            <span style={{ display: "inline-flex", color: "var(--text-dim)", flexShrink: 0 }}><ProcessIcon name="read" /></span>
          </>
        )}
        buttonStyle={{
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
        titleStyle={{
          fontFamily: "inherit",
          fontWeight: 400,
          fontSize: 12,
        }}
      />
      {expanded && (
        <DisclosureSurfaceBody>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "4px 6px 6px" }}>
            {item.tools.map((tool) => <ProcessToolRow key={tool.tool.toolCallId} item={tool} cwd={cwd} nested />)}
          </div>
        </DisclosureSurfaceBody>
      )}
    </DisclosureSurface>
  );
}

export function ProcessToolRow({ item, cwd, nested }: { item: ToolItem; cwd?: string; nested?: boolean }) {
  const duration = formatProcessDuration(item.duration);

  return (
    <ToolCall
      tool={item.tool}
      result={item.result}
      status={item.status}
      durationLabel={duration}
      cwd={cwd}
      title={item.meta.label}
      summary={item.meta.summary}
      titleTooltip={item.tool.toolName}
      summaryTooltip={item.meta.summary}
      leading={(
        <>
          <span style={{ display: "inline-flex", color: getToolStatusColor(item.status), flexShrink: 0 }}><ProcessIcon name={item.status} /></span>
          <span style={{ display: "inline-flex", color: "var(--text-dim)", flexShrink: 0 }}><ProcessIcon name={item.meta.kind} /></span>
        </>
      )}
      showCollapsedPreview={false}
      showUnavailableWhenMissing={item.status === "unknown"}
      showInputBorderTop
      buttonStyle={{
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
      titleStyle={{
        color: item.status === "error" ? "#f87171" : "var(--text-muted)",
        maxWidth: 120,
      }}
      containerStyle={{
        border: nested ? "1px solid color-mix(in srgb, var(--border) 70%, transparent)" : "1px solid var(--border)",
        background: nested ? "var(--bg)" : "var(--bg-panel)",
      }}
    />
  );
}

export const ProcessPanelSummary = ProcessSummaryHeader;
export const ProcessPanelThinking = ProcessThinkingRow;
export const ProcessPanelGroup = ProcessContextGroup;
export const ProcessPanelTool = ProcessToolRow;
