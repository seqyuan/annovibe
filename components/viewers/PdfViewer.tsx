"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { DocumentToolbar } from "./DocumentToolbar";

// Dynamic import for pdfjs-dist to avoid SSR issues with canvas.
// Use the legacy bundle because the modern PDF.js worker requires newer
// browser APIs such as Uint8Array.prototype.toHex().
let pdfjsLib: typeof import("pdfjs-dist") | null = null;

interface Props {
  arrayBuffer: ArrayBuffer;
  fileName?: string;
}

export function PdfViewer({ arrayBuffer, fileName }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(1.0);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const docRef = useRef<unknown>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);

  const renderPage = useCallback(async (pageNum: number) => {
    if (!pdfjsLib || !docRef.current) return;
    const doc = docRef.current as { numPages: number; getPage: (n: number) => Promise<unknown> };
    if (pageNum < 1 || pageNum > doc.numPages) return;

    // Cancel previous render
    if (renderTaskRef.current) {
      renderTaskRef.current.cancel();
      renderTaskRef.current = null;
    }

    try {
      const page = await doc.getPage(pageNum) as {
        getViewport: (opt: { scale: number }) => { width: number; height: number };
        render: (opt: { canvas: HTMLCanvasElement; viewport: { width: number; height: number } }) => { promise: Promise<void> };
      };
      const viewport = page.getViewport({ scale: zoomRef.current * (window.devicePixelRatio || 1) });

      const container = containerRef.current;
      if (!container) return;

      // Find or create canvas
      let canvas = container.querySelector("canvas") as HTMLCanvasElement | null;
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.style.display = "block";
        canvas.style.margin = "0 auto";
        container.innerHTML = "";
        container.appendChild(canvas);
      }

      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${viewport.width / (window.devicePixelRatio || 1)}px`;
      canvas.style.height = `${viewport.height / (window.devicePixelRatio || 1)}px`;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const renderTask = page.render({ canvas, viewport });
      renderTaskRef.current = renderTask as unknown as { cancel: () => void };
      await renderTask.promise;
      renderTaskRef.current = null;
    } catch (err: unknown) {
      if ((err as { name?: string }).name !== "RenderingCancelledException") {
        console.error("PDF render error:", err);
      }
    }
  }, []);

  // Load PDF document once when arrayBuffer changes
  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);

      try {
        if (!pdfjsLib) {
          pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs") as typeof import("pdfjs-dist");
          pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
            "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
            import.meta.url
          ).toString();
        }

        const doc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        if (cancelled) return;
        docRef.current = doc;
        setPageCount(doc.numPages);
        setCurrentPage(1);
        setLoading(false);
      } catch (err: unknown) {
        if (!cancelled) {
          setError(String(err));
          setLoading(false);
        }
      }
    }

    load();
    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
        renderTaskRef.current = null;
      }
    };
  }, [arrayBuffer]);

  // Render first page after load + re-render on page change
  useEffect(() => {
    if (!loading && pageCount > 0) {
      renderPage(currentPage);
    }
  }, [loading, currentPage, pageCount, renderPage]);

  // Re-render on zoom change
  useEffect(() => {
    if (!loading && pageCount > 0) {
      renderPage(currentPage);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <DocumentToolbar
        fileName={fileName}
        pageInfo={pageCount > 0 ? `Page ${currentPage} / ${pageCount}` : undefined}
        zoom={zoom}
        onZoomIn={() => setZoom((z) => Math.min(z + 0.25, 3))}
        onZoomOut={() => setZoom((z) => Math.max(z - 0.25, 0.25))}
        extra={
          pageCount > 1 && (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
                disabled={currentPage <= 1}
                style={{ ...toolbarBtnStyle, opacity: currentPage <= 1 ? 0.4 : 1 }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <polyline points="6 2 3 5 6 8" />
                </svg>
              </button>
              <span style={{ fontSize: 11, color: "var(--text-dim)", minWidth: 28, textAlign: "center" }}>
                {currentPage}/{pageCount}
              </span>
              <button
                onClick={() => setCurrentPage((p) => Math.min(p + 1, pageCount))}
                disabled={currentPage >= pageCount}
                style={{ ...toolbarBtnStyle, opacity: currentPage >= pageCount ? 0.4 : 1 }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <polyline points="4 2 7 5 4 8" />
                </svg>
              </button>
            </div>
          )
        }
      />
      <div
        style={{
          flex: 1,
          overflow: "auto",
          background: "#525659",
          display: "flex",
          justifyContent: "center",
          padding: 16,
        }}
      >
        {loading && (
          <div style={{ color: "#ccc", fontSize: 13, display: "flex", alignItems: "center", gap: 6, alignSelf: "flex-start", marginTop: 40 }}>
            Loading PDF...
          </div>
        )}
        {error && (
          <div style={{ color: "#f87171", fontSize: 13, alignSelf: "flex-start", marginTop: 40 }}>{error}</div>
        )}
        <div ref={containerRef} style={{ visibility: loading ? "hidden" : "visible" }} />
      </div>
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
