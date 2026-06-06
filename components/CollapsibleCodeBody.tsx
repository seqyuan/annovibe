"use client";

import type { CSSProperties } from "react";
import { useState } from "react";

const COLLAPSE_THRESHOLD = 20;
const VISIBLE_LINES = 10;

interface CollapsibleCodeBodyProps {
  children: React.ReactNode;
  totalLines: number;
  className?: string;
  collapsedMaxHeight?: number | string;
  expandedMaxHeight?: number | string;
  overlayBackground?: string;
  footerBackground?: string;
}

/**
 * Wraps a code body. When totalLines exceeds COLLAPSE_THRESHOLD,
 * only VISIBLE_LINES are shown with a gradient overlay and an
 * "Show all N lines" button. Does not wrap code headers.
 */
export function CollapsibleCodeBody({
  children,
  totalLines,
  className,
  collapsedMaxHeight = `${VISIBLE_LINES * 1.55}rem`,
  expandedMaxHeight,
  overlayBackground = "var(--bg)",
  footerBackground = "var(--bg-panel)",
}: CollapsibleCodeBodyProps) {
  const [expanded, setExpanded] = useState(false);

  if (totalLines <= COLLAPSE_THRESHOLD) {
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
        onClick={() => setExpanded((value) => !value)}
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
        {expanded ? "Collapse" : `Show all ${totalLines} lines`}
      </button>
    </div>
  );
}
