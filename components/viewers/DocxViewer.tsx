"use client";

import { useEffect, useRef, useState } from "react";
import { DocumentToolbar } from "./DocumentToolbar";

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
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <DocumentToolbar fileName={fileName} />
      <div
        style={{
          flex: 1,
          overflow: "auto",
          background: "#e8e8e8",
          padding: "24px 0",
        }}
      >
        {loading && (
          <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "40px 16px", textAlign: "center" }}>
            Loading document...
          </div>
        )}
        {error && (
          <div style={{ color: "#f87171", fontSize: 13, padding: "40px 16px", textAlign: "center" }}>{error}</div>
        )}
        <div
          ref={containerRef}
          style={{
            maxWidth: 816,
            margin: "0 auto",
            background: "#fff",
            boxShadow: "0 1px 4px rgba(0,0,0,0.12)",
            minHeight: 100,
            visibility: loading ? "hidden" : "visible",
          }}
          className="docx-preview-container"
        />
      </div>
    </div>
  );
}
