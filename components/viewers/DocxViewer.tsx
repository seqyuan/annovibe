"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  DocumentCanvasCard,
  DocumentCanvasStage,
} from "./DocumentCanvas";
import { DocumentSurface } from "./DocumentSurface";

interface Props {
  arrayBuffer: ArrayBuffer;
  fileName?: string;
  toolbarExtra?: React.ReactNode;
}

function sanitizeDocxHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(href|src|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, _attr, dq, sq, uq) => {
      const value = String(dq ?? sq ?? uq ?? "").trim();
      return /^\s*(javascript|data)\s*:/i.test(value) ? "" : match;
    });
}

function buildDocxPreviewDoc(body: string): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <base target="_blank" />
    <style>
      html, body { margin: 0; padding: 0; background: #e8e8e8; }
      body { font-family: Arial, sans-serif; }
      .docx-host { padding: 24px 0; }
      .docx-host img, .docx-host canvas, .docx-host svg { max-width: 100%; }
    </style>
  </head>
  <body>
    <div class="docx-host">${body}</div>
  </body>
</html>`;
}

export function DocxViewer({ arrayBuffer, fileName, toolbarExtra }: Props) {
  const renderRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [previewHtml, setPreviewHtml] = useState("");
  const previewDoc = useMemo(() => buildDocxPreviewDoc(previewHtml), [previewHtml]);

  useEffect(() => {
    let cancelled = false;

    async function render() {
      setLoading(true);
      setError(null);
      setPreviewHtml("");

      try {
        const { renderAsync } = await import("docx-preview");

        const container = renderRef.current;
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

        if (cancelled) return;
        setPreviewHtml(sanitizeDocxHtml(container.innerHTML));
        container.innerHTML = "";
        setLoading(false);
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
      extra={toolbarExtra}
      error={error}
      bodyStyle={{
        background: "#e8e8e8",
        padding: "24px 0",
      }}
    >
      <div ref={renderRef} style={{ display: "none" }} aria-hidden="true" />
      {!loading && !error && (
        <DocumentCanvasStage>
          <DocumentCanvasCard
            style={{
              width: "100%",
              maxWidth: 816,
              minHeight: 100,
              visibility: loading ? "hidden" : "visible",
              boxShadow: "0 1px 4px rgba(0,0,0,0.12)",
              overflow: "hidden",
            }}
          >
            <iframe
              srcDoc={previewDoc}
              sandbox=""
              title={fileName ? `${fileName} preview` : "DOCX preview"}
              style={{ width: "100%", minHeight: 720, border: "none", background: "transparent" }}
            />
          </DocumentCanvasCard>
        </DocumentCanvasStage>
      )}
    </DocumentSurface>
  );
}
