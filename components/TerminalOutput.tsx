"use client";

import Ansi from "ansi-to-react";
import { hasAnsi } from "@/lib/ansi-detector";
import { CodeBlockContent } from "@/components/CodeBlock";

interface TerminalOutputProps {
  text: string;
  maxHeight?: number;
  collapsible?: boolean;
  textColor?: string;
  background?: string;
  empty?: boolean;
}

/**
 * Renders terminal output. Detects ANSI escape codes automatically —
 * if present it renders through ansi-to-react, otherwise falls back
 * to a plain <pre>. Supports optional collapsible wrapping for long output.
 */
export function TerminalOutput({
  text,
  maxHeight = 400,
  collapsible = true,
  textColor = "var(--text-muted)",
  background = "var(--bg)",
  empty = false,
}: TerminalOutputProps) {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const hasAnsiCodes = hasAnsi(text);

  const body = hasAnsiCodes ? (
    <div
      style={{
        fontFamily: "var(--font-mono)",
        fontSize: 12,
        lineHeight: 1.55,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        overflowX: "auto",
        padding: "8px 10px",
        maxHeight: collapsible ? undefined : maxHeight,
        overflowY: collapsible ? undefined : "auto",
        background,
        color: textColor,
        opacity: empty ? 0.6 : 1,
        fontStyle: empty ? "italic" : "normal",
      }}
    >
      <Ansi>{text}</Ansi>
    </div>
  ) : (
    <pre
      style={{
        margin: 0,
        padding: "8px 10px",
        fontSize: 12,
        lineHeight: 1.5,
        overflowX: "auto",
        maxHeight: collapsible ? undefined : maxHeight,
        overflowY: collapsible ? undefined : "auto",
        background,
        whiteSpace: "pre-wrap",
        wordBreak: "break-all",
        fontFamily: "var(--font-mono)",
        opacity: empty ? 0.6 : 1,
        fontStyle: empty ? "italic" : "normal",
        color: textColor,
      }}
    >
      {normalized}
    </pre>
  );

  if (!collapsible || lines.length <= 20) {
    return <>{body}</>;
  }

  return (
    <CodeBlockContent
      totalLines={lines.length}
      expandedMaxHeight={maxHeight}
      overlayBackground={background}
      footerBackground={background}
    >
      {body}
    </CodeBlockContent>
  );
}
