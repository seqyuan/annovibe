"use client";

import { useEffect, useRef, useState } from "react";
import { SegmentedToggle } from "@/components/FileViewerParts";
import { DocumentSurface } from "./DocumentSurface";

interface Props {
  arrayBuffer: ArrayBuffer;
  fileName?: string;
}

interface SheetInfo {
  name: string;
  html: string;
}

export function XlsxViewer({ arrayBuffer, fileName }: Props) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sheets, setSheets] = useState<SheetInfo[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const tableRef = useRef<HTMLDivElement>(null);
  const [frozen, setFrozen] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function parse() {
      setLoading(true);
      setError(null);

      try {
        const XLSX = await import("xlsx");
        const workbook = XLSX.read(arrayBuffer, { type: "array" });

        const sheetInfos: SheetInfo[] = workbook.SheetNames.map((name) => {
          const sheet = workbook.Sheets[name];
          const html = XLSX.utils.sheet_to_html(sheet, { editable: false });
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

  // Freeze detection for wide tables
  useEffect(() => {
    const el = tableRef.current;
    if (!el) return;
    const table = el.querySelector("table");
    if (!table) return;

    const check = () => {
      const cols = table.querySelectorAll("colgroup col, thead tr:first-child th, tbody tr:first-child td").length;
      setFrozen(cols > 8);
    };

    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeSheet, sheets]);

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
        sheets.length > 1 && (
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
        )
      }
    >
      {!loading && !error && sheets.length > 0 && (
        <div
          ref={tableRef}
          style={{
            padding: "0 16px 16px",
            overflow: frozen ? "auto" : "visible",
          }}
          dangerouslySetInnerHTML={{ __html: sheets[activeSheet]?.html ?? "" }}
          className="xlsx-preview"
        />
      )}
    </DocumentSurface>
  );
}
