"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkbenchKernelState, WorkbenchCell } from "@/lib/workbench-kernel-state";
import type { WorkbenchArtifactRecord } from "@/lib/workbench-artifacts";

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
  onAskAboutArtifact?: (artifact: WorkbenchArtifactRecord) => void;
  onEditArtifact?: (artifact: WorkbenchArtifactRecord) => void;
  onOpenArtifact?: (filePath: string) => void;
}

type WorkbenchView = "runs" | "artifacts" | "notes" | "review";

function languageColor(lang: string): string {
  return lang === "python" ? "#3572A5" : "#198CE7";
}

function statusIcon(status: string): string {
  if (status === "succeeded") return "✅";
  if (status === "failed") return "❌";
  return "⬜";
}

function statusColor(status: string): string {
  if (status === "succeeded") return "#34d399";
  if (status === "failed") return "#f87171";
  return "var(--text-dim)";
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

function ViewButton({ active, label, count, onClick }: { active: boolean; label: string; count?: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        height: 26,
        padding: "0 9px",
        border: `1px solid ${active ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
        borderRadius: 5,
        background: active ? "var(--bg-selected)" : "var(--bg)",
        color: active ? "var(--accent)" : "var(--text-muted)",
        cursor: "pointer",
        fontSize: 11,
        fontWeight: 600,
        whiteSpace: "nowrap",
      }}
    >
      {label}{typeof count === "number" ? ` (${count})` : ""}
    </button>
  );
}

const actionButtonStyle = {
  height: 24,
  padding: "0 8px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text-muted)",
  cursor: "pointer",
  fontSize: 10,
  fontWeight: 600,
  whiteSpace: "nowrap" as const,
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span style={{ color: statusColor(status), fontSize: 10, fontWeight: 700, fontFamily: "var(--font-mono)" }}>
      {statusIcon(status)}
    </span>
  );
}

export function WorkbenchTab({ sessionId, cwd, onAskAboutCell, onAskAboutArtifact, onEditArtifact, onOpenArtifact }: Props) {
  const [state, setState] = useState<WorkbenchKernelState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedCells, setExpandedCells] = useState<Set<number>>(new Set());
  const [activeView, setActiveView] = useState<WorkbenchView>("runs");

  const [memoryStatus, setMemoryStatus] = useState<PlotKernelStatus | null>(null);
  const [releasingMem, setReleasingMem] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [reviewRefreshing, setReviewRefreshing] = useState(false);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setReleaseError(null);
    setMemoryStatus(null);
    setActiveView("runs");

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

  const loadMemoryStatus = useCallback(async () => {
    if (!sessionId) return;
    try {
      const params = new URLSearchParams();
      params.set("sessionId", sessionId);
      if (cwd) params.set("cwd", cwd);
      const res = await fetch(`/api/plot-kernels/status?${params}`);
      const data = await res.json() as PlotKernelStatus & { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setMemoryStatus(data);
    } catch {
      // Memory information is supplementary.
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

  const refreshReview = useCallback(async () => {
    if (!sessionId) return;
    setReviewRefreshing(true);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/workbench-review`);
      const review = await res.json();
      if (!res.ok || review.error) throw new Error(review.error ?? `HTTP ${res.status}`);
      setState((current) => current ? { ...current, review } : current);
    } catch {
      // Keep the existing review; review is supplementary.
    } finally {
      setReviewRefreshing(false);
    }
  }, [sessionId]);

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
        language_info: { name: lang.toLowerCase() },
      },
      cells: state.cells.map((cell) => {
        const outputs: Record<string, unknown>[] = [];
        if (cell.stdoutPreview) outputs.push({ output_type: "stream", name: "stdout", text: cell.stdoutPreview });
        if (cell.stderrPreview) outputs.push({ output_type: "stream", name: "stderr", text: cell.stderrPreview });
        for (const artifact of cell.artifacts) {
          const ext = artifact.path.split(".").pop()?.toLowerCase();
          outputs.push(ext && IMAGE_EXTS.has(ext)
            ? { output_type: "display_data", data: { "image/png": "" }, metadata: { "annovibe-artifact": artifact.path } }
            : { output_type: "display_data", data: { "text/plain": artifact.path }, metadata: { "annovibe-artifact": artifact.path } });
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

  const copyNotes = useCallback(() => {
    if (!state?.notes) return;
    const text = state.notes.map((note) => `#${note.cellIndex} ${note.title}\n${note.summary}`).join("\n\n");
    void navigator.clipboard.writeText(text);
  }, [state]);

  const allArtifacts = useMemo(() => state?.artifacts ?? [], [state]);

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

  const sessionKernels = useMemo(() => {
    if (!memoryStatus?.kernels) return [];
    return memoryStatus.kernels.filter((k) => k.sessionId === sessionId);
  }, [memoryStatus, sessionId]);

  if (loading) {
    return <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>Loading workbench state...</div>;
  }

  if (error) {
    if (error.includes("no kernel state found") || error.includes("404")) {
      return <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>No workbench runs yet.</div>;
    }
    return <div style={{ padding: 24, textAlign: "center", color: "#f87171", fontSize: 12 }}>Failed to load workbench state: {error}</div>;
  }

  if (!state || state.cells.length === 0) {
    return <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>No workbench runs yet.</div>;
  }

  const { cells } = state;
  const reviewIssueCount = state.review?.issues.length ?? 0;

  return (
    <div style={{ height: "100%", overflow: "auto", background: "var(--bg)", fontSize: 12 }}>
      {memoryStatus && memoryStatus.currentSessionBytes > 0 && (
        <div style={{ margin: 10, padding: 12, borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg-panel)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Runtime Memory</div>
              <div style={{ marginTop: 3, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, color: "var(--text)", fontVariantNumeric: "tabular-nums" }}>
                  <span style={{ color: "var(--accent)", fontWeight: 600 }}>{formatBytes(memoryStatus.currentSessionBytes)}</span>
                  {memoryStatus.totalBytes !== memoryStatus.currentSessionBytes && <span style={{ color: "var(--text-dim)" }}> / {formatBytes(memoryStatus.totalBytes)} total</span>}
                </span>
              </div>
              {sessionKernels.length > 0 && (
                <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
                  {sessionKernels.map((kernel, i) => (
                    <div key={kernel.pid || i} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                      <span style={{ width: 6, height: 6, borderRadius: "50%", background: languageColor(kernel.language), flexShrink: 0 }} />
                      <span style={{ color: languageColor(kernel.language), fontWeight: 600 }}>{kernel.language.toUpperCase()}</span>
                      <span>{formatBytes(kernel.rssBytes)}</span>
                      <span style={{ color: "var(--text-dim)", fontSize: 10 }}>PID {kernel.pid}</span>
                      {kernel.lastActivity && <span style={{ color: "var(--text-dim)", fontSize: 10, marginLeft: "auto" }}>{new Date(kernel.lastActivity).toLocaleString()}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <button type="button" onClick={handleReleaseMemory} disabled={releasingMem} style={{ flexShrink: 0, height: 30, padding: "0 12px", border: "1px solid rgba(239,68,68,0.35)", borderRadius: 6, background: releasingMem ? "var(--bg)" : "rgba(239,68,68,0.08)", color: releasingMem ? "var(--text-dim)" : "#ef4444", cursor: releasingMem ? "default" : "pointer", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", opacity: releasingMem ? 0.55 : 1 }}>
              {releasingMem ? "Releasing..." : "Release Memory"}
            </button>
          </div>
          {releaseError && <div style={{ marginTop: 8, padding: "7px 8px", border: "1px solid rgba(248,113,113,0.25)", borderRadius: 6, background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 11 }}>{releaseError}</div>}
        </div>
      )}

      {summary && (
        <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Workbench</div>
              <div style={{ marginTop: 3, fontSize: 11, color: "var(--text-dim)" }}>
                {summary.subtitle} · {state.freshness === "live" ? "live inspected" : "inferred from executed cells"}
              </div>
              {state.review && (
                <div style={{ marginTop: 6, fontSize: 10, color: state.review.issueCounts.error > 0 ? "#f87171" : state.review.issueCounts.warning > 0 ? "#fbbf24" : "#34d399" }}>
                  Review: {reviewIssueCount === 0 ? "no issues" : `${reviewIssueCount} traceability issues`}
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
              {activeView === "notes" && <button type="button" onClick={copyNotes} style={actionButtonStyle}>Copy</button>}
              {activeView === "review" && <button type="button" onClick={refreshReview} disabled={reviewRefreshing} style={{ ...actionButtonStyle, opacity: reviewRefreshing ? 0.55 : 1 }}>{reviewRefreshing ? "Reviewing..." : "Refresh"}</button>}
              <button type="button" onClick={exportToNotebook} title="Export as Jupyter notebook" style={actionButtonStyle}>Export .ipynb</button>
            </div>
          </div>
          <div style={{ marginTop: 10, display: "flex", gap: 6, overflowX: "auto", paddingBottom: 1 }}>
            <ViewButton active={activeView === "runs"} label="Runs" count={cells.length} onClick={() => setActiveView("runs")} />
            <ViewButton active={activeView === "artifacts"} label="Artifacts" count={allArtifacts.length} onClick={() => setActiveView("artifacts")} />
            <ViewButton active={activeView === "notes"} label="Notes" count={state.notes?.length ?? cells.length} onClick={() => setActiveView("notes")} />
            <ViewButton active={activeView === "review"} label="Review" count={reviewIssueCount} onClick={() => setActiveView("review")} />
          </div>
          {state.imports.length > 0 && activeView === "runs" && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 3 }}>Historically imported:</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                {state.imports.slice(0, 12).map((imp) => (
                  <span key={imp} style={{ fontSize: 10, padding: "1px 6px", borderRadius: 3, background: "var(--bg-selected)", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>{truncate(imp, 30)}</span>
                ))}
                {state.imports.length > 12 && <span style={{ fontSize: 10, color: "var(--text-dim)" }}>+{state.imports.length - 12} more</span>}
              </div>
            </div>
          )}
          {(state.freshness === "live" ? state.liveObjects.length > 0 : state.loadedObjects.length > 0) && activeView === "runs" && (
            <div style={{ marginTop: 6 }}>
              <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 3 }}>{state.freshness === "live" ? "Live objects:" : "Historically loaded:"}</div>
              <div>
                {(state.freshness === "live" ? state.liveObjects : state.loadedObjects).slice(0, 6).map((obj) => (
                  <span key={obj.name} style={{ fontSize: 10, padding: "1px 6px", marginRight: 4, borderRadius: 3, background: "rgba(37,99,235,0.1)", color: "var(--accent)", fontFamily: "var(--font-mono)" }} title={state.freshness === "live" && "type" in obj ? `${obj.type}${obj.shape ? ` (${obj.shape})` : ""}` : undefined}>{obj.name}</span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {activeView === "artifacts" && (
        <div style={{ padding: 10 }}>
          {allArtifacts.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>No generated artifacts yet.</div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 8 }}>
              {allArtifacts.map((artifact) => (
                <div key={artifact.id} style={{ border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden", background: "var(--bg-panel)" }}>
                  {artifact.kind === "image" ? (
                    <button type="button" onClick={() => onOpenArtifact?.(artifact.path)} style={{ display: "block", width: "100%", padding: 0, border: "none", background: "transparent", cursor: "pointer" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={artifactUrl(artifact.path)} alt={artifact.fileName} loading="lazy" style={{ width: "100%", height: 118, objectFit: "cover", display: "block" }} />
                    </button>
                  ) : (
                    <button type="button" onClick={() => onOpenArtifact?.(artifact.path)} style={{ width: "100%", height: 118, border: "none", background: "var(--bg)", color: "var(--text-muted)", fontSize: 11, cursor: "pointer", textTransform: "uppercase" }}>
                      {artifact.kind}
                    </button>
                  )}
                  <div style={{ padding: 8 }}>
                    <div title={artifact.path} style={{ fontSize: 10, color: "var(--text)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{artifact.fileName}</div>
                    <div style={{ marginTop: 5, display: "flex", alignItems: "center", gap: 5, color: "var(--text-dim)", fontSize: 10 }}>
                      <span>#{artifact.provenance.cellIndex}</span>
                      <StatusBadge status={artifact.provenance.status} />
                      <span>{artifact.provenance.language}</span>
                    </div>
                    <div style={{ marginTop: 7, display: "flex", gap: 5, flexWrap: "wrap" }}>
                      <button type="button" onClick={() => onAskAboutArtifact?.(artifact)} style={actionButtonStyle}>Ask</button>
                      <button type="button" onClick={() => onEditArtifact?.(artifact)} style={actionButtonStyle}>Edit</button>
                      <button type="button" onClick={() => onOpenArtifact?.(artifact.path)} style={actionButtonStyle}>Open</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeView === "notes" && (
        <div style={{ padding: 12 }}>
          {(state.notes ?? []).length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>No research notes yet.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {(state.notes ?? []).map((note) => (
                <div key={note.id} style={{ borderBottom: "1px solid var(--border)", paddingBottom: 9 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
                    <span style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", minWidth: 28 }}>#{note.cellIndex}</span>
                    <StatusBadge status={note.status} />
                    <span style={{ color: "var(--text)", fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{note.title}</span>
                  </div>
                  <div style={{ marginTop: 5, color: "var(--text-muted)", fontSize: 12, lineHeight: 1.45 }}>{note.summary}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeView === "review" && (
        <div style={{ padding: 12 }}>
          {!state.review || state.review.issues.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)", fontSize: 12 }}>No deterministic traceability issues found.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {state.review.issues.map((issue) => (
                <div key={issue.id} style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 7, background: "var(--bg-panel)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ color: issue.severity === "error" ? "#f87171" : issue.severity === "warning" ? "#fbbf24" : "var(--text-dim)", fontSize: 11, fontWeight: 700 }}>{issue.severity.toUpperCase()}</span>
                    {issue.cellIndex && <span style={{ color: "var(--text-dim)", fontSize: 10 }}>Cell #{issue.cellIndex}</span>}
                  </div>
                  <div style={{ marginTop: 5, color: "var(--text)", fontSize: 12, fontWeight: 650 }}>{issue.title}</div>
                  <div style={{ marginTop: 4, color: "var(--text-muted)", fontSize: 11, lineHeight: 1.45 }}>{issue.detail}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeView === "runs" && (
        <div>
          {cells.map((cell) => {
            const isExpanded = expandedCells.has(cell.index);
            const isFailed = cell.status === "failed";
            return (
              <div key={cell.toolCallId} style={{ borderBottom: "1px solid var(--border)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 0, background: isExpanded ? "var(--bg-selected)" : "transparent", transition: "background 0.1s" }}>
                  <button type="button" onClick={() => toggleCell(cell.index)} style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0, padding: "6px 14px", border: "none", background: "transparent", cursor: "pointer", fontSize: 11, color: "var(--text)", textAlign: "left" }}>
                    <span style={{ flexShrink: 0, fontSize: 10 }}>{isExpanded ? "v" : ">"}</span>
                    <span style={{ fontSize: 10, fontWeight: 600, color: "var(--text-dim)", minWidth: 24 }}>#{cell.index}</span>
                    <StatusBadge status={cell.status} />
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>{cell.title || "kernel_plot_run"}</span>
                    <span style={{ flexShrink: 0, fontSize: 9, padding: "1px 5px", borderRadius: 3, background: "var(--bg-hover)", color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>{cell.runtime ?? "kernel-lite"}</span>
                    {cell.language && <span style={{ flexShrink: 0, fontSize: 9, padding: "1px 5px", borderRadius: 3, background: languageColor(cell.language) + "18", color: languageColor(cell.language), fontFamily: "var(--font-mono)" }}>{cell.language}</span>}
                  </button>
                  {onAskAboutCell && (
                    <button type="button" onClick={(e) => { e.stopPropagation(); onAskAboutCell(cell.code, cell.index); }} title="Ask about this cell in chat" style={{ ...actionButtonStyle, marginRight: 10, height: 22 }}>Ask</button>
                  )}
                </div>

                {isExpanded && (
                  <div style={{ padding: "0 14px 10px" }}>
                    <pre style={{ margin: "8px 0 0", padding: 10, borderRadius: 6, background: "var(--bg-panel)", border: "1px solid var(--border)", fontSize: 11, lineHeight: 1.5, color: "var(--text)", fontFamily: "var(--font-mono)", whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 400, overflow: "auto" }}>{cell.code}</pre>

                    {(cell.stdoutPreview || cell.stderrPreview) && (
                      <div style={{ marginTop: 6, display: "grid", gap: 4 }}>
                        {cell.stdoutPreview && <pre style={{ margin: 0, padding: 8, borderRadius: 4, background: "var(--bg-panel)", border: "1px solid var(--border)", fontSize: 10, lineHeight: 1.45, color: isFailed ? "#fbbf24" : "var(--text-muted)", fontFamily: "var(--font-mono)", whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 160, overflow: "auto" }}>{cell.stdoutPreview}</pre>}
                        {cell.stderrPreview && <pre style={{ margin: 0, padding: 8, borderRadius: 4, background: "rgba(248,113,113,0.08)", border: "1px solid rgba(248,113,113,0.2)", fontSize: 10, lineHeight: 1.45, color: "#f87171", fontFamily: "var(--font-mono)", whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 160, overflow: "auto" }}>{cell.stderrPreview}</pre>}
                      </div>
                    )}

                    {cell.artifacts.length > 0 && (
                      <div style={{ marginTop: 6 }}>
                        <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 4 }}>Artifacts ({cell.artifacts.length}):</div>
                        <div style={{ display: "grid", gap: 2 }}>
                          {cell.artifacts.map((artifact, i) => (
                            <div key={i} style={{ fontSize: 10, fontFamily: "var(--font-mono)", color: "var(--text-muted)", padding: "2px 0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={artifact.path}>
                              {artifact.path}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {(() => {
                      const images = getImageArtifacts(cell.artifacts);
                      if (images.length === 0) return null;
                      return (
                        <div style={{ marginTop: 8 }}>
                          <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 4 }}>Previews:</div>
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 6 }}>
                            {images.slice(0, 8).map((artifact, i) => (
                              <button key={i} type="button" onClick={() => onOpenArtifact?.(artifact.path)} title={artifact.path.split("/").pop() || artifact.path} style={{ display: "block", border: "1px solid var(--border)", borderRadius: 6, overflow: "hidden", background: "var(--bg-panel)", padding: 0, cursor: "pointer" }}>
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={artifactUrl(artifact.path)} alt={artifact.path.split("/").pop() || `Output ${i + 1}`} loading="lazy" style={{ width: "100%", height: 100, objectFit: "cover", display: "block" }} />
                              </button>
                            ))}
                            {images.length > 8 && <div style={{ fontSize: 10, color: "var(--text-dim)", padding: 8, textAlign: "center" }}>+{images.length - 8} more</div>}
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
