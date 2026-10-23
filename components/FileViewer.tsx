"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import {
  FileStatusBar,
  FileToolbarButton,
  FileViewerBody,
  FileViewerEmptyState,
  FileViewerRoot,
  LiveIndicator,
  formatFileSize,
} from "@/components/FileViewerParts";
import { TextFileViewer } from "@/components/TextFileViewer";
import { encodeFilePathForApi, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import { PdfViewer } from "@/components/viewers/PdfViewer";
import { DocxViewer } from "@/components/viewers/DocxViewer";
import { XlsxViewer } from "@/components/viewers/XlsxViewer";
import { PptxViewer } from "@/components/viewers/PptxViewer";
import { IpynbViewer } from "@/components/viewers/IpynbViewer";
import { FileDownloadButton } from "@/components/FileDownloadButton";
import type { WorkbenchArtifactRecord } from "@/lib/workbench-artifacts";
import type { FileViewerState } from "@/lib/file-viewer-state";

interface Props {
  filePath: string;
  cwd?: string;
  onOpenFile?: (filePath: string, fileName: string) => void;
  scrollToLine?: number | null;
  workbenchSessionId?: string | null;
  onAskAboutArtifact?: (artifact: WorkbenchArtifactRecord) => void;
  onEditArtifact?: (artifact: WorkbenchArtifactRecord) => void;
  viewerState?: FileViewerState;
  onViewerStateChange?: (state: FileViewerState) => void;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac", "weba", "webm"]);
const DOC_EXTS = new Set(["pdf", "docx", "xlsx", "pptx", "doc", "xls", "ppt"]);

function isDocPath(filePath: string): boolean {
  const base = getFileName(filePath);
  const ext = base.toLowerCase().split(".").pop() ?? "";
  return DOC_EXTS.has(ext);
}

function isImagePath(filePath: string): boolean {
  const base = getFileName(filePath);
  const ext = base.toLowerCase().split(".").pop() ?? "";
  return IMAGE_EXTS.has(ext);
}

function isAudioPath(filePath: string): boolean {
  const base = getFileName(filePath);
  const ext = base.toLowerCase().split(".").pop() ?? "";
  return AUDIO_EXTS.has(ext);
}

function isIpynbPath(filePath: string): boolean {
  return getFileName(filePath).toLowerCase().endsWith(".ipynb");
}

function isH5adPath(filePath: string): boolean {
  return getFileName(filePath).toLowerCase().endsWith(".h5ad");
}

function ImageViewer({ filePath, cwd, workbenchSessionId, onAskAboutArtifact, onEditArtifact }: { filePath: string; cwd?: string; workbenchSessionId?: string | null; onAskAboutArtifact?: (artifact: WorkbenchArtifactRecord) => void; onEditArtifact?: (artifact: WorkbenchArtifactRecord) => void }) {
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);
  const [artifact, setArtifact] = useState<WorkbenchArtifactRecord | null>(null);
  const esRef = useRef<EventSource | null>(null);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setNaturalSize(null);
    setError(null);
    setWatching(false);
    setZoom(100);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    const encoded = encodeFilePathForApi(filePath);
    const es = new EventSource(`/api/files/${encoded}?type=watch`);
    esRef.current = es;

    es.addEventListener("connected", () => setWatching(true));
    es.addEventListener("change", (e) => {
      try {
        const d = JSON.parse((e as MessageEvent).data) as { size?: number };
        if (typeof d.size === "number") setSize(d.size);
      } catch { /* ignore */ }
      setBust((b) => b + 1);
    });
    es.addEventListener("error", () => setWatching(false));
    es.onerror = () => setWatching(false);

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [filePath]);

  useEffect(() => {
    if (!workbenchSessionId) {
      setArtifact(null);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({ path: filePath });
    fetch(`/api/sessions/${encodeURIComponent(workbenchSessionId)}/workbench-artifact?${params}`)
      .then((res) => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
      .then((data: { artifact?: WorkbenchArtifactRecord | null }) => {
        if (!cancelled) setArtifact(data.artifact ?? null);
      })
      .catch(() => {
        if (!cancelled) setArtifact(null);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath, workbenchSessionId]);

  const encoded = encodeFilePathForApi(filePath);
  const src = `/api/files/${encoded}?type=read${bust ? `&v=${bust}` : ""}`;

  const formatSizeStr = size != null ? formatFileSize(size) : null;
  const zoomOptions = [25, 50, 75, 100, 125, 150, 200, 300];
  const setClampedZoom = (value: number) => setZoom(Math.max(10, Math.min(500, value)));

  return (
    <FileViewerRoot>
      <FileStatusBar
        pathLabel={getRelativeFilePath(filePath, cwd)}
        title={filePath}
        trailing={(
          <>
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <FileToolbarButton
              onClick={() => setClampedZoom(zoom - 25)}
              title="Zoom out"
              style={{ width: 24, height: 22, fontSize: 13, lineHeight: 1, padding: 0 }}
            >
            -
            </FileToolbarButton>
          <select
            value={zoom}
            onChange={(e) => setClampedZoom(Number(e.target.value))}
            title="Image zoom"
            style={{
              height: 22,
              border: "1px solid var(--border)",
              borderRadius: 5,
              background: "var(--bg-panel)",
              color: "var(--text)",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              outline: "none",
              cursor: "pointer",
            }}
          >
            {zoomOptions.map((value) => (
              <option key={value} value={value}>{value}%</option>
            ))}
          </select>
          <FileToolbarButton
            onClick={() => setClampedZoom(zoom + 25)}
            title="Zoom in"
            style={{ width: 24, height: 22, fontSize: 13, lineHeight: 1, padding: 0 }}
          >
            +
          </FileToolbarButton>
          </div>
            {artifact && (
              <>
                <span title={artifact.provenance.title}>Cell #{artifact.provenance.cellIndex}</span>
                <FileToolbarButton onClick={() => onAskAboutArtifact?.(artifact)} title="Ask about this Workbench artifact">Ask</FileToolbarButton>
                <FileToolbarButton onClick={() => onEditArtifact?.(artifact)} title="Edit this Workbench artifact">Edit</FileToolbarButton>
              </>
            )}
            <span style={{ flexShrink: 0 }}>{ext || "image"}</span>
            {naturalSize && <span>{naturalSize.w} × {naturalSize.h}</span>}
            {formatSizeStr && <span>{formatSizeStr}</span>}
            <FileDownloadButton filePath={filePath} />
            <LiveIndicator watching={watching} />
          </>
        )}
      />
      <FileViewerBody
        style={{
          background: "var(--bg-panel)",
          WebkitOverflowScrolling: "touch",
          overscrollBehavior: "contain",
          backgroundImage:
            "linear-gradient(45deg, var(--bg) 25%, transparent 25%), linear-gradient(-45deg, var(--bg) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg) 75%), linear-gradient(-45deg, transparent 75%, var(--bg) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
        }}
      >
        {error ? (
          <FileViewerEmptyState tone="error" style={{ minWidth: "100%", minHeight: "100%" }}>{error}</FileViewerEmptyState>
        ) : (
          <div
            style={{
              minWidth: "100%",
              minHeight: "100%",
              width: "max-content",
              height: "max-content",
              boxSizing: "border-box",
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "flex-start",
              padding: 16,
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={filePath}
              onLoad={(e) => {
                const img = e.currentTarget;
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
              }}
              onError={() => setError("Failed to load image")}
              style={{
                width: naturalSize ? Math.max(1, Math.round(naturalSize.w * zoom / 100)) : "auto",
                height: naturalSize ? Math.max(1, Math.round(naturalSize.h * zoom / 100)) : "auto",
                maxWidth: "none",
                maxHeight: "none",
                objectFit: "contain",
                boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
              }}
            />
          </div>
        )}
      </FileViewerBody>
    </FileViewerRoot>
  );
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const totalSeconds = Math.round(seconds);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function AudioViewer({ filePath, cwd }: { filePath: string; cwd?: string }) {
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    const encoded = encodeFilePathForApi(filePath);
    const es = new EventSource(`/api/files/${encoded}?type=watch`);
    esRef.current = es;

    es.addEventListener("connected", () => setWatching(true));
    es.addEventListener("change", (e) => {
      try {
        const d = JSON.parse((e as MessageEvent).data) as { size?: number };
        if (typeof d.size === "number") setSize(d.size);
      } catch { /* ignore */ }
      setDuration(null);
      setError(null);
      setBust((b) => b + 1);
    });
    es.addEventListener("error", () => setWatching(false));
    es.onerror = () => setWatching(false);

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [filePath]);

  const encoded = encodeFilePathForApi(filePath);
  const src = `/api/files/${encoded}?type=read${bust ? `&v=${bust}` : ""}`;

  return (
    <FileViewerRoot>
      <FileStatusBar
        pathLabel={getRelativeFilePath(filePath, cwd)}
        title={filePath}
        trailing={(
          <>
            <span>{ext || "audio"}</span>
            {duration != null && <span>{formatDuration(duration)}</span>}
            {size != null && <span>{formatFileSize(size)}</span>}
            <FileDownloadButton filePath={filePath} />
            <LiveIndicator watching={watching} />
          </>
        )}
      />
      <FileViewerBody
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
        }}
      >
        <div style={{ width: "min(680px, 100%)" }}>
          {error && (
            <div style={{ color: "#f87171", fontSize: 13, marginBottom: 12, textAlign: "center" }}>
              {error}
            </div>
          )}
          <audio
            key={src}
            controls
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError("Failed to load audio")}
            style={{ width: "100%" }}
          />
        </div>
      </FileViewerBody>
    </FileViewerRoot>
  );
}

export function FileViewer({ filePath, cwd, onOpenFile, scrollToLine, workbenchSessionId, onAskAboutArtifact, onEditArtifact, viewerState, onViewerStateChange }: Props) {
  if (isH5adPath(filePath)) {
    return <BinaryDatasetViewer filePath={filePath} cwd={cwd} />;
  }
  if (isIpynbPath(filePath)) {
    return <IpynbViewer filePath={filePath} cwd={cwd} />;
  }
  if (isImagePath(filePath)) {
    return <ImageViewer filePath={filePath} cwd={cwd} workbenchSessionId={workbenchSessionId} onAskAboutArtifact={onAskAboutArtifact} onEditArtifact={onEditArtifact} />;
  }
  if (isAudioPath(filePath)) {
    return <AudioViewer filePath={filePath} cwd={cwd} />;
  }
  if (isDocPath(filePath)) {
    return <DocumentFileViewer filePath={filePath} cwd={cwd} />;
  }
  return (
    <TextFileViewer
      filePath={filePath}
      cwd={cwd}
      onOpenFile={onOpenFile}
      scrollToLine={scrollToLine}
      viewerState={viewerState}
      onViewerStateChange={onViewerStateChange}
    />
  );
}

function BinaryDatasetViewer({ filePath, cwd }: { filePath: string; cwd?: string }) {
  return (
    <FileViewerRoot style={{ background: "var(--bg)" }}>
      <FileStatusBar
        pathLabel={getRelativeFilePath(filePath, cwd)}
        title={filePath}
        style={{
          padding: "9px 12px",
          fontSize: 12,
          color: "var(--text-muted)",
        }}
      />
      <FileViewerEmptyState>
        H5AD is a binary dataset. Use @explore from the file tree to open the interactive explorer.
      </FileViewerEmptyState>
    </FileViewerRoot>
  );
}

function getDocType(filePath: string): "pdf" | "docx" | "xlsx" | "pptx" | "other" {
  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf") return "pdf";
  if (ext === "docx" || ext === "doc") return "docx";
  if (ext === "xlsx" || ext === "xls") return "xlsx";
  if (ext === "pptx" || ext === "ppt") return "pptx";
  return "other";
}

function DocumentFileViewer({ filePath, cwd }: { filePath: string; cwd?: string }) {
  const [arrayBuffer, setArrayBuffer] = useState<ArrayBuffer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const bustRef = useRef(0);

  const docType = getDocType(filePath);
  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  const loadDocument = useCallback(async (filePath: string) => {
    try {
      const encoded = encodeFilePathForApi(filePath);
      const bust = bustRef.current ? `&v=${bustRef.current}` : "";
      const resp = await fetch(`/api/files/${encoded}?type=read${bust}`);
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({ error: String(resp.status) }));
        setError((body as { error?: string }).error ?? `HTTP ${resp.status}`);
        return;
      }
      const buf = await resp.arrayBuffer();
      setArrayBuffer(buf);
      setError(null);
    } catch (err: unknown) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setArrayBuffer(null);
    bustRef.current = 0;

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    loadDocument(filePath).finally(() => setLoading(false));

    const encoded = encodeFilePathForApi(filePath);
    const es = new EventSource(`/api/files/${encoded}?type=watch`);
    esRef.current = es;

    es.addEventListener("connected", () => {});
    es.addEventListener("change", () => {
      bustRef.current += 1;
      loadDocument(filePath);
    });
    es.addEventListener("error", () => {});
    es.onerror = () => {};

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [filePath, loadDocument]);

  if (loading && !arrayBuffer) {
    return (
      <FileViewerEmptyState>Loading...</FileViewerEmptyState>
    );
  }

  if (error && !arrayBuffer) {
    return (
      <FileViewerEmptyState tone="error">{error}</FileViewerEmptyState>
    );
  }

  if (!arrayBuffer) return null;

  const fileName = getRelativeFilePath(filePath, cwd);

  const downloadButton = <FileDownloadButton filePath={filePath} />;

  // Wrap with status bar
  return (
    <FileViewerRoot>
      {docType === "pdf" && <PdfViewer arrayBuffer={arrayBuffer} fileName={fileName} toolbarExtra={downloadButton} />}
      {docType === "docx" && <DocxViewer arrayBuffer={arrayBuffer} fileName={fileName} toolbarExtra={downloadButton} />}
      {docType === "xlsx" && <XlsxViewer arrayBuffer={arrayBuffer} fileName={fileName} toolbarExtra={downloadButton} />}
      {docType === "pptx" && <PptxViewer arrayBuffer={arrayBuffer} fileName={fileName} toolbarExtra={downloadButton} />}
      {docType === "other" && (
        <FileViewerEmptyState>
          Unsupported document format: .{ext}
        </FileViewerEmptyState>
      )}
    </FileViewerRoot>
  );
}
