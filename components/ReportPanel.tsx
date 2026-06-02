"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import type { AnalysisReport } from "@/lib/report-store";

interface Props {
  sessionId: string | null;
  cwd?: string;
  refreshKey?: number;
  onOpenFile?: (filePath: string, fileName: string) => void;
}

type ViewMode = "preview" | "changes" | "source";

export function ReportPanel({ sessionId, cwd, refreshKey = 0, onOpenFile }: Props) {
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("preview");

  useEffect(() => {
    if (!sessionId) {
      setReport(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/reports/${encodeURIComponent(sessionId)}`)
      .then((res) => res.ok ? res.json() : res.json().then((data) => Promise.reject(new Error(data.error ?? `HTTP ${res.status}`))))
      .then((data: { report: AnalysisReport }) => {
        if (!cancelled) setReport(data.report);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [sessionId, refreshKey]);

  const handleGenerate = useCallback(() => {
    if (!sessionId) return;
    setGenerating(true);
    setError(null);
    fetch(`/api/reports/${encodeURIComponent(sessionId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "generate" }),
    })
      .then((res) => res.ok ? res.json() : res.json().then((data) => Promise.reject(new Error(data.error ?? `HTTP ${res.status}`))))
      .then((data: { report: AnalysisReport }) => {
        setReport(data.report);
        setViewMode("preview");
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setGenerating(false));
  }, [sessionId]);

  const sourceBasePath = useMemo(() => {
    if (!cwd) return undefined;
    return `${cwd.replace(/\/+$/, "")}/analysis_report.md`;
  }, [cwd]);

  if (!sessionId) {
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, color: "var(--text-dim)", fontSize: 12, textAlign: "center" }}>
        Select or start a session to build an analysis report.
      </div>
    );
  }

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <div style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "8px 10px",
        borderBottom: "1px solid var(--border)",
        background: "var(--bg)",
        flexShrink: 0,
      }}>
        {(["preview", "changes", "source"] as ViewMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => setViewMode(mode)}
            style={{
              height: 28,
              padding: "0 9px",
              border: "1px solid var(--border)",
              borderRadius: 7,
              background: viewMode === mode ? "var(--bg-selected)" : "var(--bg-panel)",
              color: viewMode === mode ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer",
              fontSize: 11,
              textTransform: "capitalize",
            }}
          >
            {mode}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button
          type="button"
          onClick={handleGenerate}
          disabled={generating}
          title="Refresh analysis report from this session"
          style={{
            height: 28,
            padding: "0 10px",
            border: "1px solid rgba(37,99,235,0.45)",
            borderRadius: 7,
            background: "var(--bg-selected)",
            color: "var(--accent)",
            cursor: generating ? "default" : "pointer",
            fontSize: 11,
            fontWeight: 600,
            opacity: generating ? 0.65 : 1,
          }}
        >
          {generating ? "Updating..." : "Update"}
        </button>
      </div>

      {error && (
        <div style={{ padding: "8px 12px", color: "#ef4444", fontSize: 12, borderBottom: "1px solid var(--border)", background: "rgba(239,68,68,0.08)" }}>
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 12 }}>
          Loading report...
        </div>
      ) : !report ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12 }}>
          No report available.
        </div>
      ) : (
        <div style={{ flex: 1, overflow: "auto" }}>
          {viewMode === "preview" && (
            <MarkdownRenderer
              content={report.markdown}
              className="markdown-body markdown-file-preview"
              style={{ padding: "22px 26px 40px", maxWidth: 860, margin: "0 auto" }}
              codeBlockVariant="file"
              baseFilePath={sourceBasePath}
              onOpenLocalFile={onOpenFile}
              enableImageGallery
            />
          )}

          {viewMode === "changes" && (
            <div style={{ padding: 14 }}>
              {report.changes.length === 0 ? (
                <div style={{ color: "var(--text-dim)", fontSize: 12 }}>No report changes yet.</div>
              ) : report.changes.map((change) => (
                <div key={change.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text)", marginBottom: 4 }}>{change.title}</div>
                  <div style={{ fontSize: 11, color: "var(--text-dim)", marginBottom: 6 }}>{new Date(change.timestamp).toLocaleString()}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>{change.detail}</div>
                </div>
              ))}
            </div>
          )}

          {viewMode === "source" && (
            <pre style={{
              margin: 0,
              padding: 18,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              lineHeight: 1.55,
              color: "var(--text-muted)",
            }}>
              {report.markdown}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
