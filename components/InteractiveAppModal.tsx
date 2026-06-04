"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getFileName, getRelativeFilePath } from "@/lib/file-paths";

interface Props {
  appType: "stexp" | "h5adexp";
  filePath: string | null;
  cwd: string | null;
  sessionId?: string | null;
  onClose: () => void;
}

interface InteractiveAppInfo {
  id: string;
  appType: string;
  title: string;
  filePath: string;
  cwd: string;
  sessionId: string | null;
  pid: number | null;
  status: "starting" | "running" | "stopped" | "error";
  url: string;
  directUrl?: string;
  logs: string[];
  error?: string;
}

function statusColor(status: InteractiveAppInfo["status"] | "idle"): string {
  if (status === "running") return "#22c55e";
  if (status === "starting") return "rgba(234,179,8,0.95)";
  if (status === "error") return "#ef4444";
  return "var(--text-dim)";
}

function defaultTitle(appType: Props["appType"]): string {
  return appType === "h5adexp" ? "H5AD Exp" : "stexp";
}

export function InteractiveAppModal({ appType, filePath, cwd, sessionId, onClose }: Props) {
  const [app, setApp] = useState<InteractiveAppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [frameKey, setFrameKey] = useState(0);

  const open = !!filePath;
  const title = filePath ? getFileName(filePath) : "";
  const relativePath = filePath && cwd ? getRelativeFilePath(filePath, cwd) : filePath ?? "";
  const status = app?.status ?? "idle";

  const start = useCallback(async () => {
    if (!filePath || !cwd || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/apps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start",
          appType,
          filePath,
          cwd,
          sessionId,
        }),
      });
      const data = await res.json() as { app?: InteractiveAppInfo; error?: string };
      if (!res.ok || data.error || !data.app) throw new Error(data.error ?? `HTTP ${res.status}`);
      setApp(data.app);
      setFrameKey((key) => key + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [appType, busy, cwd, filePath, sessionId]);

  useEffect(() => {
    if (!open) return;
    setApp(null);
    setError(null);
    setShowLogs(false);
    void start();
    // start intentionally omitted so opening a new file always triggers once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, filePath]);

  useEffect(() => {
    if (!app?.id || app.status === "stopped" || app.status === "error") return;
    const timer = window.setInterval(() => {
      fetch(`/api/apps?appId=${encodeURIComponent(app.id)}`)
        .then((res) => res.ok ? res.json() : null)
        .then((data: { app?: InteractiveAppInfo } | null) => {
          if (data?.app) setApp(data.app);
        })
        .catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [app?.id, app?.status]);

  const stop = useCallback(async () => {
    if (!app?.id || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/apps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", appId: app.id }),
      });
      const data = await res.json() as { app?: InteractiveAppInfo; error?: string };
      if (!res.ok || data.error || !data.app) throw new Error(data.error ?? `HTTP ${res.status}`);
      setApp(data.app);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [app?.id, busy]);

  const logsText = useMemo(() => app?.logs?.join("\n") ?? "", [app?.logs]);
  const frameSrc = app?.appType === "h5adexp"
    ? app.url
    : app?.directUrl ?? app?.url ?? "";

  const close = useCallback(() => {
    if (app?.appType === "h5adexp" && app.status !== "stopped" && app.status !== "error") {
      void stop();
    }
    onClose();
  }, [app?.appType, app?.status, onClose, stop]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 900,
        background: "rgba(15,23,42,0.42)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 18,
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        style={{
          width: "min(1280px, 96vw)",
          height: "min(880px, 92vh)",
          display: "flex",
          flexDirection: "column",
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: 8,
          boxShadow: "0 18px 60px rgba(0,0,0,0.22)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "10px 12px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            flexShrink: 0,
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>{app?.title ?? defaultTitle(appType)}</span>
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: statusColor(status), flexShrink: 0 }} />
              <span style={{ fontSize: 11, color: statusColor(status), textTransform: "capitalize" }}>{status}</span>
              {app?.pid && <span style={{ fontSize: 11, color: "var(--text-dim)" }}>pid {app.pid}</span>}
            </div>
            <div title={filePath ?? ""} style={{ marginTop: 2, fontSize: 11, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>
              {relativePath || title}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFrameKey((key) => key + 1)}
            disabled={!frameSrc || app?.status === "stopped"}
            style={{ height: 30, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg)", color: "var(--text-muted)", cursor: frameSrc ? "pointer" : "not-allowed", fontSize: 12 }}
          >
            Reload
          </button>
          <button
            type="button"
            onClick={() => setShowLogs((value) => !value)}
            style={{ height: 30, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, background: showLogs ? "var(--bg-selected)" : "var(--bg)", color: showLogs ? "var(--text)" : "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
          >
            Logs
          </button>
          <button
            type="button"
            onClick={() => void stop()}
            disabled={!app || app.status === "stopped" || busy}
            style={{ height: 30, padding: "0 10px", border: "1px solid rgba(239,68,68,0.35)", borderRadius: 6, background: "rgba(239,68,68,0.08)", color: "#ef4444", cursor: !app || app.status === "stopped" || busy ? "not-allowed" : "pointer", fontSize: 12, opacity: !app || app.status === "stopped" || busy ? 0.55 : 1 }}
          >
            Stop
          </button>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            style={{ width: 30, height: 30, border: "none", borderRadius: 6, background: "transparent", color: "var(--text-muted)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            <svg width="13" height="13" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <line x1="2" y1="2" x2="8" y2="8" />
              <line x1="8" y1="2" x2="2" y2="8" />
            </svg>
          </button>
        </div>

        {(error || app?.error) && (
          <div style={{ padding: "8px 12px", borderBottom: "1px solid rgba(248,113,113,0.25)", background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 12 }}>
            {error ?? app?.error}
          </div>
        )}

        <div style={{ flex: 1, minHeight: 0, display: "flex", background: "var(--bg)" }}>
          <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
            {busy && !app?.url ? (
              <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>
                Starting {defaultTitle(appType)}...
              </div>
            ) : frameSrc && app?.status !== "stopped" ? (
              <iframe
                key={`${frameSrc}:${frameKey}`}
                src={frameSrc}
                title={`${app?.title ?? defaultTitle(appType)} - ${title}`}
                style={{ width: "100%", height: "100%", border: "none", display: "block", background: "#fff" }}
              />
            ) : (
              <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, color: "var(--text-muted)", fontSize: 13 }}>
                <div>{defaultTitle(appType)} is stopped.</div>
                <button type="button" onClick={() => void start()} disabled={busy} style={{ height: 32, padding: "0 12px", border: "none", borderRadius: 6, background: "var(--accent)", color: "#fff", cursor: busy ? "not-allowed" : "pointer", fontSize: 12, fontWeight: 650 }}>
                  Start again
                </button>
              </div>
            )}
          </div>
          {showLogs && (
            <div style={{ width: 360, borderLeft: "1px solid var(--border)", background: "var(--bg-panel)", display: "flex", flexDirection: "column", minHeight: 0 }}>
              <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--border)", fontSize: 11, color: "var(--text-muted)", fontWeight: 650 }}>Process Logs</div>
              <pre style={{ flex: 1, margin: 0, padding: 10, overflow: "auto", fontSize: 11, lineHeight: 1.45, color: "var(--text-muted)", fontFamily: "var(--font-mono)", whiteSpace: "pre-wrap" }}>
                {logsText || "No logs yet."}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
