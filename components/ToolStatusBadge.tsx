"use client";

import type { ToolResultMessage } from "@/lib/types";

export type ToolStatus = "running" | "success" | "error" | "unknown";

export function deriveToolStatus(result: ToolResultMessage | undefined, isStreaming?: boolean): ToolStatus {
  if (result?.isError) return "error";
  if (result) return "success";
  return isStreaming ? "running" : "unknown";
}

export function getToolStatusColor(status: ToolStatus): string {
  if (status === "success") return "#16a34a";
  if (status === "error") return "#f87171";
  if (status === "running") return "#f59e0b";
  return "var(--text-dim)";
}

function getToolStatusLabel(status: ToolStatus): string {
  if (status === "success") return "Done";
  if (status === "error") return "Error";
  if (status === "running") return "Running";
  return "Unknown";
}

function StatusIcon({ status }: { status: ToolStatus }) {
  if (status === "running") {
    return (
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: 999,
          background: getToolStatusColor(status),
          animation: "pulse 1.2s ease-in-out infinite",
        }}
      />
    );
  }

  if (status === "success") {
    return (
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="20 6 9 17 4 12" />
      </svg>
    );
  }

  if (status === "error") {
    return (
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m18 6-12 12" />
        <path d="m6 6 12 12" />
      </svg>
    );
  }

  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5" />
      <path d="M12 16h.01" />
    </svg>
  );
}

export function ToolStatusBadge({ status }: { status: ToolStatus }) {
  const color = getToolStatusColor(status);
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        minHeight: 18,
        padding: "0 6px",
        borderRadius: 999,
        border: `1px solid color-mix(in srgb, ${color} 35%, transparent)`,
        background: `color-mix(in srgb, ${color} 10%, transparent)`,
        color,
        fontSize: 10,
        fontWeight: 600,
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
      title={getToolStatusLabel(status)}
    >
      <StatusIcon status={status} />
      <span>{getToolStatusLabel(status)}</span>
    </span>
  );
}
