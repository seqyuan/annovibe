"use client";

import type { CSSProperties, ReactNode } from "react";

interface DisclosureHeaderButtonProps {
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
  title?: string;
  buttonStyle?: CSSProperties;
  chevronColor?: string;
  chevronStyle?: CSSProperties;
}

export function DisclosureHeaderButton({
  expanded,
  onToggle,
  children,
  title,
  buttonStyle,
  chevronColor = "var(--text-dim)",
  chevronStyle,
}: DisclosureHeaderButtonProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      title={title}
      style={buttonStyle}
    >
      {children}
      <span
        style={{
          display: "inline-flex",
          color: chevronColor,
          transform: expanded ? "rotate(180deg)" : "none",
          transition: "transform 0.15s",
          flexShrink: 0,
          ...chevronStyle,
        }}
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="2 3.5 5 6.5 8 3.5" />
        </svg>
      </span>
    </button>
  );
}
