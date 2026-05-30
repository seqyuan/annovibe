"use client";

import React from "react";

interface Props {
  fileName?: string;
  pageInfo?: string;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  zoom?: number;
  extra?: React.ReactNode;
}

export function DocumentToolbar({ fileName, pageInfo, onZoomIn, onZoomOut, zoom, extra }: Props) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "4px 16px",
        borderBottom: "1px solid var(--border)",
        fontSize: 11,
        color: "var(--text-dim)",
        background: "var(--bg)",
        flexShrink: 0,
        minHeight: 32,
      }}
    >
      {fileName && (
        <span style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 300 }} title={fileName}>
          {fileName}
        </span>
      )}
      <span style={{ marginLeft: "auto" }} />
      {pageInfo && <span>{pageInfo}</span>}
      {zoom !== undefined && onZoomOut && onZoomIn && (
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            onClick={onZoomOut}
            title="Zoom out"
            style={toolbarBtnStyle}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <line x1="2" y1="5" x2="8" y2="5" />
            </svg>
          </button>
          <span style={{ minWidth: 36, textAlign: "center", fontVariantNumeric: "tabular-nums" }}>{Math.round(zoom * 100)}%</span>
          <button
            onClick={onZoomIn}
            title="Zoom in"
            style={toolbarBtnStyle}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <line x1="5" y1="2" x2="5" y2="8" />
              <line x1="2" y1="5" x2="8" y2="5" />
            </svg>
          </button>
        </div>
      )}
      {extra}
    </div>
  );
}

const toolbarBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 24,
  height: 24,
  padding: 0,
  background: "none",
  border: "1px solid var(--border)",
  borderRadius: 4,
  color: "var(--text-muted)",
  cursor: "pointer",
};
