"use client";

import { useEffect, useMemo, useState } from "react";

type WorkbenchKernel = "r" | "python";

interface RuntimeSummary {
  totalBytes: number;
  currentSessionBytes: number;
  idleTimeoutLabel: string;
}

interface Props {
  cwd: string | null;
  parentSessionId: string | null;
  currentSessionTitle: string | null;
  runtime: RuntimeSummary;
  runtimeError?: string | null;
  busy?: boolean;
  onClose: () => void;
  onLaunch: (input: {
    kernel: WorkbenchKernel;
    sourcePath: string;
    notes: string;
    parentSessionId: string | null;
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
  parentSessionId,
  currentSessionTitle,
  runtime,
  runtimeError,
  busy = false,
  onClose,
  onLaunch,
  onReleaseCurrentRuntime,
  onOpenSettings,
}: Props) {
  const [kernel, setKernel] = useState<WorkbenchKernel>("r");
  const [sourcePath, setSourcePath] = useState("");
  const [notes, setNotes] = useState("");

  useEffect(() => {
    setSourcePath("");
    setNotes("");
    setKernel("r");
  }, [cwd, parentSessionId, currentSessionTitle]);

  const sessionHint = useMemo(() => {
    if (parentSessionId && currentSessionTitle) {
      return `Starts a dedicated child session from "${currentSessionTitle}".`;
    }
    return "Starts a dedicated Workbench session in the current project.";
  }, [currentSessionTitle, parentSessionId]);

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
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Sources</div>
            <label style={{ display: "grid", gap: 6 }}>
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Primary object or dataset path</span>
              <input
                value={sourcePath}
                onChange={(event) => setSourcePath(event.target.value)}
                placeholder={kernel === "r" ? "e.g. ./data/sample.rds or ./objects/integrated.qs" : "e.g. ./data/sample.h5ad"}
                style={{
                  width: "100%",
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
            </label>
            <label style={{ display: "grid", gap: 6 }}>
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
              <span>Current chat {formatBytes(runtime.currentSessionBytes)}</span>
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
            onClick={() => void onLaunch({ kernel, sourcePath: sourcePath.trim(), notes: notes.trim(), parentSessionId })}
            disabled={busy || !cwd}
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
