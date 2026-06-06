"use client";

import { useEffect, useRef, useState } from "react";
import {
  DocumentCanvasCard,
  DocumentCanvasStage,
} from "./DocumentCanvas";
import { DocumentSurface } from "./DocumentSurface";

interface Props {
  arrayBuffer: ArrayBuffer;
  fileName?: string;
}

export function DocxViewer({ arrayBuffer, fileName }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function render() {
      setLoading(true);
      setError(null);

      try {
        const { renderAsync } = await import("docx-preview");

        const container = containerRef.current;
        if (!container || cancelled) return;

        container.innerHTML = "";

        await renderAsync(arrayBuffer, container, undefined, {
          className: "docx-preview",
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          ignoreLastRenderedPageBreak: false,
          experimental: false,
          trimXmlDeclaration: true,
          useBase64URL: false,
          renderChanges: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
        });

        if (!cancelled) setLoading(false);
      } catch (err: unknown) {
        if (!cancelled) {
          console.error("DOCX render error:", err);
          setError(String(err));
          setLoading(false);
        }
      }
    }

    render();
    return () => { cancelled = true; };
  }, [arrayBuffer]);

  return (
    <DocumentSurface
      fileName={fileName}
      loading={loading}
      loadingLabel="Loading document..."
      error={error}
      bodyStyle={{
        background: "#e8e8e8",
        padding: "24px 0",
      }}
    >
      {!loading && !error && (
        <DocumentCanvasStage>
          <DocumentCanvasCard
            style={{
              width: "100%",
              maxWidth: 816,
              minHeight: 100,
              visibility: loading ? "hidden" : "visible",
              boxShadow: "0 1px 4px rgba(0,0,0,0.12)",
            }}
          >
            <div
              ref={containerRef}
              className="docx-preview-container"
            />
          </DocumentCanvasCard>
        </DocumentCanvasStage>
      )}
    </DocumentSurface>
  );
}
