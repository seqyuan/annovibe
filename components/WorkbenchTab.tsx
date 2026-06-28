"use client";

import { useEffect, useMemo, useState } from "react";
import type { WorkbenchKernelState, WorkbenchCell } from "@/lib/workbench-kernel-state";

interface Props {
  sessionId: string;
}

function languageColor(lang: string): string {
  return lang === "python" ? "#3572A5" : "#198CE7";
}

function statusIcon(status: string): string {
  if (status === "succeeded") return "✅";
  if (status === "failed") return "❌";
  return "⬜";
}

function truncate(str: string, max: number): string {
  return str.length <= max ? str : str.slice(0, max) + "...";
}

export function WorkbenchTab({ sessionId }: Props) {
  const [state, setState] = useState<WorkbenchKernelState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedCells, setExpandedCells] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/sessions/${encodeURIComponent(sessionId)}/kernel-state`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({})) as WorkbenchKernelState & { error?: string };
        if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
        if (!cancelled) setState(data);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [sessionId]);

  const toggleCell = (index: number) => {
    setExpandedCells((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const summary = useMemo(() => {
    if (!state) return null;
    const langLabel = state.language === "python" ? "Python" : state.language === "r" ? "R" : "?";
    const subtitle = [langLabel, state.kernelId, `${state.totalRuns} runs`].filter(Boolean).join(" · ");
    return { langLabel, subtitle };
  }, [state]);

  if (loading) {
    return (
      <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
        Loading workbench state...
      </div>
    );
  }

  if (error) {
    // Gracefully handle 404 (no kernel runs yet)
    if (error.includes("no kernel state found") || error.includes("404")) {
      return (
        <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
          No workbench runs yet.
        </div>
      );
    }
    return (
      <div style={{ padding: 24, textAlign: "center", color: "#f87171", fontSize: 12 }}>
        Failed to load workbench state: {error}
      </div>
    );
  }

  if (!state || state.cells.length === 0) {
    return (
      <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
        No workbench runs yet.
      </div>
    );
  }

  const { cells } = state;

  return (
    <div
      style={{
        height: "100%",
        overflow: "auto",
        background: "var(--bg)",
        fontSize: 12,
      }}
    >
      {/* Header summary */}
      {summary && (
        <div
          style={{
            padding: "10px 14px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>
            Workbench
          </div>
          <div style={{ marginTop: 3, fontSize: 11, color: "var(--text-dim)" }}>
            {summary.subtitle} · {state.freshness === "live" ? "live inspected" : "inferred from executed cells"}
          </div>
          {state.imports.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 3 }}>
                Historically imported:
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                {state.imports.slice(0, 12).map((imp) => (
                  <span
                    key={imp}
                    style={{
                      fontSize: 10,
                      padding: "1px 6px",
                      borderRadius: 3,
                      background: "var(--bg-selected)",
                      color: "var(--text-muted)",
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    {truncate(imp, 30)}
                  </span>
                ))}
                {state.imports.length > 12 && (
                  <span style={{ fontSize: 10, color: "var(--text-dim)" }}>
                    +{state.imports.length - 12} more
                  </span>
                )}
              </div>
            </div>
          )}
          {(state.freshness === "live" ? state.liveObjects.length > 0 : state.loadedObjects.length > 0) && (
            <div style={{ marginTop: 6 }}>
              <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 3 }}>
                {state.freshness === "live" ? "Live objects:" : "Historically loaded:"}
              </div>
              <div>
                {(state.freshness === "live" ? state.liveObjects : state.loadedObjects).slice(0, 6).map((obj) => (
                  <span
                    key={obj.name}
                    style={{
                      fontSize: 10,
                      padding: "1px 6px",
                      marginRight: 4,
                      borderRadius: 3,
                      background: "rgba(37,99,235,0.1)",
                      color: "var(--accent)",
                      fontFamily: "var(--font-mono)",
                    }}
                    title={state.freshness === "live" && "type" in obj ? `${obj.type}${obj.shape ? ` (${obj.shape})` : ""}` : undefined}
                  >
                    {obj.name}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Cell list */}
      <div>
        {cells.map((cell) => {
          const isExpanded = expandedCells.has(cell.index);
          const isSucceeded = cell.status === "succeeded";
          const isFailed = cell.status === "failed";

          return (
            <div
              key={cell.toolCallId}
              style={{
                borderBottom: "1px solid var(--border)",
              }}
            >
              {/* Cell header */}
              <button
                type="button"
                onClick={() => toggleCell(cell.index)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  width: "100%",
                  padding: "6px 14px",
                  border: "none",
                  background: isExpanded ? "var(--bg-selected)" : "transparent",
                  cursor: "pointer",
                  fontSize: 11,
                  color: "var(--text)",
                  textAlign: "left",
                  transition: "background 0.1s",
                }}
              >
                <span style={{ flexShrink: 0, fontSize: 10 }}>
                  {isExpanded ? "▼" : "▶"}
                </span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    color: "var(--text-dim)",
                    minWidth: 24,
                  }}
                >
                  #{cell.index}
                </span>
                <span style={{ flexShrink: 0 }}>{statusIcon(cell.status)}</span>
                <span
                  style={{
                    flex: 1,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    fontWeight: 500,
                  }}
                >
                  {cell.title || "kernel_plot_run"}
                </span>
                <span
                  style={{
                    flexShrink: 0,
                    fontSize: 9,
                    padding: "1px 5px",
                    borderRadius: 3,
                    background: "var(--bg-hover)",
                    color: "var(--text-dim)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {cell.runtime ?? "kernel-lite"}
                </span>
                {cell.language && (
                  <span
                    style={{
                      flexShrink: 0,
                      fontSize: 9,
                      padding: "1px 5px",
                      borderRadius: 3,
                      background: languageColor(cell.language) + "18",
                      color: languageColor(cell.language),
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    {cell.language}
                  </span>
                )}
              </button>

              {/* Expanded cell body */}
              {isExpanded && (
                <div style={{ padding: "0 14px 10px" }}>
                  {/* Code */}
                  <pre
                    style={{
                      margin: "8px 0 0",
                      padding: 10,
                      borderRadius: 6,
                      background: "var(--bg-panel)",
                      border: "1px solid var(--border)",
                      fontSize: 11,
                      lineHeight: 1.5,
                      color: "var(--text)",
                      fontFamily: "var(--font-mono)",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      maxHeight: 400,
                      overflow: "auto",
                    }}
                  >
                    {cell.code}
                  </pre>

                  {/* Stdout / Stderr */}
                  {(cell.stdoutPreview || cell.stderrPreview) && (
                    <div style={{ marginTop: 6, display: "grid", gap: 4 }}>
                      {cell.stdoutPreview && (
                        <pre
                          style={{
                            margin: 0,
                            padding: 8,
                            borderRadius: 4,
                            background: "var(--bg-panel)",
                            border: "1px solid var(--border)",
                            fontSize: 10,
                            lineHeight: 1.45,
                            color: isFailed ? "#fbbf24" : "var(--text-muted)",
                            fontFamily: "var(--font-mono)",
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                            maxHeight: 160,
                            overflow: "auto",
                          }}
                        >
                          {cell.stdoutPreview}
                        </pre>
                      )}
                      {cell.stderrPreview && (
                        <pre
                          style={{
                            margin: 0,
                            padding: 8,
                            borderRadius: 4,
                            background: "rgba(248,113,113,0.08)",
                            border: "1px solid rgba(248,113,113,0.2)",
                            fontSize: 10,
                            lineHeight: 1.45,
                            color: "#f87171",
                            fontFamily: "var(--font-mono)",
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                            maxHeight: 160,
                            overflow: "auto",
                          }}
                        >
                          {cell.stderrPreview}
                        </pre>
                      )}
                    </div>
                  )}

                  {/* Artifacts */}
                  {cell.artifacts.length > 0 && (
                    <div style={{ marginTop: 6 }}>
                      <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 4 }}>
                        Artifacts ({cell.artifacts.length}):
                      </div>
                      <div style={{ display: "grid", gap: 2 }}>
                        {cell.artifacts.map((a, i) => (
                          <div
                            key={i}
                            style={{
                              fontSize: 10,
                              fontFamily: "var(--font-mono)",
                              color: "var(--text-muted)",
                              padding: "2px 0",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={a.path}
                          >
                            📎 {a.path}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
