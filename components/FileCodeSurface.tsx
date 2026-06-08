"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ThemedToken } from "shiki";
import { CodeBlock, CodeBlockHeader, CodeBlockHeaderAction } from "@/components/CodeBlock";
import { copyText } from "@/lib/clipboard";
import {
  highlightCode,
  getCachedHighlight,
  createRawTokens,
  mapFontStyle,
} from "@/lib/shiki-highlighter";

interface FileCodeSurfaceProps {
  code: string;
  language: string;
  isDark: boolean;
  wrapLines?: boolean;
}

function displayLanguage(language: string): string {
  if (language === "text" || language === "csv" || language === "tsv") return "plaintext";
  return language || "plaintext";
}

const LINE_NUMBER_STYLE: React.CSSProperties = {
  display: "inline-block",
  minWidth: "3em",
  paddingRight: "1em",
  textAlign: "right",
  color: "var(--text-dim)",
  fontStyle: "normal",
  userSelect: "none",
};

export function FileCodeSurface({
  code,
  language,
  isDark,
  wrapLines = false,
}: FileCodeSurfaceProps) {
  const renderedLanguage = displayLanguage(language);
  const lineCount = code.split("\n").length;

  const cachedHighlight = useMemo(
    () => getCachedHighlight(code, renderedLanguage, isDark),
    [code, isDark, renderedLanguage],
  );

  const [highlightedTokens, setHighlightedTokens] = useState<ThemedToken[][] | null>(
    () => cachedHighlight?.tokens ?? null,
  );
  const appliedKeyRef = useRef("");

  const plainTokens = useMemo(() => createRawTokens(code).tokens, [code]);

  useEffect(() => {
    const key = `${code}:${renderedLanguage}:${isDark ? "dark" : "light"}`;
    appliedKeyRef.current = key;
    let cancelled = false;

    if (cachedHighlight) {
      setHighlightedTokens(cachedHighlight.tokens);
      return () => {
        cancelled = true;
      };
    }

    highlightCode(code, renderedLanguage, isDark, (result) => {
      if (!cancelled && appliedKeyRef.current === key) {
        setHighlightedTokens(result.tokens);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [cachedHighlight, code, isDark, renderedLanguage]);

  const tokens = highlightedTokens ?? cachedHighlight?.tokens ?? plainTokens;

  return (
    <CodeBlock
      style={{
        border: "none",
        borderRadius: 0,
        minHeight: "100%",
      }}
    >
      <CodeBlockHeader
        title={`${renderedLanguage} · ${lineCount} lines`}
        actions={
          <CodeBlockHeaderAction
            onClick={() => {
              void copyText(code);
            }}
            ariaLabel="Copy file contents"
            title="Copy file contents"
            label="copy"
          />
        }
        style={{
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg)",
        }}
      />
      <pre
        style={{
          margin: 0,
          padding: "12px 0",
          background: "var(--bg)",
          fontSize: 13,
          lineHeight: 1.6,
          fontFamily: "var(--font-mono)",
          minHeight: "100%",
          overflow: "auto",
          whiteSpace: wrapLines ? "pre-wrap" : "pre",
          wordBreak: wrapLines ? "break-word" : undefined,
        }}
      >
        <code style={{ fontFamily: "var(--font-mono)" }}>
          {tokens.map((line, li) => (
            <span key={li} style={{ display: "block" }}>
              <span style={LINE_NUMBER_STYLE}>{li + 1}</span>
              {line.length === 0
                ? "\n"
                : line.map((token, ti) => {
                    const fontStyle = mapFontStyle(
                      (token as unknown as { fontStyle?: number }).fontStyle,
                    );
                    return (
                      <span
                        key={ti}
                        style={{
                          color: token.color ?? "inherit",
                          ...fontStyle,
                        }}
                      >
                        {token.content}
                      </span>
                    );
                  })}
            </span>
          ))}
        </code>
      </pre>
    </CodeBlock>
  );
}
