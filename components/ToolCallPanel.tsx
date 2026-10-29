"use client";

import { useMemo, useState } from "react";
import { DisclosureSurface } from "@/components/DisclosureSurface";
import { StatusDisclosureHeader } from "@/components/StatusDisclosureHeader";
import {
  buildToolCallContentModel,
  ToolCallCollapsedPreview,
  ToolCallInput,
  ToolCallOutput,
} from "@/components/ToolCallContent";
import type { ToolStatus } from "@/components/ToolStatusBadge";
import { TOOL_PREVIEW_SCAN_CHARS, TOOL_PREVIEW_SCAN_OVERLAP } from "@/lib/render-limits";
import { summarizeToolInput } from "@/lib/tool-presenter";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";

export interface ToolCallHeaderProps {
  expanded: boolean;
  onToggle: () => void;
  tool: ToolCallContent;
  status: ToolStatus;
  durationLabel?: string | null;
  title?: string;
  summary?: string;
  titleTooltip?: string;
  summaryTooltip?: string;
  leading?: React.ReactNode;
  titleStyle?: React.CSSProperties;
  buttonStyle?: React.CSSProperties;
}

export interface ToolCallProps extends Omit<ToolCallHeaderProps, "expanded" | "onToggle"> {
  result?: ToolResultMessage;
  cwd?: string;
  collapsedPreviewBackground?: string;
  showCollapsedPreview?: boolean;
  showUnavailableWhenMissing?: boolean;
  unavailableLabel?: string;
  showInputBorderTop?: boolean;
  containerStyle?: React.CSSProperties;
  notebookStyle?: boolean;
}

export interface ToolCallBodyProps {
  expanded: boolean;
  model: ReturnType<typeof buildToolCallContentModel>;
  result?: ToolResultMessage;
  collapsedPreviewBackground?: string;
  showCollapsedPreview?: boolean;
  showUnavailableWhenMissing?: boolean;
  unavailableLabel?: string;
  showInputBorderTop?: boolean;
}

export function ToolCallHeader({
  expanded,
  onToggle,
  tool,
  status,
  durationLabel,
  title,
  summary,
  titleTooltip,
  summaryTooltip,
  leading,
  titleStyle,
  buttonStyle,
}: ToolCallHeaderProps) {
  return (
    <StatusDisclosureHeader
      expanded={expanded}
      onToggle={onToggle}
      status={status}
      title={title ?? tool.toolName}
      summary={summary ?? summarizeToolInput(tool.input)}
      durationLabel={durationLabel}
      leading={leading}
      titleTooltip={titleTooltip}
      summaryTooltip={summaryTooltip}
      buttonStyle={buttonStyle}
      titleStyle={titleStyle}
    />
  );
}

export function ToolCallBody({
  expanded,
  model,
  result,
  collapsedPreviewBackground = "transparent",
  showCollapsedPreview = true,
  showUnavailableWhenMissing = false,
  unavailableLabel = "Result not available",
  showInputBorderTop = false,
}: ToolCallBodyProps) {
  if (!expanded) {
    if (!showCollapsedPreview) return null;
    return (
      <ToolCallCollapsedPreview
        model={model}
        background={collapsedPreviewBackground}
      />
    );
  }

  return (
    <>
      <ToolCallInput
        model={model}
        showBorderTop={showInputBorderTop}
      />
      <ToolCallOutput
        model={model}
        result={result}
        showUnavailableWhenMissing={showUnavailableWhenMissing}
        unavailableLabel={unavailableLabel}
      />
    </>
  );
}

function notebookInputText(input: unknown): string {
  if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    for (const key of ["command", "cmd", "script"]) {
      if (typeof record[key] === "string") return record[key] as string;
    }
  }
  if (typeof input === "string") return input;
  return JSON.stringify(input ?? {}, null, 2);
}

export function ToolCall({
  tool,
  result,
  status,
  durationLabel,
  cwd,
  title,
  summary,
  titleTooltip,
  summaryTooltip,
  leading,
  collapsedPreviewBackground = "transparent",
  showCollapsedPreview = true,
  showUnavailableWhenMissing = false,
  unavailableLabel = "Result not available",
  showInputBorderTop = false,
  titleStyle,
  buttonStyle,
  containerStyle,
  notebookStyle = false,
}: ToolCallProps) {
  const [expanded, setExpanded] = useState(false);
  const contentModel = useMemo(
    () => buildToolCallContentModel({
      input: tool.input,
      result,
      cwd,
      // Notebook bash output stays open, so a head-only limit would miss paths
      // at the end of a long log. Expanding a collapsible tool still scans all.
      scanLimit: notebookStyle || !expanded ? TOOL_PREVIEW_SCAN_CHARS : undefined,
      scanTail: notebookStyle,
      scanOverlap: TOOL_PREVIEW_SCAN_OVERLAP,
    }),
    [cwd, expanded, notebookStyle, result, tool.input],
  );

  // Notebook style: inline code-block + output, no collapsible header
  if (notebookStyle) {
    const notebookModel = { ...contentModel, inputText: notebookInputText(tool.input) };
    return (
      <DisclosureSurface
        kind="tool-call"
        style={{
          fontSize: 12,
          minWidth: 0,
          marginTop: 2,
          marginBottom: 6,
          ...containerStyle,
        }}
      >
        {/* Input as code block */}
        <div
          style={{
            padding: "3px 10px",
            background: "var(--bg-panel)",
            borderBottom: "1px solid var(--border)",
            fontSize: 11,
            color: "var(--text-dim)",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <span style={{ fontWeight: 500 }}>{tool.toolName}</span>
          {durationLabel && <span style={{ opacity: 0.6 }}>{durationLabel}</span>}
        </div>
        <ToolCallInput
          model={notebookModel}
          showBorderTop={false}
          inputMaxHeight={260}
          inputBackground="var(--bg)"
        />
        {/* Output directly below */}
        {result && (
          <ToolCallOutput
            model={contentModel}
            result={result}
            showUnavailableWhenMissing={false}
          />
        )}
      </DisclosureSurface>
    );
  }

  // Default collapsible style
  return (
    <DisclosureSurface
      kind="tool-call"
      style={{
        fontSize: 12,
        minWidth: 0,
        ...containerStyle,
      }}
    >
      <ToolCallHeader
        expanded={expanded}
        onToggle={() => setExpanded((value) => !value)}
        tool={tool}
        status={status}
        durationLabel={durationLabel}
        title={title}
        summary={summary}
        titleTooltip={titleTooltip}
        summaryTooltip={summaryTooltip}
        leading={leading}
        titleStyle={titleStyle}
        buttonStyle={buttonStyle}
      />
      <ToolCallBody
        expanded={expanded}
        model={contentModel}
        result={result}
        collapsedPreviewBackground={collapsedPreviewBackground}
        showCollapsedPreview={showCollapsedPreview}
        showUnavailableWhenMissing={showUnavailableWhenMissing}
        unavailableLabel={unavailableLabel}
        showInputBorderTop={showInputBorderTop}
      />
    </DisclosureSurface>
  );
}

export const ToolCallPanel = ToolCall;
