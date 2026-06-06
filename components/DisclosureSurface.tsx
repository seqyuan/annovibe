"use client";

import type { CSSProperties, ReactNode } from "react";

interface DisclosureSurfaceProps {
  children: ReactNode;
  style?: CSSProperties;
  kind?: string;
}

interface DisclosureSurfaceBodyProps {
  children: ReactNode;
  style?: CSSProperties;
}

export function DisclosureSurface({
  children,
  style,
  kind,
}: DisclosureSurfaceProps) {
  return (
    <div
      data-disclosure-surface="panel"
      data-disclosure-kind={kind}
      style={{
        border: "1px solid var(--border)",
        borderRadius: 6,
        overflow: "hidden",
        background: "var(--bg-panel)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function DisclosureSurfaceBody({
  children,
  style,
}: DisclosureSurfaceBodyProps) {
  return (
    <div
      data-disclosure-surface="body"
      style={{
        borderTop: "1px solid var(--border)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}
