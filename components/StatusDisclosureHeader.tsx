"use client";

import type { CSSProperties, ReactNode } from "react";
import { DisclosureHeaderButton } from "@/components/DisclosureHeaderButton";
import { TextShimmer } from "@/components/Shimmer";
import { ToolStatusBadge, type ToolStatus } from "@/components/ToolStatusBadge";

interface StatusDisclosureHeaderProps {
  expanded: boolean;
  onToggle: () => void;
  status: ToolStatus;
  title: string;
  summary?: string;
  durationLabel?: string | null;
  leading?: ReactNode;
  titleTooltip?: string;
  summaryTooltip?: string;
  buttonStyle?: CSSProperties;
  titleStyle?: CSSProperties;
  summaryStyle?: CSSProperties;
  durationStyle?: CSSProperties;
}

export function StatusDisclosureHeader({
  expanded,
  onToggle,
  status,
  title,
  summary,
  durationLabel,
  leading,
  titleTooltip,
  summaryTooltip,
  buttonStyle,
  titleStyle,
  summaryStyle,
  durationStyle,
}: StatusDisclosureHeaderProps) {
  return (
    <DisclosureHeaderButton
      expanded={expanded}
      onToggle={onToggle}
      buttonStyle={buttonStyle}
    >
      {leading}
      <span
        title={titleTooltip ?? title}
        style={{
          color: "var(--text-muted)",
          fontFamily: "var(--font-mono)",
          fontWeight: 600,
          fontSize: 11,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flexShrink: summary ? 0 : 1,
          minWidth: 0,
          flex: summary ? undefined : 1,
          ...titleStyle,
        }}
      >
        {status === "running" ? <TextShimmer>{title}</TextShimmer> : title}
      </span>
      {summary ? (
        <span
          title={summaryTooltip ?? summary}
          style={{
            color: "var(--text-dim)",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: 1,
            minWidth: 0,
            ...summaryStyle,
          }}
        >
          {status === "running" ? <TextShimmer>{summary}</TextShimmer> : summary}
        </span>
      ) : (
        <span style={{ flex: 1, minWidth: 0 }} />
      )}
      <ToolStatusBadge status={status} />
      {durationLabel ? (
        <span
          style={{
            fontSize: 11,
            color: "var(--text-dim)",
            fontVariantNumeric: "tabular-nums",
            flexShrink: 0,
            ...durationStyle,
          }}
        >
          {durationLabel}
        </span>
      ) : null}
    </DisclosureHeaderButton>
  );
}
