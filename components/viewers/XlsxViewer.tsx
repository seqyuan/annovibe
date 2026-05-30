"use client";

import { useEffect, useRef, useState } from "react";
import { DocumentToolbar } from "./DocumentToolbar";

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
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <DocumentToolbar
        fileName={fileName}
        extra={
          sheets.length > 1 && (
            <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
              {sheets.map((s, i) => (
                <button
                  key={i}
                  onClick={() => setActiveSheet(i)}
                  style={{
                    padding: "2px 10px",
                    fontSize: 11,
                    border: "1px solid var(--border)",
                    borderBottom: i === activeSheet ? "2px solid var(--accent)" : "1px solid var(--border)",
                    borderRadius: "4px 4px 0 0",
                    background: i === activeSheet ? "var(--bg-selected)" : "none",
                    color: i === activeSheet ? "var(--text)" : "var(--text-muted)",
                    cursor: "pointer",
                    fontWeight: i === activeSheet ? 600 : 400,
                    transition: "background 0.12s",
                  }}
                  onMouseEnter={(e) => {
                    if (i !== activeSheet) e.currentTarget.style.background = "var(--bg-hover)";
                  }}
                  onMouseLeave={(e) => {
                    if (i !== activeSheet) e.currentTarget.style.background = "none";
                  }}
                >
                  {s.name}
                </button>
              ))}
            </div>
          )
        }
      />
      <div
        style={{
          flex: 1,
          overflow: "auto",
          background: "var(--bg-panel)",
        }}
      >
        {loading && (
          <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "40px 16px", textAlign: "center" }}>
            Loading spreadsheet...
          </div>
        )}
        {error && (
          <div style={{ color: "#f87171", fontSize: 13, padding: "40px 16px", textAlign: "center" }}>{error}</div>
        )}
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
      </div>
    </div>
  );
}
