"use client";

import { useMemo, useState } from "react";
import { copyText } from "@/lib/clipboard";
import {
  MARKDOWN_FUSE_EXPANDED_CHARS,
  MARKDOWN_FUSE_PREVIEW_CHARS,
} from "@/lib/render-limits";
import { sliceTail } from "@/lib/text-window";

interface Props {
  content: string;
  className?: string;
  style?: React.CSSProperties;
  /** Streaming: follow the tail so the newest text is visible. */
  followTail?: boolean;
}

/**
 * Plain-text fallback for a single message that is too large for markdown.
 *
 * Deliberately runs nothing else: no `parseShowWidgets`, mermaid, diff, Shiki,
 * image galleries, file autolinks or visual code blocks. A >100k message is a
 * log dump far more often than prose, and those pipelines cost seconds per
 * render on their own. `Copy` still yields the full text.
 */
export function LongContentPlainText({ content, className, style, followTail = false }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const budget = expanded ? MARKDOWN_FUSE_EXPANDED_CHARS : MARKDOWN_FUSE_PREVIEW_CHARS;
  const text = useMemo(
    () => (followTail && !expanded ? sliceTail(content, budget) : content.slice(0, budget)),
    [budget, content, expanded, followTail],
  );
  const hidden = content.length - text.length;

  return (
    <div
      className={className}
      style={{ display: "flex", flexDirection: "column", gap: 6, margin: "4px 0", ...style }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          fontSize: 11,
          color: "var(--text-dim)",
        }}
      >
        <span>
          Large message · {content.length.toLocaleString()} characters · rendered as plain text
        </span>
        <button
          type="button"
          onClick={() => { void copyText(content).then(() => setCopied(true)).catch(() => setCopied(false)); }}
          style={actionStyle}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" onClick={() => setExpanded((value) => !value)} style={actionStyle}>
          {expanded ? "Collapse" : "Show all"}
        </button>
      </div>
      <pre
        style={{
          margin: 0,
          padding: "8px 10px",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: 6,
          color: "var(--text-muted)",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          overflowY: "auto",
          maxHeight: expanded ? 480 : 240,
          fontFamily: "var(--font-mono)",
          fontSize: 12.5,
          lineHeight: 1.5,
        }}
      >
        {text}
      </pre>
      {hidden > 0 && (
        <div style={{ fontSize: 11, color: "var(--text-dim)" }}>
          … ({hidden.toLocaleString()} more characters)
        </div>
      )}
    </div>
  );
}

const actionStyle: React.CSSProperties = {
  padding: "2px 8px",
  fontSize: 11,
  color: "var(--text-muted)",
  background: "var(--bg-panel)",
  border: "1px solid var(--border)",
  borderRadius: 5,
  cursor: "pointer",
};
