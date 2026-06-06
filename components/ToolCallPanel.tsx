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
}: ToolCallProps) {
  const [expanded, setExpanded] = useState(false);
  const contentModel = useMemo(
    () => buildToolCallContentModel({ input: tool.input, result, cwd }),
    [cwd, result, tool.input],
  );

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
