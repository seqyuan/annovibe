"use client";

import type { CSSProperties, ReactNode } from "react";
import { CollapsibleCodeBody } from "@/components/CollapsibleCodeBody";

export interface CodeBlockProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export interface CodeBlockHeaderProps {
  title: ReactNode;
  actions?: ReactNode;
  style?: CSSProperties;
}

export interface CodeBlockContentProps {
  children: ReactNode;
  totalLines: number;
  expandedMaxHeight?: number | string;
  overlayBackground?: string;
  footerBackground?: string;
  /** Controlled open state; omit to let CollapsibleCodeBody own it. */
  expanded?: boolean;
  onToggle?: () => void;
  /** Render the toggle even when totalLines is within CODE_COLLAPSE_LINES. */
  forceToggle?: boolean;
  /** Replaces "Show all N lines" when the mounted body is not the full text. */
  collapsedLabel?: string;
}

export interface CodeBlockHeaderActionProps {
  onClick: () => void;
  label: string;
  activeLabel?: string;
  active?: boolean;
  title?: string;
  ariaLabel?: string;
}

export function CodeBlock({ children, className, style }: CodeBlockProps) {
  return (
    <div
      className={className}
      style={{
        borderRadius: 6,
        overflow: "hidden",
        border: "1px solid var(--border)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function CodeBlockHeader({
  title,
  actions,
  style,
}: CodeBlockHeaderProps) {
  return (
    <div
      style={{
        padding: "3px 10px",
        background: "var(--bg-panel)",
        borderBottom: "1px solid var(--border)",
        fontSize: 11,
        color: "var(--text-dim)",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
        ...style,
      }}
    >
      <span>{title}</span>
      {actions ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export function CodeBlockContent({
  children,
  totalLines,
  expandedMaxHeight,
  overlayBackground,
  footerBackground,
  expanded,
  onToggle,
  forceToggle,
  collapsedLabel,
}: CodeBlockContentProps) {
  return (
    <CollapsibleCodeBody
      totalLines={totalLines}
      expandedMaxHeight={expandedMaxHeight}
      overlayBackground={overlayBackground}
      footerBackground={footerBackground}
      expanded={expanded}
      onToggle={onToggle}
      forceToggle={forceToggle}
      collapsedLabel={collapsedLabel}
    >
      {children}
    </CollapsibleCodeBody>
  );
}

export function CodeBlockHeaderAction({
  onClick,
  label,
  activeLabel,
  active = false,
  title,
  ariaLabel,
}: CodeBlockHeaderActionProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={ariaLabel}
      style={{
        background: "none",
        border: "none",
        color: "var(--text-muted)",
        cursor: "pointer",
        fontSize: 11,
      }}
    >
      {active && activeLabel ? activeLabel : label}
    </button>
  );
}
