"use client";

import type { CSSProperties, ReactNode } from "react";

interface DocumentOutlineProps {
  title?: string;
  children: ReactNode;
  style?: CSSProperties;
}

interface DocumentOutlineGridProps {
  children: ReactNode;
  minItemWidth?: number;
  style?: CSSProperties;
}

interface DocumentOutlineItemProps {
  title: ReactNode;
  summary?: ReactNode;
  active?: boolean;
  onClick?: () => void;
}

export function DocumentOutline({
  title,
  children,
  style,
}: DocumentOutlineProps) {
  return (
    <div
      data-document-surface="outline"
      style={{
        marginTop: 24,
        ...style,
      }}
    >
      {title && (
        <div
          data-document-surface="outline-title"
          style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 8 }}
        >
          {title}
        </div>
      )}
      {children}
    </div>
  );
}

export function DocumentOutlineGrid({
  children,
  minItemWidth = 140,
  style,
}: DocumentOutlineGridProps) {
  return (
    <div
      data-document-surface="outline-grid"
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(auto-fill, minmax(${minItemWidth}px, 1fr))`,
        gap: 8,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function DocumentOutlineItem({
  title,
  summary,
  active = false,
  onClick,
}: DocumentOutlineItemProps) {
  return (
    <button
      data-document-surface="outline-item"
      data-document-active={active ? "true" : "false"}
      onClick={onClick}
      style={{
        padding: "10px 12px",
        background: active ? "var(--bg-selected)" : "var(--bg)",
        border: active ? "2px solid var(--accent)" : "1px solid var(--border)",
        borderRadius: 6,
        cursor: "pointer",
        textAlign: "left",
        fontSize: 11,
        color: "var(--text-muted)",
        transition: "border-color 0.12s, background 0.12s",
      }}
      onMouseEnter={(e) => {
        if (!active) e.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(e) => {
        if (!active) e.currentTarget.style.background = "var(--bg)";
      }}
    >
      <div
        style={{
          fontWeight: 600,
          marginBottom: summary ? 2 : 0,
          color: "var(--text)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {title}
      </div>
      {summary && (
        <div
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {summary}
        </div>
      )}
    </button>
  );
}
