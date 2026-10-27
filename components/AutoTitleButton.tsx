"use client";

import type { SessionInfo } from "@/lib/types";

export interface AutoNameStatus {
  kind: "idle" | "naming" | "success" | "error";
  message?: string;
}

interface Props {
  selectedSession: SessionInfo | null;
  autoNameStatus: AutoNameStatus;
  onAutoName: () => void;
}

/** Auto title button with naming/success/error feedback. */
export function AutoTitleButton({ selectedSession, autoNameStatus, onAutoName }: Props) {
  const hasMessages = Boolean(selectedSession && selectedSession.messageCount > 0);
  const naming = autoNameStatus.kind === "naming";
  const success = autoNameStatus.kind === "success";
  const error = autoNameStatus.kind === "error";
  const disabled = !selectedSession || !hasMessages || naming;
  const label = naming ? "Naming…" : success ? "Title updated" : error ? "Title failed" : "Auto title";
  const title = !selectedSession
    ? "No session selected"
    : !hasMessages
      ? "No messages yet"
      : error
        ? (autoNameStatus.message ?? "Title generation failed")
        : naming
          ? "Generating a title from the conversation…"
          : "Generate a title with the current model";

  return (
<button
  type="button"
  className="topbar-auto-title-button"
  onClick={() => { void onAutoName(); }}
  disabled={disabled}
  title={title}
  aria-label={label}
  style={{
    display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
    height: 28, padding: "0 9px",
    background: success ? "rgba(34,197,94,0.10)" : error ? "rgba(239,68,68,0.10)" : "var(--bg-panel)",
    border: `1px solid ${success ? "rgba(34,197,94,0.45)" : error ? "rgba(239,68,68,0.45)" : "var(--border)"}`,
    borderRadius: 7,
    cursor: disabled ? "not-allowed" : "pointer",
    color: success ? "rgba(34,197,94,0.95)" : error ? "#dc2626" : disabled ? "var(--text-dim)" : "var(--text-muted)",
    fontSize: 11,
    whiteSpace: "nowrap",
    transition: "color 0.1s, background 0.1s",
    opacity: disabled && !naming ? 0.55 : 1,
  }}
  onMouseEnter={(e) => {
    if (disabled) return;
    e.currentTarget.style.color = "var(--text)";
    e.currentTarget.style.background = "var(--bg-hover)";
  }}
  onMouseLeave={(e) => {
    e.currentTarget.style.color = success ? "rgba(34,197,94,0.95)" : error ? "#dc2626" : "var(--text-muted)";
    e.currentTarget.style.background = success ? "rgba(34,197,94,0.10)" : error ? "rgba(239,68,68,0.10)" : "var(--bg-panel)";
  }}
>
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
    <path d="M12 3v2" />
    <path d="M12 19v2" />
    <path d="M3 12h2" />
    <path d="M19 12h2" />
    <path d="m5.6 5.6 1.4 1.4" />
    <path d="m17 17 1.4 1.4" />
    <path d="m5.6 18.4 1.4-1.4" />
    <path d="m17 7 1.4-1.4" />
  </svg>
  <span className="topbar-auto-title-label">{label}</span>
</button>
  );
}
