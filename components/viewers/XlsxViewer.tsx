"use client";

import { useEffect, useMemo, useState } from "react";
import { SegmentedToggle } from "@/components/FileViewerParts";
import { DocumentSurface } from "./DocumentSurface";

interface Props {
  arrayBuffer: ArrayBuffer;
  fileName?: string;
  toolbarExtra?: React.ReactNode;
}

interface SheetInfo {
  name: string;
  html: string;
}

const XSS_STRIP_RE = /<(script|style|iframe|object|embed|form|meta|link)([\s\S]*?)>([\s\S]*?)<\/\1>|<(script|style|iframe|object|embed|form|meta|link)([^>]*)\/?>/gi;
const EVENT_ATTR_RE = /\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URL_ATTR_RE = /\s(href|src)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi;

function sanitizeSheetHtml(html: string): string {
  return html
    .replace(XSS_STRIP_RE, "")
    .replace(EVENT_ATTR_RE, "")
    .replace(JS_URL_ATTR_RE, "");
}

function buildSheetPreviewDoc(html: string): string {
  return `<!doctype html><html><head><style>
    body{margin:0;padding:16px;background:white;color:#111827;font:13px system-ui,sans-serif}
    table{border-collapse:collapse;width:100%}
    td,th{border:1px solid #d1d5db;padding:4px 6px;vertical-align:top}
    th{background:#f3f4f6;font-weight:600}
    img{max-width:100%;height:auto}
  </style></head><body><div class="xlsx-preview">${html}</div></body></html>`;
}

export function XlsxViewer({ arrayBuffer, fileName, toolbarExtra }: Props) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sheets, setSheets] = useState<SheetInfo[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const activeSheetDoc = useMemo(() => buildSheetPreviewDoc(sheets[activeSheet]?.html ?? ""), [activeSheet, sheets]);

  useEffect(() => {
    let cancelled = false;

    async function parse() {
      setLoading(true);
      setError(null);

      try {
        const XLSX = await import("@e965/xlsx");
        const workbook = XLSX.read(arrayBuffer, { type: "array" });

        const sheetInfos: SheetInfo[] = workbook.SheetNames.map((name) => {
          const sheet = workbook.Sheets[name];
          const html = sanitizeSheetHtml(XLSX.utils.sheet_to_html(sheet, { editable: false }));
          return { name, html };
        });

        if (!cancelled) {
          setSheets(sheetInfos);
          setActiveSheet(0);
          setLoading(false);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          console.error("XLSX parse error:", err);
          setError(String(err));
          setLoading(false);
        }
      }
    }

    parse();
    return () => { cancelled = true; };
  }, [arrayBuffer]);

  return (
    <DocumentSurface
      fileName={fileName}
      loading={loading}
      loadingLabel="Loading spreadsheet..."
      error={error}
      bodyStyle={{
        background: "var(--bg-panel)",
      }}
      extra={
        <>
          {toolbarExtra}
          {sheets.length > 1 && (
            <div style={{ display: "flex", alignItems: "center", maxWidth: "min(520px, 48vw)" }}>
              <SegmentedToggle
                options={sheets.map((sheet, index) => ({
                  key: sheet.name,
                  label: (
                    <span
                      title={sheet.name}
                      style={{
                        display: "block",
                        maxWidth: 120,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {sheet.name}
                    </span>
                  ),
                  active: index === activeSheet,
                  onClick: () => setActiveSheet(index),
                }))}
              />
            </div>
          )}
        </>
      }
    >
      {!loading && !error && sheets.length > 0 && (
        <iframe
          title={fileName ? `${fileName} preview` : "Spreadsheet preview"}
          sandbox=""
          srcDoc={activeSheetDoc}
          style={{ width: "100%", height: "100%", minHeight: 320, border: "none", background: "white" }}
        />
      )}
    </DocumentSurface>
  );
}
