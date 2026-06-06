"use client";

import type { CSSProperties, ReactNode } from "react";
import {
  FileViewerBody,
  FileViewerEmptyState,
  FileViewerRoot,
} from "@/components/FileViewerParts";
import { DocumentToolbar } from "./DocumentToolbar";

interface DocumentSurfaceProps {
  fileName?: string;
  pageInfo?: string;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  zoom?: number;
  extra?: ReactNode;
  bodyStyle?: CSSProperties;
  loading?: boolean;
  loadingLabel?: string;
  error?: string | null;
  children?: ReactNode;
}

export function DocumentSurface({
  fileName,
  pageInfo,
  onZoomIn,
  onZoomOut,
  zoom,
  extra,
  bodyStyle,
  loading = false,
  loadingLabel = "Loading document...",
  error = null,
  children,
}: DocumentSurfaceProps) {
  return (
    <FileViewerRoot>
      <DocumentToolbar
        fileName={fileName}
        pageInfo={pageInfo}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        zoom={zoom}
        extra={extra}
      />
      <FileViewerBody style={bodyStyle}>
        {loading ? (
          <FileViewerEmptyState>{loadingLabel}</FileViewerEmptyState>
        ) : error ? (
          <FileViewerEmptyState tone="error">{error}</FileViewerEmptyState>
        ) : (
          children
        )}
      </FileViewerBody>
    </FileViewerRoot>
  );
}
