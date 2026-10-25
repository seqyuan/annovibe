"use client";

import { useEffect } from "react";

/**
 * Route-level error boundary. Without this a render error in the app shell
 * blanks the page, which looks like the server died.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[annovibe] route error:", error);
  }, [error]);

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "var(--bg)",
        color: "var(--text)",
        fontFamily: "var(--font-mono), ui-monospace, monospace",
      }}
    >
      <div style={{ maxWidth: 640, width: "100%" }}>
        <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>页面出错了</div>
        <div style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.7, marginBottom: 16 }}>
          界面渲染中断，会话数据没有丢失。可以重试，或刷新页面。
        </div>
        <pre
          style={{
            margin: "0 0 16px",
            padding: 12,
            borderRadius: 8,
            border: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text-dim)",
            fontSize: 12,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {error.message || String(error)}
          {error.digest ? `\n\ndigest: ${error.digest}` : ""}
        </pre>
        <button
          type="button"
          onClick={reset}
          style={{
            padding: "7px 14px",
            borderRadius: 8,
            border: "1px solid var(--accent)",
            background: "var(--accent)",
            color: "#fff",
            fontSize: 13,
            cursor: "pointer",
          }}
        >
          重试
        </button>
      </div>
    </div>
  );
}
