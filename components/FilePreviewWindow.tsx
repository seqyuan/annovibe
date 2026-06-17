"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { FileViewer } from "./FileViewer";
import { FileViewerErrorBoundary } from "./FileViewerErrorBoundary";

interface Props {
  id: string;
  filePath: string;
  fileName: string;
  cwd?: string;
  active: boolean;
  stackIndex: number;
  zIndex: number;
  onClose: (id: string) => void;
  onFocus: (id: string) => void;
  onOpenFile: (filePath: string, fileName: string) => void;
}

interface FrameBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  maximized: boolean;
}

function createInitialBounds(stackIndex: number): FrameBounds {
  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 900 : window.innerHeight;
  const compact = viewportWidth < 720 || viewportHeight < 560;
  const margin = compact ? 8 : 36;
  const offset = compact ? 0 : (stackIndex % 6) * 28;
  const availableWidth = Math.max(320, viewportWidth - margin * 2 - offset);
  const availableHeight = Math.max(260, viewportHeight - margin * 2 - offset);

  return {
    left: margin + offset,
    top: margin + offset,
    width: compact ? availableWidth : Math.min(1180, availableWidth),
    height: compact ? availableHeight : Math.min(820, availableHeight),
    maximized: false,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function FilePreviewWindow({
  id,
  filePath,
  fileName,
  cwd,
  active,
  stackIndex,
  zIndex,
  onClose,
  onFocus,
  onOpenFile,
}: Props) {
  const [bounds, setBounds] = useState<FrameBounds>(() => createInitialBounds(stackIndex));
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; left: number; top: number } | null>(null);
  const resizeRef = useRef<{ pointerId: number; startX: number; startY: number; width: number; height: number } | null>(null);

  useEffect(() => {
    if (active) frameRef.current?.focus({ preventScroll: true });
  }, [active]);

  useEffect(() => {
    const handleResize = () => {
      setBounds((current) => {
        if (current.maximized) return current;
        const maxWidth = Math.max(320, window.innerWidth - 16);
        const maxHeight = Math.max(260, window.innerHeight - 16);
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

  const beginDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    onFocus(id);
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
  }, [bounds.left, bounds.maximized, bounds.top, id, onFocus]);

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

  const toggleMaximized = useCallback(() => {
    onFocus(id);
    setBounds((current) => ({ ...current, maximized: !current.maximized }));
  }, [id, onFocus]);

  const beginResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    onFocus(id);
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
  }, [bounds.height, bounds.maximized, bounds.width, id, onFocus]);

  const resize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = resizeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const nextWidth = state.width + event.clientX - state.startX;
    const nextHeight = state.height + event.clientY - state.startY;
    setBounds((current) => ({
      ...current,
      width: clamp(nextWidth, 360, Math.max(360, window.innerWidth - current.left - 8)),
      height: clamp(nextHeight, 280, Math.max(280, window.innerHeight - current.top - 8)),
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

  const frameStyle: CSSProperties = bounds.maximized
    ? {
        position: "fixed",
        inset: 12,
        zIndex,
      }
    : {
        position: "fixed",
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
        zIndex,
      };

  return (
    <div
      ref={frameRef}
      role="dialog"
      aria-label={`Preview ${fileName}`}
      tabIndex={-1}
      onPointerDown={() => onFocus(id)}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose(id);
      }}
      style={{
        ...frameStyle,
        display: "flex",
        flexDirection: "column",
        minWidth: bounds.maximized ? undefined : 360,
        minHeight: bounds.maximized ? undefined : 280,
        background: "var(--bg)",
        border: active ? "1px solid rgba(37,99,235,0.55)" : "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: active ? "0 18px 60px rgba(0,0,0,0.26)" : "0 10px 34px rgba(0,0,0,0.20)",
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
          height: 34,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "0 8px 0 12px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
          cursor: bounds.maximized ? "default" : dragging ? "grabbing" : "grab",
          flexShrink: 0,
          userSelect: "none",
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div title={filePath} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12, fontWeight: 650, color: "var(--text)" }}>
            {fileName}
          </div>
        </div>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={toggleMaximized}
          title={bounds.maximized ? "Restore preview" : "Maximize preview"}
          aria-label={bounds.maximized ? "Restore preview" : "Maximize preview"}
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
          onClick={() => onClose(id)}
          title="Close preview"
          aria-label="Close preview"
          style={windowButtonStyle}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <line x1="4" y1="4" x2="12" y2="12" />
            <line x1="12" y1="4" x2="4" y2="12" />
          </svg>
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: "hidden", background: "var(--bg)" }}>
        <FileViewerErrorBoundary filePath={filePath}><FileViewer filePath={filePath} cwd={cwd} onOpenFile={onOpenFile} /></FileViewerErrorBoundary>
      </div>
      {!bounds.maximized && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize preview"
          title="Resize preview"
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
            color: "var(--text-dim)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "flex-end",
            padding: 3,
            background: "linear-gradient(135deg, transparent 0 48%, rgba(127,127,127,0.18) 48% 52%, transparent 52% 100%)",
          }}
        />
      )}
    </div>
  );
}

const windowButtonStyle: CSSProperties = {
  width: 26,
  height: 24,
  padding: 0,
  border: "1px solid transparent",
  borderRadius: 5,
  background: "transparent",
  color: "var(--text-muted)",
  cursor: "pointer",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
};
