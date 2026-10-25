"use client";

/** Last-resort boundary: replaces the root layout, so it must render <html>. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="zh-CN">
      <body style={{ margin: 0, background: "#0b0d10", color: "#e6e6e6", fontFamily: "ui-monospace, monospace" }}>
        <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
          <div style={{ maxWidth: 640 }}>
            <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>AnnoVibe 启动失败</div>
            <div style={{ fontSize: 13, color: "#9aa0a6", lineHeight: 1.7, marginBottom: 16 }}>
              根布局渲染出错。请查看服务端日志；会话文件仍在 ~/.pi/agent/sessions。
            </div>
            <pre style={{ margin: "0 0 16px", padding: 12, border: "1px solid #2a2f36", borderRadius: 8, fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {error.message || String(error)}
              {error.digest ? `\n\ndigest: ${error.digest}` : ""}
            </pre>
            <button
              type="button"
              onClick={reset}
              style={{ padding: "7px 14px", borderRadius: 8, border: "1px solid #2563eb", background: "#2563eb", color: "#fff", fontSize: 13, cursor: "pointer" }}
            >
              重试
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
