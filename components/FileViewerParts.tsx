"use client";

import type { CSSProperties, ReactNode, Ref, UIEventHandler } from "react";

export interface FileViewerRootProps {
  children: ReactNode;
  style?: CSSProperties;
}

export interface FileViewerBodyProps {
  children: ReactNode;
  style?: CSSProperties;
  bodyRef?: Ref<HTMLDivElement>;
  onScroll?: UIEventHandler<HTMLDivElement>;
}

export interface FileStatusBarProps {
  pathLabel: string;
  title?: string;
  trailing?: ReactNode;
  style?: CSSProperties;
}

export interface LiveIndicatorProps {
  watching: boolean;
}

export interface FileDiffLine {
  type: "unchanged" | "removed" | "added";
  text: string;
  lineNo: number;
}

export interface FileDiffViewProps {
  diff: FileDiffLine[];
  emptyLabel?: string;
}

export interface SegmentedToggleOption {
  key: string;
  label: ReactNode;
  active: boolean;
  onClick: () => void;
}

export interface SegmentedToggleProps {
  options: SegmentedToggleOption[];
}

export interface FileToolbarButtonProps {
  children: ReactNode;
  onClick?: () => void;
  title?: string;
  disabled?: boolean;
  active?: boolean;
  emphasis?: "default" | "primary" | "danger";
  style?: CSSProperties;
}

export interface FileViewerEmptyStateProps {
  children: ReactNode;
  tone?: "muted" | "error";
  style?: CSSProperties;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FileViewerRoot({
  children,
  style,
}: FileViewerRootProps) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        overflow: "hidden",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function FileViewerBody({
  children,
  style,
  bodyRef,
  onScroll,
}: FileViewerBodyProps) {
  return (
    <div
      ref={bodyRef}
      onScroll={onScroll}
      style={{
        flex: 1,
        overflow: "auto",
        background: "var(--bg)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function FileStatusBar({
  pathLabel,
  title,
  trailing,
  style,
}: FileStatusBarProps) {
  return (
    <div
      data-file-viewer-surface="status-bar"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "4px 16px",
        borderBottom: "1px solid var(--border)",
        fontSize: 11,
        color: "var(--text-dim)",
        background: "var(--bg)",
        flexShrink: 0,
        ...style,
      }}
    >
      <span
        style={{
          flex: 1,
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          fontFamily: "var(--font-mono)",
        }}
        title={title ?? pathLabel}
      >
        {pathLabel}
      </span>
      {trailing}
    </div>
  );
}

export function LiveIndicator({ watching }: LiveIndicatorProps) {
  return (
    <span
      title={watching ? "Live sync active" : "Not watching"}
      style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "#4ade80" : "var(--text-dim)" }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: "50%",
          background: watching ? "#4ade80" : "var(--border)",
          display: "inline-block",
          boxShadow: watching ? "0 0 4px #4ade80" : "none",
        }}
      />
      {watching ? "live" : "static"}
    </span>
  );
}

export function FileToolbarButton({
  children,
  onClick,
  title,
  disabled = false,
  active = false,
  emphasis = "default",
  style,
}: FileToolbarButtonProps) {
  const isPrimary = emphasis == "primary";
  const isDanger = emphasis == "danger";

  return (
    <button
      data-file-viewer-surface="toolbar-button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        padding: "2px 10px",
        fontSize: 11,
        cursor: disabled ? "not-allowed" : "pointer",
        background: isPrimary
          ? "var(--accent)"
          : isDanger
            ? "rgba(239,68,68,0.1)"
            : active
              ? "var(--bg-selected)"
              : "var(--bg-hover)",
        color: isPrimary
          ? "#fff"
          : isDanger
            ? "#ef4444"
            : active
              ? "var(--text)"
              : "var(--text-muted)",
        border: `1px solid ${isPrimary ? "var(--accent)" : isDanger ? "rgba(239,68,68,0.3)" : "var(--border)"}`,
        borderRadius: 5,
        fontWeight: active || isPrimary || isDanger ? 600 : 400,
        opacity: disabled ? 0.6 : 1,
        ...style,
      }}
    >
      {children}
    </button>
  );
}

export function FileViewerEmptyState({
  children,
  tone = "muted",
  style,
}: FileViewerEmptyStateProps) {
  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        color: tone === "error" ? "#f87171" : "var(--text-muted)",
        fontSize: 13,
        textAlign: "center",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function FileDiffView({
  diff,
  emptyLabel = "No changes",
}: FileDiffViewProps) {
  const hasChanges = diff.some((line) => line.type !== "unchanged");
  if (!hasChanges) {
    return (
      <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {emptyLabel}
      </div>
    );
  }

  const CONTEXT = 3;
  const changed = new Set(diff.flatMap((line, index) => (line.type !== "unchanged" ? [index] : [])));
  const visible = new Set<number>();
  for (const changedIndex of changed) {
    for (let i = Math.max(0, changedIndex - CONTEXT); i <= Math.min(diff.length - 1, changedIndex + CONTEXT); i++) {
      visible.add(i);
    }
  }

  const segments: Array<{ hidden: true; count: number } | { hidden: false; lines: FileDiffLine[] }> = [];
  let segmentIndex = 0;
  while (segmentIndex < diff.length) {
    if (visible.has(segmentIndex)) {
      const lines: FileDiffLine[] = [];
      while (segmentIndex < diff.length && visible.has(segmentIndex)) {
        lines.push(diff[segmentIndex]);
        segmentIndex++;
      }
      segments.push({ hidden: false, lines });
    } else {
      let count = 0;
      while (segmentIndex < diff.length && !visible.has(segmentIndex)) {
        count++;
        segmentIndex++;
      }
      segments.push({ hidden: true, count });
    }
  }

  const newLineNos: number[] = [];
  let nextLineNumber = 1;
  for (const line of diff) {
    if (line.type === "removed") {
      newLineNos.push(0);
    } else {
      newLineNos.push(nextLineNumber++);
    }
  }

  let diffIndex = 0;

  return (
    <div style={{ fontFamily: "var(--font-mono)", fontSize: 13, lineHeight: 1.6 }}>
      {segments.map((segment, segmentIdx) => {
        if (segment.hidden) {
          const result = (
            <div
              key={segmentIdx}
              style={{
                padding: "2px 16px",
                color: "var(--text-dim)",
                background: "var(--bg-panel)",
                fontSize: 11,
                borderTop: "1px solid var(--border)",
                borderBottom: "1px solid var(--border)",
              }}
            >
              ... {segment.count} unchanged lines ...
            </div>
          );
          diffIndex += segment.count;
          return result;
        }

        const lines = segment.lines.map((line, lineIdx) => {
          const idx = diffIndex + lineIdx;
          const newLineNo = newLineNos[idx];
          const bg =
            line.type === "added"
              ? "rgba(0,200,80,0.12)"
              : line.type === "removed"
                ? "rgba(240,60,60,0.14)"
                : "transparent";
          const prefix = line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
          const prefixColor =
            line.type === "added" ? "#4ade80" : line.type === "removed" ? "#f87171" : "var(--text-dim)";

          return (
            <div
              key={lineIdx}
              style={{
                display: "flex",
                background: bg,
                borderLeft:
                  line.type === "added"
                    ? "3px solid #4ade80"
                    : line.type === "removed"
                      ? "3px solid #f87171"
                      : "3px solid transparent",
              }}
            >
              <span
                style={{
                  minWidth: 44,
                  padding: "0 8px 0 16px",
                  textAlign: "right",
                  color: "var(--text-dim)",
                  userSelect: "none",
                  fontSize: 11,
                  lineHeight: 1.6,
                  borderRight: "1px solid var(--border)",
                  background: "var(--bg-panel)",
                  flexShrink: 0,
                }}
              >
                {line.type === "removed" ? line.lineNo : newLineNo || ""}
              </span>
              <span
                style={{
                  minWidth: 16,
                  padding: "0 6px",
                  color: prefixColor,
                  userSelect: "none",
                  flexShrink: 0,
                  fontWeight: 600,
                }}
              >
                {prefix}
              </span>
              <span
                style={{
                  flex: 1,
                  padding: "0 8px 0 0",
                  whiteSpace: "pre",
                  color: "var(--text)",
                  overflowX: "auto",
                }}
              >
                {line.text || "\u00a0"}
              </span>
            </div>
          );
        });

        diffIndex += segment.lines.length;
        return <div key={segmentIdx}>{lines}</div>;
      })}
    </div>
  );
}

export function SegmentedToggle({ options }: SegmentedToggleProps) {
  return (
    <div
      data-file-viewer-surface="segmented-toggle"
      style={{ display: "flex", borderRadius: 5, overflow: "hidden", border: "1px solid var(--border)" }}
    >
      {options.map((option, index) => (
        <button
          key={option.key}
          onClick={option.onClick}
          style={{
            padding: "2px 8px",
            fontSize: 11,
            border: "none",
            borderLeft: index === 0 ? "none" : "1px solid var(--border)",
            cursor: "pointer",
            background: option.active ? "var(--bg-selected)" : "var(--bg-hover)",
            color: option.active ? "var(--text)" : "var(--text-muted)",
            fontWeight: option.active ? 600 : 400,
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
