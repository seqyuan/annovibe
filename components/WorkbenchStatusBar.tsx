"use client";

import type { ToolPreset } from "@/lib/tool-presets";

interface Props {
  sessionKind: "workbench" | "chat" | null | undefined;
  toolPreset: ToolPreset;
  initialSourcePath?: string | null;
  initialKernel?: "r" | "python" | null;
  isNew: boolean;
  isStreaming?: boolean;
  onResume: () => void;
  onDismiss: () => void;
}

function fileName(path: string): string {
  return path.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? path;
}

export function WorkbenchStatusBar({
  sessionKind,
  toolPreset,
  initialSourcePath,
  initialKernel,
  isNew,
  isStreaming = false,
  onResume,
  onDismiss,
}: Props) {
  if (isNew || sessionKind !== "workbench") return null;

  const sourceLabel = initialSourcePath ? fileName(initialSourcePath) : null;
  const isActive = toolPreset === "workbench";
  const actionLabel = isActive ? "Reload Initial Data" : "Resume Workbench";

  return (
    <div style={{
      display: "flex",
      alignItems: "center",
      gap: 10,
      padding: "8px 14px",
      background: "rgba(37,99,235,0.06)",
      borderBottom: "1px solid rgba(37,99,235,0.18)",
      fontSize: 12,
      flexShrink: 0,
    }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
        <path d="M4 19V5" />
        <path d="M4 19h16" />
        <path d="m7 16 3-5 4 3 4-7" />
      </svg>
      <span style={{ color: "var(--text)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        This is an <strong>{isActive ? "active" : "inactive"} Workbench</strong> session
        {sourceLabel && <span style={{ color: "var(--text-muted)" }}> · Source: <code style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--accent)" }}>{sourceLabel}</code></span>}
        {initialKernel && <span style={{ color: "var(--text-dim)" }}> · Kernel: {initialKernel.toUpperCase()}</span>}
      </span>
      <div style={{ flex: 1 }} />
      <button
        type="button"
        onClick={onDismiss}
        style={{
          border: "1px solid var(--border)",
          borderRadius: 6,
          padding: "2px 10px",
          height: 26,
          background: "var(--bg-panel)",
          color: "var(--text-muted)",
          cursor: "pointer",
          fontSize: 11,
        }}
      >
        Dismiss
      </button>
      <button
        type="button"
        onClick={onResume}
        disabled={isStreaming}
        title={isStreaming ? "Wait until the agent finishes before updating Workbench" : isActive ? "Reload the initial data source into the warm runtime" : "Restore Workbench tools and reload the initial data source"}
        style={{
          border: "1px solid rgba(37,99,235,0.45)",
          borderRadius: 6,
          padding: "2px 12px",
          height: 26,
          background: "rgba(37,99,235,0.12)",
          color: "var(--accent)",
          cursor: isStreaming ? "not-allowed" : "pointer",
          fontSize: 11,
          fontWeight: 600,
          opacity: isStreaming ? 0.55 : 1,
          whiteSpace: "nowrap",
        }}
      >
        {actionLabel}
      </button>
    </div>
  );
}
