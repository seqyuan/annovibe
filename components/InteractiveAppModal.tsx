"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { getFileName, getRelativeFilePath } from "@/lib/file-paths";
import type { ExternalAppType, SerializedExternalApp } from "@/lib/external-app-types";

interface Props {
  appType: ExternalAppType;
  filePath: string | null;
  cwd: string | null;
  sessionId?: string | null;
  appId?: string | null;
  onClose: () => void;
  onAppChanged?: (app: SerializedExternalApp) => void;
  onOpenTools?: () => void;
}

interface FrameBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  maximized: boolean;
}

function statusColor(status: SerializedExternalApp["status"] | "idle"): string {
  if (status === "running") return "#22c55e";
  if (status === "starting") return "rgba(234,179,8,0.95)";
  if (status === "error") return "#ef4444";
  return "var(--text-dim)";
}

function defaultTitle(appType: ExternalAppType): string {
  return appType === "h5adexp" ? "H5AD Exp" : "stexp";
}

function createInitialBounds(): FrameBounds {
  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 900 : window.innerHeight;
  const compact = viewportWidth < 720 || viewportHeight < 560;
  const margin = compact ? 8 : 34;
  const availableWidth = Math.max(360, viewportWidth - margin * 2);
  const availableHeight = Math.max(320, viewportHeight - margin * 2);

  return {
    left: margin,
    top: margin,
    width: compact ? availableWidth : Math.min(1280, availableWidth),
    height: compact ? availableHeight : Math.min(880, availableHeight),
    maximized: false,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes)) return "-";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}K`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}M`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}G`;
}

function parseAppResponse(data: unknown): SerializedExternalApp | null {
  if (!data || typeof data !== "object" || !("app" in data)) return null;
  const app = (data as { app?: unknown }).app;
  return app && typeof app === "object" && "id" in app ? app as SerializedExternalApp : null;
}

export function InteractiveAppModal({ appType, filePath, cwd, sessionId, appId, onClose, onAppChanged, onOpenTools }: Props) {
  const [app, setApp] = useState<SerializedExternalApp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [bounds, setBounds] = useState<FrameBounds>(() => createInitialBounds());
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; left: number; top: number } | null>(null);
  const resizeRef = useRef<{ pointerId: number; startX: number; startY: number; width: number; height: number } | null>(null);
  const open = !!filePath || !!appId;
  const title = filePath ? getFileName(filePath) : app ? getFileName(app.filePath) : "";
  const relativePath = (filePath && cwd)
    ? getRelativeFilePath(filePath, cwd)
    : app?.filePath && app.cwd
      ? getRelativeFilePath(app.filePath, app.cwd)
      : filePath ?? app?.filePath ?? "";
  const status = app?.status ?? "idle";
  const logsText = useMemo(() => app?.logs?.join("\n") ?? "", [app?.logs]);
  const frameSrc = app?.appType === "h5adexp" ? app.url : app?.directUrl ?? app?.url ?? "";

  const applyApp = useCallback((next: SerializedExternalApp) => {
    setApp(next);
    onAppChanged?.(next);
  }, [onAppChanged]);

  const refreshApp = useCallback(async (id: string) => {
    const res = await fetch(`/api/apps?appId=${encodeURIComponent(id)}`);
    const data = await res.json() as unknown;
    const next = parseAppResponse(data);
    if (!res.ok || !next) {
      const message = data && typeof data === "object" && "error" in data ? String((data as { error?: unknown }).error) : `HTTP ${res.status}`;
      throw new Error(message);
    }
    applyApp(next);
    return next;
  }, [applyApp]);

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
      const data = await res.json() as unknown;
      const next = parseAppResponse(data);
      if (!res.ok || !next) {
        const message = data && typeof data === "object" && "error" in data ? String((data as { error?: unknown }).error) : `HTTP ${res.status}`;
        throw new Error(message);
      }
      applyApp(next);
      setFrameKey((key) => key + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [appType, applyApp, busy, cwd, filePath, sessionId]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setShowLogs(false);

    if (appId) {
      void refreshApp(appId)
        .then(() => setFrameKey((key) => key + 1))
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
      return;
    }

    setApp(null);
    void start();
    // start intentionally omitted so opening a new file triggers exactly once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, appId, filePath]);

  useEffect(() => {
    if (!app?.id || app.status === "stopped" || app.status === "error") return;
    const timer = window.setInterval(() => {
      refreshApp(app.id).catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [app?.id, app?.status, refreshApp]);

  useEffect(() => {
    if (!open) return;
    frameRef.current?.focus({ preventScroll: true });
  }, [open, app?.id]);

  useEffect(() => {
    const handleResize = () => {
      setBounds((current) => {
        if (current.maximized) return current;
        const maxWidth = Math.max(360, window.innerWidth - 16);
        const maxHeight = Math.max(320, window.innerHeight - 16);
        const nextWidth = Math.min(current.width, maxWidth);
        const nextHeight = Math.min(current.height, maxHeight);
        return {
          ...current,
          width: nextWidth,
          height: nextHeight,
          left: clamp(current.left, 8, Math.max(8, window.innerWidth - nextWidth - 8)),
          top: clamp(current.top, 8, Math.max(8, window.innerHeight - nextHeight - 8)),
        };
      });
    };

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const stop = useCallback(async () => {
    if (!app?.id || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/apps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", appId: app.id }),
      });
      const data = await res.json() as unknown;
      const next = parseAppResponse(data);
      if (!res.ok || !next) {
        const message = data && typeof data === "object" && "error" in data ? String((data as { error?: unknown }).error) : `HTTP ${res.status}`;
        throw new Error(message);
      }
      applyApp(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [app?.id, applyApp, busy]);

  const beginDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || bounds.maximized) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: bounds.left,
      top: bounds.top,
    };
    setDragging(true);
  }, [bounds.left, bounds.maximized, bounds.top]);

  const drag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const nextLeft = state.left + event.clientX - state.startX;
    const nextTop = state.top + event.clientY - state.startY;
    setBounds((current) => ({
      ...current,
      left: clamp(nextLeft, 8, Math.max(8, window.innerWidth - 120)),
      top: clamp(nextTop, 8, Math.max(8, window.innerHeight - 48)),
    }));
  }, []);

  const endDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (state?.pointerId === event.pointerId) {
      event.currentTarget.releasePointerCapture(event.pointerId);
      dragRef.current = null;
      setDragging(false);
    }
  }, []);

  const beginResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || bounds.maximized) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: bounds.width,
      height: bounds.height,
    };
    setResizing(true);
  }, [bounds.height, bounds.maximized, bounds.width]);

  const resize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = resizeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const nextWidth = state.width + event.clientX - state.startX;
    const nextHeight = state.height + event.clientY - state.startY;
    setBounds((current) => ({
      ...current,
      width: clamp(nextWidth, 420, Math.max(420, window.innerWidth - current.left - 8)),
      height: clamp(nextHeight, 340, Math.max(340, window.innerHeight - current.top - 8)),
    }));
  }, []);

  const endResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = resizeRef.current;
    if (state?.pointerId === event.pointerId) {
      event.currentTarget.releasePointerCapture(event.pointerId);
      resizeRef.current = null;
      setResizing(false);
    }
  }, []);

  const minimize = useCallback(() => {
    onOpenTools?.();
    onClose();
  }, [onClose, onOpenTools]);

  const toggleMaximized = useCallback(() => {
    setBounds((current) => ({ ...current, maximized: !current.maximized }));
  }, []);

  if (!open) return null;

  const frameStyle: CSSProperties = bounds.maximized
    ? {
        position: "fixed",
        inset: 12,
        zIndex: 900,
      }
    : {
        position: "fixed",
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
        zIndex: 900,
      };

  return (
    <div
      ref={frameRef}
      role="dialog"
      aria-label={`${app?.title ?? defaultTitle(appType)} window`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Escape") minimize();
      }}
      style={{
        ...frameStyle,
        display: "flex",
        flexDirection: "column",
        minWidth: bounds.maximized ? undefined : 420,
        minHeight: bounds.maximized ? undefined : 340,
        background: "var(--bg)",
        border: "1px solid rgba(37,99,235,0.5)",
        borderRadius: 8,
        boxShadow: "0 18px 60px rgba(0,0,0,0.26)",
        overflow: "hidden",
        outline: "none",
      }}
    >
      <div
        onPointerDown={beginDrag}
        onPointerMove={drag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 9px 8px 12px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
          flexShrink: 0,
          userSelect: "none",
          cursor: bounds.maximized ? "default" : dragging ? "grabbing" : "grab",
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {app?.title ?? defaultTitle(appType)}
            </span>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: statusColor(status), flexShrink: 0 }} />
            <span style={{ fontSize: 11, color: statusColor(status), textTransform: "capitalize", flexShrink: 0 }}>{status}</span>
            {app?.pid && <span style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0 }}>pid {app.pid}</span>}
            <span style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0 }}>{formatBytes(app?.rssBytes)}</span>
          </div>
          <div title={filePath ?? app?.filePath ?? ""} style={{ marginTop: 2, fontSize: 11, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>
            {relativePath || title}
          </div>
        </div>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setFrameKey((key) => key + 1)}
          disabled={!frameSrc || app?.status === "stopped"}
          style={toolbarButtonStyle}
          title="Reload"
        >
          Reload
        </button>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setShowLogs((value) => !value)}
          style={{ ...toolbarButtonStyle, background: showLogs ? "var(--bg-selected)" : "var(--bg)", color: showLogs ? "var(--text)" : "var(--text-muted)" }}
          title="Toggle logs"
        >
          Logs
        </button>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={minimize}
          style={toolbarButtonStyle}
          title="Show in Tools"
        >
          Tools
        </button>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => void stop()}
          disabled={!app || app.status === "stopped" || busy}
          style={{
            ...toolbarButtonStyle,
            border: "1px solid rgba(239,68,68,0.35)",
            background: "rgba(239,68,68,0.08)",
            color: "#ef4444",
            opacity: !app || app.status === "stopped" || busy ? 0.55 : 1,
          }}
          title="Stop process"
        >
          Stop
        </button>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={minimize}
          aria-label="Minimize"
          title="Minimize"
          style={windowButtonStyle}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <line x1="4" y1="11" x2="12" y2="11" />
          </svg>
        </button>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={toggleMaximized}
          aria-label={bounds.maximized ? "Restore" : "Maximize"}
          title={bounds.maximized ? "Restore" : "Maximize"}
          style={windowButtonStyle}
        >
          {bounds.maximized ? (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 3.5h6.5V10" />
              <path d="M3.5 6H10v6.5H3.5z" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 4h8v8H4z" />
            </svg>
          )}
        </button>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onClose}
          aria-label="Close window"
          title="Close window"
          style={windowButtonStyle}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <line x1="4" y1="4" x2="12" y2="12" />
            <line x1="12" y1="4" x2="4" y2="12" />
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
              {filePath && cwd && (
                <button type="button" onClick={() => void start()} disabled={busy} style={{ height: 32, padding: "0 12px", border: "none", borderRadius: 6, background: "var(--accent)", color: "#fff", cursor: busy ? "not-allowed" : "pointer", fontSize: 12, fontWeight: 650 }}>
                  Start again
                </button>
              )}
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
      {!bounds.maximized && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize explore window"
          title="Resize"
          onPointerDown={beginResize}
          onPointerMove={resize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          style={{
            position: "absolute",
            right: 0,
            bottom: 0,
            width: 18,
            height: 18,
            cursor: resizing ? "nwse-resize" : "nwse-resize",
            background: "linear-gradient(135deg, transparent 0 48%, rgba(127,127,127,0.22) 48% 52%, transparent 52% 100%)",
          }}
        />
      )}
    </div>
  );
}

const toolbarButtonStyle: CSSProperties = {
  height: 30,
  padding: "0 10px",
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "var(--bg)",
  color: "var(--text-muted)",
  cursor: "pointer",
  fontSize: 12,
  flexShrink: 0,
};

const windowButtonStyle: CSSProperties = {
  width: 30,
  height: 30,
  border: "none",
  borderRadius: 6,
  background: "transparent",
  color: "var(--text-muted)",
  cursor: "pointer",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  padding: 0,
};
