"use client";

import type { CSSProperties, ReactNode } from "react";

interface DocumentCanvasStageProps {
  children: ReactNode;
  style?: CSSProperties;
}

interface DocumentCanvasCardProps {
  children: ReactNode;
  style?: CSSProperties;
}

interface DocumentCanvasHeaderProps {
  children: ReactNode;
  style?: CSSProperties;
}

interface DocumentCanvasBodyProps {
  children: ReactNode;
  style?: CSSProperties;
}

export function DocumentCanvasStage({
  children,
  style,
}: DocumentCanvasStageProps) {
  return (
    <div
      data-document-surface="canvas-stage"
      style={{
        width: "100%",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function DocumentCanvasCard({
  children,
  style,
}: DocumentCanvasCardProps) {
  return (
    <div
      data-document-surface="canvas-card"
      style={{
        background: "#fff",
        border: "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: "0 2px 8px rgba(0,0,0,0.08)",
        overflow: "hidden",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function DocumentCanvasHeader({
  children,
  style,
}: DocumentCanvasHeaderProps) {
  return (
    <div
      data-document-surface="canvas-header"
      style={{
        padding: "8px 16px",
        background: "var(--bg)",
        borderBottom: "1px solid var(--border)",
        fontSize: 11,
        color: "var(--text-dim)",
        fontFamily: "var(--font-mono)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function DocumentCanvasBody({
  children,
  style,
}: DocumentCanvasBodyProps) {
  return (
    <div
      data-document-surface="canvas-body"
      style={{
        padding: "24px 32px 40px",
        ...style,
      }}
    >
      {children}
    </div>
  );
}
