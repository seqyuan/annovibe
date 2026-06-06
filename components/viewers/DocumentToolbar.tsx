"use client";

import React from "react";
import { FileStatusBar, FileToolbarButton } from "@/components/FileViewerParts";

interface Props {
  fileName?: string;
  pageInfo?: string;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  zoom?: number;
  extra?: React.ReactNode;
}

export function DocumentToolbar({ fileName, pageInfo, onZoomIn, onZoomOut, zoom, extra }: Props) {
  const trailing = (
    <>
      {pageInfo && <span>{pageInfo}</span>}
      {zoom !== undefined && onZoomOut && onZoomIn && (
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <FileToolbarButton
            onClick={onZoomOut}
            title="Zoom out"
            style={{ width: 24, height: 24, padding: 0, lineHeight: 1 }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <line x1="2" y1="5" x2="8" y2="5" />
            </svg>
          </FileToolbarButton>
          <span style={{ minWidth: 36, textAlign: "center", fontVariantNumeric: "tabular-nums" }}>{Math.round(zoom * 100)}%</span>
          <FileToolbarButton
            onClick={onZoomIn}
            title="Zoom in"
            style={{ width: 24, height: 24, padding: 0, lineHeight: 1 }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <line x1="5" y1="2" x2="5" y2="8" />
              <line x1="2" y1="5" x2="8" y2="5" />
            </svg>
          </FileToolbarButton>
        </div>
      )}
      {extra}
    </>
  );

  return (
    <FileStatusBar
      pathLabel={fileName ?? "document"}
      title={fileName}
      trailing={trailing}
      style={{ minHeight: 32 }}
    />
  );
}
