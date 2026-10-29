"use client";

import type { CSSProperties } from "react";
import { useState } from "react";
import { CODE_COLLAPSE_LINES, CODE_COLLAPSED_VISIBLE_LINES } from "@/lib/render-limits";

interface CollapsibleCodeBodyProps {
  children: React.ReactNode;
  totalLines: number;
  className?: string;
  collapsedMaxHeight?: number | string;
  expandedMaxHeight?: number | string;
  overlayBackground?: string;
  footerBackground?: string;
  /** Controlled open state; omit to keep the internal toggle. */
  expanded?: boolean;
  onToggle?: () => void;
  /** Render the toggle even when totalLines is within CODE_COLLAPSE_LINES. */
  forceToggle?: boolean;
  /** Replaces "Show all N lines" when the mounted body is not the full text. */
  collapsedLabel?: string;
}

/**
 * Wraps a code body. When totalLines exceeds CODE_COLLAPSE_LINES,
 * only CODE_COLLAPSED_VISIBLE_LINES are shown with a gradient overlay and an
 * "Show all N lines" button. Does not wrap code headers.
 */
export function CollapsibleCodeBody({
  children,
  totalLines,
  className,
  collapsedMaxHeight = `${CODE_COLLAPSED_VISIBLE_LINES * 1.55}rem`,
  expandedMaxHeight,
  overlayBackground = "var(--bg)",
  footerBackground = "var(--bg-panel)",
  expanded: expandedProp,
  onToggle,
  forceToggle = false,
  collapsedLabel,
}: CollapsibleCodeBodyProps) {
  const [internalExpanded, setInternalExpanded] = useState(false);
  const expanded = expandedProp ?? internalExpanded;
  const toggle = onToggle ?? (() => setInternalExpanded((value) => !value));

  if (!forceToggle && totalLines <= CODE_COLLAPSE_LINES) {
    return <>{children}</>;
  }

  const contentStyle: CSSProperties = expanded
    ? {
        maxHeight: expandedMaxHeight,
        overflowY: expandedMaxHeight ? "auto" : "visible",
        overflowX: "hidden",
      }
    : {
        maxHeight: collapsedMaxHeight,
        overflow: "hidden",
      };

  return (
    <div className={className}>
      <div style={{ position: "relative", ...contentStyle }}>
        {children}
        {!expanded && (
          <div
            style={{
              position: "absolute",
              insetInline: 0,
              bottom: 0,
              height: "3.5rem",
              background: `linear-gradient(to top, ${overlayBackground} 0%, transparent 100%)`,
              pointerEvents: "none",
            }}
          />
        )}
      </div>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          width: "100%",
          minHeight: 28,
          padding: "4px 8px",
          justifyContent: "center",
          background: footerBackground,
          border: "none",
          borderTop: "1px solid var(--border)",
          color: "var(--text-dim)",
          cursor: "pointer",
          fontSize: 11,
        }}
      >
        {expanded ? "Collapse" : (collapsedLabel ?? `Show all ${totalLines} lines`)}
      </button>
    </div>
  );
}
