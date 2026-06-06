"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "@/hooks/useTheme";
import {
  highlightCode,
  createRawTokens,
  getCachedHighlight,
  mapFontStyle,
} from "@/lib/shiki-highlighter";
import type { ThemedToken } from "shiki";

interface Props {
  code: string;
  language: string;
  showLineNumbers?: boolean;
  testAsyncDelayMs?: number;
}

/**
 * Shiki-powered code block with async progressive highlighting.
 * Shows plain text immediately, then swaps to highlighted tokens
 * when the async Shiki result arrives (cached per code+lang+theme).
 */
export function ShikiCodeBlock({
  code,
  language,
  showLineNumbers = true,
  testAsyncDelayMs = 0,
}: Props) {
  const { isDark } = useTheme();
  const cachedHighlight = useMemo(
    () => getCachedHighlight(code, language, isDark),
    [code, isDark, language],
  );
  const [highlightedTokens, setHighlightedTokens] = useState<ThemedToken[][] | null>(
    () => cachedHighlight?.tokens ?? null,
  );
  const [highlightSource, setHighlightSource] = useState<"raw" | "cache" | "async">(
    () => (cachedHighlight ? "cache" : "raw"),
  );
  const appliedKeyRef = useRef("");

  const plainTokens = useMemo(() => createRawTokens(code).tokens, [code]);

  useEffect(() => {
    const key = `${code}:${language}:${isDark ? "dark" : "light"}`;
    appliedKeyRef.current = key;
    let cancelled = false;

    if (cachedHighlight) {
      setHighlightedTokens(cachedHighlight.tokens);
      setHighlightSource((prev) => (prev === "async" ? prev : "cache"));
      return () => {
        cancelled = true;
      };
    }

    const cached = highlightCode(code, language, isDark, (result) => {
      if (!cancelled && appliedKeyRef.current === key) {
        const apply = () => {
          if (!cancelled && appliedKeyRef.current === key) {
            setHighlightedTokens(result.tokens);
            setHighlightSource("async");
          }
        };
        if (testAsyncDelayMs > 0) {
          window.setTimeout(apply, testAsyncDelayMs);
        } else {
          apply();
        }
      }
    });

    if (cached) {
      setHighlightedTokens(cached.tokens);
      setHighlightSource("cache");
    } else {
      setHighlightedTokens(null);
      setHighlightSource("raw");
    }

    return () => {
      cancelled = true;
    };
  }, [cachedHighlight, code, isDark, language, testAsyncDelayMs]);

  const tokens = highlightedTokens ?? cachedHighlight?.tokens ?? plainTokens;
  const displaySource = highlightSource === "async"
    ? "async"
    : cachedHighlight
      ? "cache"
      : highlightSource;

  return (
    <pre
      data-highlight-source={displaySource}
      data-highlight-language={language || "text"}
      style={{
        margin: 0,
        padding: "10px 12px",
        fontSize: 12.5,
        lineHeight: 1.6,
        overflow: "auto",
        background: "var(--bg)",
        fontFamily: "var(--font-mono)",
      }}
    >
      <code>
        {tokens.map((line, li) => (
          <span key={li} style={{ display: "block" }}>
            {showLineNumbers && (
              <span
                style={{
                  display: "inline-block",
                  width: "2rem",
                  textAlign: "right",
                  marginRight: "1rem",
                  color: "var(--text-dim)",
                  userSelect: "none",
                  fontFamily: "var(--font-mono)",
                }}
              >
                {li + 1}
              </span>
            )}
            {line.length === 0
              ? "\n"
              : line.map((token, ti) => {
                  const fontStyle = mapFontStyle((token as unknown as { fontStyle?: number }).fontStyle);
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
  );
}
