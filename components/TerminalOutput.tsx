"use client";

import Ansi from "ansi-to-react";
import { useMemo, useState } from "react";
import { hasAnsi } from "@/lib/ansi-detector";
import { CodeBlockContent } from "@/components/CodeBlock";
import { countLines, sliceHead } from "@/lib/text-window";
import {
  CODE_COLLAPSED_VISIBLE_LINES,
  shouldCollapseTerminal,
  TERMINAL_ANSI_MAX_CHARS,
  TERMINAL_COLLAPSED_CHARS,
  TERMINAL_EXPANDED_CHUNK_CHARS,
  terminalCollapsedLabel,
} from "@/lib/render-limits";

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
 *
 * Only the slice that is actually visible is mounted: a collapsed 2 MB log puts
 * ~10 lines / 8k characters into the DOM instead of every line, and the
 * expanded body grows in `TERMINAL_EXPANDED_CHUNK_CHARS` steps.
 */
export function TerminalOutput({
  text,
  maxHeight = 400,
  collapsible = true,
  textColor = "var(--text-muted)",
  background = "var(--bg)",
  empty = false,
}: TerminalOutputProps) {
  const [expanded, setExpanded] = useState(false);
  const [chunks, setChunks] = useState(1);

  const normalized = useMemo(() => (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text), [text]);
  const lineCount = useMemo(() => countLines(normalized), [normalized]);
  const collapsibleBody = shouldCollapseTerminal(lineCount, normalized.length, collapsible);

  const visibleText = useMemo(() => {
    if (!collapsibleBody) return normalized;
    if (!expanded) return sliceHead(normalized, CODE_COLLAPSED_VISIBLE_LINES, TERMINAL_COLLAPSED_CHARS);
    return normalized.slice(0, chunks * TERMINAL_EXPANDED_CHUNK_CHARS);
  }, [chunks, collapsibleBody, expanded, normalized]);

  // Very large expanded output drops colouring instead of creating 100k spans.
  const useAnsiCodes = hasAnsi(visibleText) && !(expanded && visibleText.length > TERMINAL_ANSI_MAX_CHARS);
  // Slicing can cut an ANSI sequence in half: drop a trailing, incomplete
  // ESC[<params> so the collapsed preview never renders stray characters.
  const ansiText = useMemo(() => visibleText.replace(/\x1B\[[0-9;?]*$/, ""), [visibleText]);

  const body = useAnsiCodes ? (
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
      <Ansi>{ansiText}</Ansi>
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
      {visibleText}
    </pre>
  );

  if (!collapsibleBody) {
    return <>{body}</>;
  }

  const remaining = normalized.length - visibleText.length;

  return (
    <>
      <CodeBlockContent
        totalLines={lineCount}
        expandedMaxHeight={maxHeight}
        overlayBackground={background}
        footerBackground={background}
        expanded={expanded}
        forceToggle
        collapsedLabel={terminalCollapsedLabel(lineCount, normalized.length)}
        onToggle={() => {
          setExpanded((value) => !value);
          setChunks(1);
        }}
      >
        {body}
      </CodeBlockContent>
      {expanded && remaining > 0 && (
        <button
          type="button"
          onClick={() => setChunks((value) => value + 1)}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
            width: "100%",
            minHeight: 28,
            padding: "4px 8px",
            background,
            border: "none",
            borderTop: "1px solid var(--border)",
            color: "var(--text-dim)",
            cursor: "pointer",
            fontSize: 11,
          }}
        >
          Show next {Math.min(remaining, TERMINAL_EXPANDED_CHUNK_CHARS).toLocaleString()} characters
        </button>
      )}
    </>
  );
}
