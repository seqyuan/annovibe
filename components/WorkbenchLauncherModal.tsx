"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

interface FileEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
}

type WorkbenchKernel = "r" | "python";

interface KernelEntry {
  id: string;
  language: WorkbenchKernel;
  displayName: string;
  command: string;
  args?: string[];
  isEffective?: boolean;
}

interface RuntimeSummary {
  totalBytes: number;
  currentSessionBytes: number;
  idleTimeoutLabel: string;
}

interface Props {
  cwd: string | null;
  runtime: RuntimeSummary;
  runtimeError?: string | null;
  busy?: boolean;
  onClose: () => void;
  onLaunch: (input: {
    kernel: WorkbenchKernel;
    kernelId: string | null;
    kernelDisplayName: string | null;
    sourcePath: string;
    notes: string;
    isDescribeMode: boolean;
  }) => Promise<void> | void;
  onReleaseCurrentRuntime?: () => void;
  onOpenSettings?: () => void;
}

function shortPath(path: string | null): string {
  if (!path) return "";
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0G";
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}G`;
}

const buttonStyle: React.CSSProperties = {
  height: 32,
  padding: "0 12px",
  borderRadius: 7,
  border: "1px solid var(--border)",
  background: "var(--bg-panel)",
  color: "var(--text-muted)",
  cursor: "pointer",
  fontSize: 12,
};

export function WorkbenchLauncherModal({
  cwd,
  runtime,
  runtimeError,
  busy = false,
  onClose,
  onLaunch,
  onReleaseCurrentRuntime,
  onOpenSettings,
}: Props) {
  const [kernel, setKernel] = useState<WorkbenchKernel>("r");
  const [isDescribeMode, setIsDescribeMode] = useState(false);
  const [kernelId, setKernelId] = useState<string | null>(null);
  const [kernels, setKernels] = useState<KernelEntry[]>([]);
  const [kernelsLoading, setKernelsLoading] = useState(false);
  const [kernelsError, setKernelsError] = useState<string | null>(null);
  const [sourcePath, setSourcePath] = useState("");
  const [notes, setNotes] = useState("");
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [pickerEntries, setPickerEntries] = useState<FileEntry[]>([]);
  const [pickerPath, setPickerPath] = useState("");
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

  useEffect(() => {
    setSourcePath("");
    setNotes("");
    setKernel("r");
    setKernelId(null);
    setShowFilePicker(false);
    setIsDescribeMode(false);
  }, [cwd]);

  useEffect(() => {
    if (!cwd) {
      setKernels([]);
      setKernelId(null);
      return;
    }
    let cancelled = false;
    setKernelsLoading(true);
    setKernelsError(null);
    fetch(`/api/plot-kernels?cwd=${encodeURIComponent(cwd)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({})) as { kernels?: KernelEntry[]; error?: string };
        if (!res.ok || data.error || !Array.isArray(data.kernels)) throw new Error(data.error ?? `HTTP ${res.status}`);
        if (!cancelled) setKernels(data.kernels);
      })
      .catch((error) => {
        if (!cancelled) {
          setKernels([]);
          setKernelsError(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (!cancelled) setKernelsLoading(false);
      });
    return () => { cancelled = true; };
  }, [cwd]);

  const languageKernels = useMemo(
    () => kernels.filter((item) => item.language === kernel),
    [kernel, kernels],
  );
  const selectedKernel = useMemo(
    () => languageKernels.find((item) => item.id === kernelId) ?? languageKernels.find((item) => item.isEffective) ?? languageKernels[0] ?? null,
    [kernelId, languageKernels],
  );

  useEffect(() => {
    setKernelId((current) => {
      if (current && languageKernels.some((item) => item.id === current)) return current;
      return selectedKernel?.id ?? null;
    });
  }, [kernel, kernels, languageKernels, selectedKernel?.id]);

  const loadPickerDir = useCallback(async (dir: string) => {
    if (!dir) return;
    setPickerLoading(true);
    setPickerError(null);
    try {
      const encoded = dir.split("/").filter(Boolean).map(encodeURIComponent).join("/");
      const res = await fetch(`/api/files/${encoded}?type=list`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
      }
      const data = await res.json() as { entries: FileEntry[]; path: string };
      setPickerEntries(data.entries);
      setPickerPath(data.path);
    } catch (e) {
      setPickerError(e instanceof Error ? e.message : String(e));
      setPickerEntries([]);
    } finally {
      setPickerLoading(false);
    }
  }, []);

  const openPicker = useCallback(() => {
    if (!cwd) return;
    setShowFilePicker(true);
    loadPickerDir(cwd);
  }, [cwd, loadPickerDir]);

  const navigatePickerDir = useCallback((name: string) => {
    loadPickerDir(pickerPath ? `${pickerPath.replace(/\/+$/, "")}/${name}` : name);
  }, [pickerPath, loadPickerDir]);

  const selectPickerFile = useCallback((name: string) => {
    const full = pickerPath ? `${pickerPath.replace(/\/+$/, "")}/${name}` : name;
    setSourcePath(full);
    setShowFilePicker(false);
  }, [pickerPath]);

  const relevantExtensions = kernel === "r" ? [".rds", ".qs"] : kernel === "python" ? [".h5ad"] : [];

  const isRelevantFile = (name: string): boolean => {
    const lower = name.toLowerCase();
    return relevantExtensions.some((ext) => lower.endsWith(ext));
  };

  const sessionHint = "Starts a dedicated top-level Workbench session in the current project.";

  return (
    <div
      className="settings-dialog-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        style={{
          width: "min(720px, calc(100vw - 40px))",
          maxHeight: "min(760px, calc(100vh - 40px))",
          overflow: "auto",
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: 14,
          boxShadow: "0 24px 80px rgba(0,0,0,0.28)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 16,
            padding: "18px 18px 14px",
            borderBottom: "1px solid var(--border)",
          }}
        >
          <div>
            <div style={{ fontSize: 18, fontWeight: 700, color: "var(--text)" }}>Workbench</div>
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.55 }}>
              {sessionHint}
              {cwd ? ` Project: ${shortPath(cwd)}` : ""}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            style={{
              width: 30,
              height: 30,
              border: "none",
              borderRadius: 6,
              background: "transparent",
              color: "var(--text-muted)",
              cursor: busy ? "not-allowed" : "pointer",
              fontSize: 20,
              lineHeight: 1,
              opacity: busy ? 0.5 : 1,
            }}
          >
            x
          </button>
        </div>

        <div style={{ padding: 18, display: "grid", gap: 18 }}>
          <section style={{ display: "grid", gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Kernel</div>
            <div style={{ display: "flex", gap: 8 }}>
              {([
                { id: "r", label: "R", desc: "Seurat, rds, qs, Bioconductor workflows" },
                { id: "python", label: "Python", desc: "AnnData, h5ad, pandas, scanpy workflows" },
              ] as const).map((item) => {
                const active = kernel === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setKernel(item.id)}
                    style={{
                      flex: 1,
                      textAlign: "left",
                      padding: "12px 13px",
                      borderRadius: 10,
                      border: `1px solid ${active ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
                      background: active ? "var(--bg-selected)" : "var(--bg-panel)",
                      color: active ? "var(--text)" : "var(--text-muted)",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{item.label}</div>
                    <div style={{ marginTop: 4, fontSize: 11, lineHeight: 1.5 }}>{item.desc}</div>
                  </button>
                );
              })}
            </div>
          </section>

          <section style={{ display: "grid", gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Mode</div>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "12px 13px",
                borderRadius: 10,
                border: `1px solid ${isDescribeMode ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
                background: isDescribeMode ? "var(--bg-selected)" : "var(--bg-panel)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={isDescribeMode}
                onChange={(e) => setIsDescribeMode(e.target.checked)}
                style={{ accentColor: "var(--accent)" }}
              />
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: isDescribeMode ? "var(--text)" : "var(--text-muted)" }}>
                  I describe, you code
                </div>
                <div style={{ marginTop: 2, fontSize: 11, color: "var(--text-dim)", lineHeight: 1.45 }}>
                  Describe the analysis in domain terms. The agent will plan the approach, suggest methods, and write the code.
                </div>
              </div>
            </label>
          </section>

          <section style={{ display: "grid", gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Kernel runtime</div>
            <label style={{ display: "grid", gap: 6 }}>
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Specific {kernel === "r" ? "R" : "Python"} kernel</span>
              <select
                value={selectedKernel?.id ?? ""}
                onChange={(event) => setKernelId(event.target.value || null)}
                disabled={busy || kernelsLoading || languageKernels.length === 0}
                style={{
                  height: 34,
                  padding: "0 10px",
                  borderRadius: 7,
                  border: "1px solid var(--border)",
                  background: "var(--bg-panel)",
                  color: "var(--text)",
                  fontSize: 12,
                }}
              >
                {languageKernels.length === 0 ? (
                  <option value="">{kernelsLoading ? "Loading kernels..." : "No configured kernel"}</option>
                ) : languageKernels.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.displayName}{item.isEffective ? " · current" : ""} — {item.command} {(item.args ?? []).join(" ")}
                  </option>
                ))}
              </select>
              {kernelsError && <span style={{ fontSize: 11, color: "#f87171" }}>{kernelsError}</span>}
              <span style={{ fontSize: 10, color: "var(--text-dim)", lineHeight: 1.45 }}>
                Launching will select this kernel for the current project before starting the Workbench session.
              </span>
            </label>
          </section>

          <section style={{ display: "grid", gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Sources</div>
            <label style={{ display: "grid", gap: 6 }}>
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Primary object or dataset path</span>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  value={sourcePath}
                  onChange={(event) => setSourcePath(event.target.value)}
                  placeholder={kernel === "r" ? "e.g. ./data/sample.rds or ./objects/integrated.qs" : "e.g. ./data/sample.h5ad"}
                  style={{
                    flex: 1,
                    height: 34,
                    padding: "0 10px",
                    borderRadius: 7,
                    border: "1px solid var(--border)",
                    background: "var(--bg-panel)",
                    color: "var(--text)",
                    fontSize: 12,
                    fontFamily: "var(--font-mono)",
                  }}
                />
                <button
                  type="button"
                  onClick={openPicker}
                  disabled={!cwd || busy}
                  title="Browse project files"
                  style={{
                    ...buttonStyle,
                    whiteSpace: "nowrap",
                    opacity: !cwd || busy ? 0.5 : 1,
                    cursor: !cwd || busy ? "not-allowed" : "pointer",
                  }}
                >
                  {showFilePicker ? "Collapse" : "Browse"}
                </button>
              </div>
            </label>

            {showFilePicker && cwd && (
              <div
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  background: "var(--bg-panel)",
                  maxHeight: 260,
                  overflow: "auto",
                  fontSize: 12,
                }}
              >
                {/* Breadcrumb nav */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "6px 10px",
                    borderBottom: "1px solid var(--border)",
                    fontSize: 11,
                    color: "var(--text-dim)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => { setShowFilePicker(false); }}
                    style={{
                      border: "none",
                      background: "none",
                      color: "var(--text-muted)",
                      cursor: "pointer",
                      fontSize: 11,
                      padding: 0,
                    }}
                  >
                    ✕
                  </button>
                  <span style={{ color: "var(--text-dim)" }}>|</span>
                  {pickerPath ? (() => {
                    const parts = pickerPath.replace(/^\/+/, "").split("/");
                    const steps: { label: string; dir: string }[] = [];
                    for (let i = 0; i < parts.length; i++) {
                      const dir = "/" + parts.slice(0, i + 1).join("/");
                      steps.push({ label: i === 0 ? shortPath(dir) : parts[i], dir });
                    }
                    return steps.map((step, i) => (
                      <span key={step.dir}>
                        {i > 0 && <span style={{ margin: "0 2px", color: "var(--text-dim)" }}>/</span>}
                        <button
                          type="button"
                          onClick={() => loadPickerDir(step.dir)}
                          style={{
                            border: "none",
                            background: "none",
                            color: i === parts.length - 1 ? "var(--text)" : "var(--text-muted)",
                            cursor: i === parts.length - 1 ? "default" : "pointer",
                            fontSize: 11,
                            padding: "2px 1px",
                            fontWeight: i === parts.length - 1 ? 600 : 400,
                          }}
                        >
                          {step.label}
                        </button>
                      </span>
                    ));
                  })() : (
                    <span style={{ color: "var(--text-muted)" }}>Loading...</span>
                  )}
                </div>

                {/* Directory entries */}
                {pickerLoading ? (
                  <div style={{ padding: "16px 10px", color: "var(--text-dim)", textAlign: "center" }}>
                    Loading...
                  </div>
                ) : pickerError ? (
                  <div style={{ padding: "16px 10px", color: "#f87171", textAlign: "center" }}>
                    {pickerError}
                  </div>
                ) : pickerEntries.length === 0 ? (
                  <div style={{ padding: "16px 10px", color: "var(--text-dim)", textAlign: "center" }}>
                    empty directory
                  </div>
                ) : (
                  <div>
                    {/* Parent dir link */}
                    {pickerPath !== cwd && (
                      <div
                        onClick={() => {
                          const parent = pickerPath.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";
                          loadPickerDir(parent);
                        }}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          padding: "5px 10px",
                          cursor: "pointer",
                          color: "var(--text-muted)",
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
                      >
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                          <path d="M10 3L5 8l5 5" stroke="var(--text-dim)" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <span style={{ fontSize: 11 }}>..</span>
                      </div>
                    )}
                    {pickerEntries.map((entry) => {
                      const relevant = !entry.isDir && isRelevantFile(entry.name);
                      return (
                        <div
                          key={entry.name}
                          onClick={() => {
                            if (entry.isDir) navigatePickerDir(entry.name);
                            else selectPickerFile(entry.name);
                          }}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "5px 10px",
                            cursor: entry.isDir ? "pointer" : "pointer",
                            color: entry.isDir ? "var(--text)" : relevant ? "var(--accent)" : "var(--text-muted)",
                            fontWeight: relevant ? 600 : 400,
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
                        >
                          {entry.isDir ? (
                            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                              <path d="M1 4.5A1 1 0 0 1 2 3.5H5.5L7 5H14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V4.5Z"
                                stroke="var(--text-dim)" strokeWidth="1" fill="var(--text-dim)" fillOpacity="0.1" />
                            </svg>
                          ) : (
                            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                              <path d="M3 2h7l3 3v9H3V2Z" stroke={relevant ? "var(--accent)" : "var(--text-dim)"} strokeWidth="1" fill={relevant ? "var(--accent)" : "var(--text-dim)"} fillOpacity="0.08" />
                              <path d="M10 2v3h3" stroke={relevant ? "var(--accent)" : "var(--text-dim)"} strokeWidth="1" fill="none" strokeLinejoin="round" />
                            </svg>
                          )}
                          <span style={{ fontSize: 12 }}>{entry.name}</span>
                          {relevant && (
                            <span style={{
                              fontSize: 10,
                              color: "var(--accent)",
                              background: "rgba(37,99,235,0.1)",
                              padding: "0 5px",
                              borderRadius: 3,
                              lineHeight: "16px",
                            }}>
                              {entry.name.split(".").pop()}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <label style={{ display: "grid", gap: 6, marginTop: 4 }}>
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Notes or extra file hints</span>
              <textarea
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Optional: metadata table paths, desired comparison, object name hints, or initialization notes."
                rows={5}
                style={{
                  width: "100%",
                  resize: "vertical",
                  minHeight: 96,
                  padding: "10px",
                  borderRadius: 8,
                  border: "1px solid var(--border)",
                  background: "var(--bg-panel)",
                  color: "var(--text)",
                  fontSize: 12,
                  lineHeight: 1.55,
                }}
              />
            </label>
          </section>

          <section
            style={{
              display: "grid",
              gap: 10,
              padding: 14,
              border: "1px solid var(--border)",
              borderRadius: 10,
              background: "var(--bg-panel)",
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Runtime</div>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12, color: "var(--text-muted)" }}>
              <span>Total memory {formatBytes(runtime.totalBytes)}</span>
              <span>Current session {formatBytes(runtime.currentSessionBytes)}</span>
              <span>Idle timeout {runtime.idleTimeoutLabel}</span>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {onReleaseCurrentRuntime && (
                <button type="button" onClick={onReleaseCurrentRuntime} style={buttonStyle}>
                  Release current chat
                </button>
              )}
              {onOpenSettings && (
                <button type="button" onClick={onOpenSettings} style={buttonStyle}>
                  Runtime settings
                </button>
              )}
            </div>
            {runtimeError && (
              <div style={{ fontSize: 12, color: "#f87171", lineHeight: 1.5 }}>
                {runtimeError}
              </div>
            )}
          </section>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: 8,
            padding: "0 18px 18px",
          }}
        >
          <button type="button" onClick={onClose} disabled={busy} style={buttonStyle}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void onLaunch({ kernel, kernelId: selectedKernel?.id ?? null, kernelDisplayName: selectedKernel?.displayName ?? null, sourcePath: sourcePath.trim(), notes: notes.trim(), isDescribeMode })}
            disabled={busy || !cwd || languageKernels.length === 0}
            style={{
              ...buttonStyle,
              border: "1px solid rgba(37,99,235,0.45)",
              background: "rgba(37,99,235,0.12)",
              color: "var(--accent)",
              opacity: busy || !cwd ? 0.55 : 1,
              cursor: busy || !cwd ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "Launching..." : "Launch Workbench"}
          </button>
        </div>
      </div>
    </div>
  );
}
