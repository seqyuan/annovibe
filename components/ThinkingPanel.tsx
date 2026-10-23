"use client";

import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import { DisclosureSurface, DisclosureSurfaceBody } from "@/components/DisclosureSurface";
import { DisclosureHeaderButton } from "@/components/DisclosureHeaderButton";
import { TextShimmer } from "@/components/Shimmer";

export interface ThinkingTriggerProps {
  expanded: boolean;
  onToggle: () => void;
  durationLabel?: string | null;
  isStreaming?: boolean;
  leading?: ReactNode;
  label?: string;
  buttonStyle?: CSSProperties;
  labelStyle?: CSSProperties;
  durationStyle?: CSSProperties;
}

export interface ThinkingContentProps {
  content: string;
  contentStyle?: CSSProperties;
}

export interface ThinkingProps extends Omit<ThinkingTriggerProps, "expanded" | "onToggle">, ThinkingContentProps {
  containerStyle?: CSSProperties;
  /** Payload was omitted from the initial history load. */
  deferred?: boolean;
  blockIndex?: number;
  entryId?: string;
  sessionId?: string;
}

export function ThinkingTrigger({
  expanded,
  onToggle,
  durationLabel,
  isStreaming = false,
  leading,
  label = "Thinking",
  buttonStyle,
  labelStyle,
  durationStyle,
}: ThinkingTriggerProps) {
  return (
    <DisclosureHeaderButton
      expanded={expanded}
      onToggle={onToggle}
      buttonStyle={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: 7,
        minWidth: 0,
        textAlign: "left",
        cursor: "pointer",
        border: "none",
        background: "transparent",
        color: "var(--text-muted)",
        ...buttonStyle,
      }}
    >
      {leading}
      <span
        style={{
          fontSize: 12,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          minWidth: 0,
          flex: 1,
          ...labelStyle,
        }}
      >
        {isStreaming ? <TextShimmer>{label}</TextShimmer> : label}
      </span>
      {durationLabel && (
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
      )}
    </DisclosureHeaderButton>
  );
}

export function ThinkingContent({
  content,
  contentStyle,
}: ThinkingContentProps) {
  return (
    <DisclosureSurfaceBody
      style={{
        color: "var(--text-muted)",
        fontSize: 12,
        lineHeight: 1.6,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        ...contentStyle,
      }}
    >
      <div style={{ padding: "8px 10px" }}>{content}</div>
    </DisclosureSurfaceBody>
  );
}

export function Thinking({
  content,
  durationLabel,
  isStreaming = false,
  leading,
  label = "Thinking",
  containerStyle,
  buttonStyle,
  labelStyle,
  durationStyle,
  contentStyle,
  deferred = false,
  blockIndex,
  entryId,
  sessionId,
}: ThinkingProps) {
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const needsLoad = deferred && content.trim() === "" && loaded === null;

  const handleToggle = async () => {
    const next = !expanded;
    setExpanded(next);
    if (!next || !needsLoad || loading) return;

    if (!sessionId || !entryId || blockIndex === undefined) {
      setLoadError("Thinking is unavailable");
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams({
        kind: "thinking",
        entryId,
        blockIndex: String(blockIndex),
      });
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}/media?${params.toString()}`,
        { cache: "no-store" },
      );
      const data = await res.json() as { thinking?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setLoaded(data.thinking ?? "");
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const displayContent = loaded ?? content;

  return (
    <DisclosureSurface kind="thinking" style={containerStyle}>
      <ThinkingTrigger
        expanded={expanded}
        onToggle={handleToggle}
        durationLabel={durationLabel}
        isStreaming={isStreaming}
        leading={leading}
        label={label}
        buttonStyle={buttonStyle}
        labelStyle={labelStyle}
        durationStyle={durationStyle}
      />
      {expanded && (
        <ThinkingContent
          content={loading ? "Loading thinking…" : (loadError ?? displayContent)}
          contentStyle={contentStyle}
        />
      )}
    </DisclosureSurface>
  );
}

export const ThinkingPanel = Thinking;
