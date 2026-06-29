"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkbenchKernelState, WorkbenchCell } from "@/lib/workbench-kernel-state";

interface PlotKernelProcess {
  pid: number;
  rssBytes: number;
  language: string;
  sessionId: string | null;
  lastActivity: string | null;
}

interface PlotKernelStatus {
  totalBytes: number;
  currentSessionBytes: number;
  kernels: PlotKernelProcess[];
}

interface Props {
  sessionId: string;
  cwd?: string | null;
  onAskAboutCell?: (code: string, cellIndex: number) => void;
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

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);

function getImageArtifacts(artifacts: WorkbenchCell["artifacts"]): WorkbenchCell["artifacts"] {
  return artifacts.filter((a) => {
    const ext = a.path.split(".").pop()?.toLowerCase();
    return ext && IMAGE_EXTS.has(ext);
  });
}

function artifactUrl(filePath: string): string {
  const parts = filePath.split("/").filter(Boolean).map(encodeURIComponent);
  return `/api/files/${parts.join("/")}?type=read&raw=1`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0G";
  const gib = bytes / 1024 / 1024 / 1024;
  return `${gib.toFixed(1)}G`;
}

export function WorkbenchTab({ sessionId, cwd, onAskAboutCell }: Props) {
  const [state, setState] = useState<WorkbenchKernelState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedCells, setExpandedCells] = useState<Set<number>>(new Set());

  const [memoryStatus, setMemoryStatus] = useState<PlotKernelStatus | null>(null);
  const [releasingMem, setReleasingMem] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [showGallery, setShowGallery] = useState(false);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setReleaseError(null);
    setMemoryStatus(null);
    setShowGallery(false);

    const load = () => {
      if (cancelled) return;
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
    };
    load();
    const timer = window.setInterval(load, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionId]);

  // Fetch memory status for this session
  const loadMemoryStatus = useCallback(async () => {
    if (!sessionId) return;
    try {
      const params = new URLSearchParams();
      params.set("sessionId", sessionId);
      if (cwd) params.set("cwd", cwd);
      const res = await fetch(`/api/plot-kernels/status?${params}`);
      const data = await res.json() as PlotKernelStatus & { error?: string };
      if (!res.ok || (data as { error?: string }).error) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
      setMemoryStatus(data);
    } catch {
      // Silently ignore errors - memory info is supplementary
    }
  }, [sessionId, cwd]);

  useEffect(() => {
    void loadMemoryStatus();
    const timer = window.setInterval(loadMemoryStatus, 8000);
    return () => window.clearInterval(timer);
  }, [loadMemoryStatus]);

  const handleReleaseMemory = useCallback(async () => {
    if (releasingMem || !sessionId) return;
    setReleasingMem(true);
    setReleaseError(null);
    try {
      const res = await fetch("/api/plot-kernels/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      const data = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || !data.success) throw new Error(data.error ?? `HTTP ${res.status}`);
      setMemoryStatus(null);
    } catch (err) {
      setReleaseError(err instanceof Error ? err.message : String(err));
    } finally {
      setReleasingMem(false);
    }
  }, [sessionId, releasingMem]);

  const exportToNotebook = useCallback(() => {
    if (!state || state.cells.length === 0) return;
    const lang = state.language === "r" ? "R" : "python";
    const notebook = {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        kernelspec: {
          display_name: lang === "R" ? "R" : "Python 3",
          language: lang.toLowerCase(),
          name: lang === "R" ? "ir" : "python3",
        },
        language_info: {
          name: lang.toLowerCase(),
        },
      },
      cells: state.cells.map((cell) => {
        const outputs: Record<string, unknown>[] = [];
        if (cell.stdoutPreview) {
          outputs.push({ output_type: "stream", name: "stdout", text: cell.stdoutPreview });
        }
        if (cell.stderrPreview) {
          outputs.push({ output_type: "stream", name: "stderr", text: cell.stderrPreview });
        }
        for (const a of cell.artifacts) {
          const ext = a.path.split(".").pop()?.toLowerCase();
          if (ext && IMAGE_EXTS.has(ext)) {
            outputs.push({
              output_type: "display_data",
              data: {
                "image/png": "",
              },
              metadata: { "annovibe-artifact": a.path },
            });
          } else {
            outputs.push({
              output_type: "display_data",
              data: { "text/plain": a.path },
              metadata: { "annovibe-artifact": a.path },
            });
          }
        }
        return {
          cell_type: "code" as const,
          metadata: {},
          source: cell.code.split("\n").map((line) => line + "\n"),
          outputs,
          execution_count: null,
        };
      }),
    };
    const blob = new Blob([JSON.stringify(notebook, null, 2)], { type: "application/x-ipynb+json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `workbench_${sessionId.slice(0, 8)}.ipynb`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [state, sessionId]);

  // Collect all images from all cells for gallery view
  const allImages = useMemo(() => {
    if (!state) return [];
    const images: { path: string; cellIndex: number; cellTitle: string }[] = [];
    for (const cell of state.cells) {
      for (const a of cell.artifacts) {
        const ext = a.path.split(".").pop()?.toLowerCase();
        if (ext && IMAGE_EXTS.has(ext)) {
          images.push({ path: a.path, cellIndex: cell.index, cellTitle: cell.title || `Cell #${cell.index}` });
        }
      }
    }
    return images;
  }, [state]);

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

  // Filter kernels belonging to this session
  const sessionKernels = useMemo(() => {
    if (!memoryStatus?.kernels) return [];
    return memoryStatus.kernels.filter((k) => k.sessionId === sessionId);
  }, [memoryStatus, sessionId]);

  if (loading) {
    return (
      <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>
        Loading workbench state...
      </div>
    );
  }

  if (error) {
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
      {/* Memory card */}
      {memoryStatus && memoryStatus.currentSessionBytes > 0 && (
        <div
          style={{
            margin: 10,
            padding: 12,
            borderRadius: 8,
            border: "1px solid var(--border)",
            background: "var(--bg-panel)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>
                Runtime Memory
              </div>
              <div style={{ marginTop: 3, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, color: "var(--text)", fontVariantNumeric: "tabular-nums" }}>
                  <span style={{ color: "var(--accent)", fontWeight: 600 }}>{formatBytes(memoryStatus.currentSessionBytes)}</span>
                  {memoryStatus.totalBytes !== memoryStatus.currentSessionBytes && (
                    <span style={{ color: "var(--text-dim)" }}> / {formatBytes(memoryStatus.totalBytes)} total</span>
                  )}
                </span>
              </div>
              {/* Per-kernel breakdown */}
              {sessionKernels.length > 0 && (
                <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
                  {sessionKernels.map((kernel, i) => (
                    <div
                      key={kernel.pid || i}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 11,
                        color: "var(--text-muted)",
                        fontFamily: "var(--font-mono)",
                      }}
                    >
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: "50%",
                          background: languageColor(kernel.language),
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ color: languageColor(kernel.language), fontWeight: 600 }}>
                        {kernel.language.toUpperCase()}
                      </span>
                      <span>{formatBytes(kernel.rssBytes)}</span>
                      <span style={{ color: "var(--text-dim)", fontSize: 10 }}>
                        PID {kernel.pid}
                      </span>
                      {kernel.lastActivity && (
                        <span style={{ color: "var(--text-dim)", fontSize: 10, marginLeft: "auto" }}>
                          {new Date(kernel.lastActivity).toLocaleString()}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={handleReleaseMemory}
              disabled={releasingMem}
              style={{
                flexShrink: 0,
                height: 30,
                padding: "0 12px",
                border: "1px solid rgba(239,68,68,0.35)",
                borderRadius: 6,
                background: releasingMem ? "var(--bg)" : "rgba(239,68,68,0.08)",
                color: releasingMem ? "var(--text-dim)" : "#ef4444",
                cursor: releasingMem ? "default" : "pointer",
                fontSize: 12,
                fontWeight: 600,
                whiteSpace: "nowrap",
                transition: "opacity 0.12s",
                opacity: releasingMem ? 0.55 : 1,
              }}
            >
              {releasingMem ? "Releasing..." : "Release Memory"}
            </button>
          </div>
          {releaseError && (
            <div style={{ marginTop: 8, padding: "7px 8px", border: "1px solid rgba(248,113,113,0.25)", borderRadius: 6, background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 11 }}>
              {releaseError}
            </div>
          )}
        </div>
      )}

      {/* Header summary */}
      {summary && (
        <div
          style={{
            padding: "10px 14px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>
              Workbench
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              {allImages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowGallery((v) => !v)}
                  style={{
                    height: 26,
                    padding: "0 9px",
                    border: `1px solid ${showGallery ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
                    borderRadius: 5,
                    background: showGallery ? "var(--bg-selected)" : "var(--bg)",
                    color: showGallery ? "var(--accent)" : "var(--text-muted)",
                    cursor: "pointer",
                    fontSize: 11,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                  }}
                >
                  {showGallery ? "Cells" : `Gallery (${allImages.length})`}
                </button>
              )}
              <button
                type="button"
                onClick={exportToNotebook}
                title="Export as Jupyter notebook"
                style={{
                  height: 26,
                  padding: "0 9px",
                  border: "1px solid var(--border)",
                  borderRadius: 5,
                  background: "var(--bg)",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  fontSize: 11,
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                }}
              >
                Export .ipynb
              </button>
            </div>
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

      {/* Gallery view */}
      {showGallery && allImages.length > 0 && (
        <div style={{ padding: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 8 }}>
            {allImages.map((img, i) => (
              <a
                key={i}
                href={artifactUrl(img.path)}
                target="_blank"
                rel="noreferrer"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  overflow: "hidden",
                  background: "var(--bg-panel)",
                  textDecoration: "none",
                }}
              >
                <img
                  src={artifactUrl(img.path)}
                  alt={`Cell #${img.cellIndex}`}
                  loading="lazy"
                  style={{
                    width: "100%",
                    height: 120,
                    objectFit: "cover",
                    display: "block",
                  }}
                />
                <div style={{ padding: "6px 8px", fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  #{img.cellIndex} {(img.path.split("/").pop() || "").slice(0, 30)}
                </div>
              </a>
            ))}
          </div>
        </div>
      )}

      {/* Cell list */}
      {!showGallery && (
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
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 0,
                  background: isExpanded ? "var(--bg-selected)" : "transparent",
                  transition: "background 0.1s",
                }}
              >
                <button
                  type="button"
                  onClick={() => toggleCell(cell.index)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flex: 1,
                    minWidth: 0,
                    padding: "6px 14px",
                    border: "none",
                    background: "transparent",
                    cursor: "pointer",
                    fontSize: 11,
                    color: "var(--text)",
                    textAlign: "left",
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
                {onAskAboutCell && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAskAboutCell(cell.code, cell.index);
                    }}
                    title="Ask about this cell in chat"
                    style={{
                      flexShrink: 0,
                      height: 22,
                      marginRight: 10,
                      padding: "0 8px",
                      border: "1px solid var(--border)",
                      borderRadius: 4,
                      background: "var(--bg)",
                      color: "var(--text-dim)",
                      cursor: "pointer",
                      fontSize: 10,
                      fontWeight: 600,
                      whiteSpace: "nowrap",
                    }}
                  >
                    Ask
                  </button>
                )}
              </div>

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

                  {/* Image previews */}
                  {(() => {
                    const images = getImageArtifacts(cell.artifacts);
                    if (images.length === 0) return null;
                    return (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 4 }}>
                          Previews:
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 6 }}>
                          {images.slice(0, 8).map((a, i) => (
                            <a
                              key={i}
                              href={artifactUrl(a.path)}
                              target="_blank"
                              rel="noreferrer"
                              title={a.path.split("/").pop() || a.path}
                              style={{
                                display: "block",
                                border: "1px solid var(--border)",
                                borderRadius: 6,
                                overflow: "hidden",
                                background: "var(--bg-panel)",
                              }}
                            >
                              <img
                                src={artifactUrl(a.path)}
                                alt={a.path.split("/").pop() || `Output ${i + 1}`}
                                loading="lazy"
                                style={{
                                  width: "100%",
                                  height: 100,
                                  objectFit: "cover",
                                  display: "block",
                                }}
                              />
                            </a>
                          ))}
                          {images.length > 8 && (
                            <div style={{ fontSize: 10, color: "var(--text-dim)", padding: 8, textAlign: "center" }}>
                              +{images.length - 8} more
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          );
        })}
      </div>
      )}
    </div>
  );
}
