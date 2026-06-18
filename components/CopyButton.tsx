"use client";

import { useCallback, useEffect, useState } from "react";
import { copyText } from "@/lib/clipboard";

interface CopyButtonProps {
  text: string;
  label?: string;
  title?: string;
  onCopied?: () => void;
  onError?: (error: Error) => void;
}

const COPIED_RESET_MS = 1_500;

export function CopyButton({
  text,
  label = "Copy",
  title,
  onCopied,
  onError,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_RESET_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleClick = useCallback(async () => {
    try {
      await copyText(text);
      setCopied(true);
      onCopied?.();
    } catch (error) {
      onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  }, [onCopied, onError, text]);

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      title={title ?? (copied ? "Copied" : label)}
      style={{
        height: 24,
        padding: "0 8px",
        borderRadius: 6,
        border: "1px solid var(--border)",
        background: "var(--bg-hover)",
        color: copied ? "#22c55e" : "var(--text-muted)",
        fontSize: 10,
        fontWeight: 600,
        cursor: "pointer",
        flexShrink: 0,
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}
