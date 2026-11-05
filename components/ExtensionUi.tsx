"use client";

import { useEffect, useRef, useState } from "react";
import type { SubagentSnapshotSummary } from "@/lib/subagent-widget";
import type {
  ExtensionDialogRequest,
  ExtensionNotice,
  ExtensionStatusItem,
  ExtensionWidgetItem,
} from "@/lib/types";

export function ExtensionStatusBar({
  statuses,
  widgets,
  subagent,
  onOpenSubagents,
}: {
  statuses: ExtensionStatusItem[];
  widgets: ExtensionWidgetItem[];
  /** Parsed `subagent-async` snapshot; rendered as one compact chip. */
  subagent?: SubagentSnapshotSummary | null;
  onOpenSubagents?: () => void;
}) {
  // `placement` is part of the extension contract: only `aboveEditor` widgets
  // belong in this strip. `belowEditor` ones are rendered by
  // `ExtensionBelowEditorBar` after the composer, so they really land below it
  // instead of piling into the same block.
  const above = widgets.filter((widget) => (widget.placement ?? "aboveEditor") !== "belowEditor");
  const hasSubagentChip = !!subagent?.text;
  if (statuses.length === 0 && above.length === 0 && !hasSubagentChip) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 6 }}>
      {statuses.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {statuses.map((status) => (
            <span
              key={status.key}
              title={status.key}
              style={{
                padding: "2px 7px",
                fontSize: 10.5,
                color: "var(--text-muted)",
                background: "var(--bg-panel)",
                border: "1px solid var(--border)",
                borderRadius: 999,
                whiteSpace: "nowrap",
              }}
            >
              {status.text}
            </span>
          ))}
        </div>
      )}
      {hasSubagentChip && subagent && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <button
            type="button"
            onClick={onOpenSubagents}
            disabled={!onOpenSubagents}
            title="Show subagent runs"
            style={{
              padding: "2px 8px",
              fontSize: 10.5,
              fontFamily: "var(--font-mono)",
              color: subagent.tone === "error" ? "#ef4444" : subagent.tone === "active" ? "var(--accent)" : "var(--text-muted)",
              background: "var(--bg-panel)",
              border: `1px solid ${subagent.tone === "error" ? "rgba(248,113,113,0.35)" : "var(--border)"}`,
              borderRadius: 999,
              whiteSpace: "nowrap",
              cursor: onOpenSubagents ? "pointer" : "default",
            }}
          >
            {subagent.text}
          </button>
        </div>
      )}
      {above.map((widget) => (
        <WidgetLines key={widget.key} widget={widget} />
      ))}
    </div>
  );
}

/** `placement: "belowEditor"` widgets — mounted after the composer. */
export function ExtensionBelowEditorBar({ widgets }: { widgets: ExtensionWidgetItem[] }) {
  const below = widgets.filter((widget) => widget.placement === "belowEditor");
  if (below.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
      {below.map((widget) => (
        <WidgetLines key={widget.key} widget={widget} />
      ))}
    </div>
  );
}

function WidgetLines({ widget }: { widget: ExtensionWidgetItem }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: "7px 9px",
        fontSize: 11,
        lineHeight: 1.45,
        color: "var(--text-muted)",
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: 6,
        overflow: "auto",
        maxHeight: 160,
        whiteSpace: "pre-wrap",
        fontFamily: "var(--font-mono)",
      }}
    >
      {widget.lines.join("\n")}
    </pre>
  );
}

export function ExtensionNotices({
  notices,
  onDismiss,
}: {
  notices: ExtensionNotice[];
  onDismiss: (id: string) => void;
}) {
  if (notices.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5, margin: "0 0 8px" }}>
      {notices.map((notice) => {
        const color = notice.type === "error" ? "#f87171" : notice.type === "warning" ? "#fbbf24" : "var(--text-muted)";
        return (
          <div
            key={notice.id}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              padding: "6px 9px",
              fontSize: 11.5,
              lineHeight: 1.45,
              color,
              background: "var(--bg-panel)",
              border: `1px solid ${notice.type === "error" ? "rgba(248,113,113,0.35)" : "var(--border)"}`,
              borderRadius: 6,
            }}
          >
            <span style={{ flex: 1, minWidth: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{notice.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(notice.id)}
              style={{
                flexShrink: 0,
                padding: 0,
                width: 18,
                height: 18,
                lineHeight: "16px",
                color: "var(--text-dim)",
                background: "none",
                border: "1px solid var(--border)",
                borderRadius: 4,
                cursor: "pointer",
              }}
              aria-label="Dismiss"
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

type DialogResponse = { value?: string } | { confirmed: boolean } | { cancelled: true };

export function ExtensionDialog({
  request,
  onRespond,
}: {
  request: ExtensionDialogRequest;
  onRespond: (id: string, response: DialogResponse) => void;
}) {
  const [value, setValue] = useState(request.prefill ?? "");
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setValue(request.prefill ?? "");
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onRespond(request.id, { cancelled: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [request, onRespond]);

  const cancel = () => onRespond(request.id, { cancelled: true });

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: "rgba(0,0,0,0.38)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        style={{
          width: 440,
          maxWidth: "100%",
          maxHeight: "80vh",
          overflow: "auto",
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: 10,
          boxShadow: "0 12px 40px rgba(0,0,0,0.28)",
          padding: 14,
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", marginBottom: 8, whiteSpace: "pre-wrap" }}>
          {request.title || "Extension request"}
        </div>

        {request.method === "confirm" && request.message && (
          <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.55, marginBottom: 12, whiteSpace: "pre-wrap" }}>
            {request.message}
          </div>
        )}

        {request.method === "select" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 12 }}>
            {(request.options ?? []).map((option, index) => (
              <button
                key={`${option}-${index}`}
                type="button"
                onClick={() => onRespond(request.id, { value: option })}
                style={{
                  padding: "7px 10px",
                  fontSize: 12,
                  textAlign: "left",
                  color: "var(--text)",
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  cursor: "pointer",
                }}
              >
                {option}
              </button>
            ))}
          </div>
        )}

        {(request.method === "input" || request.method === "editor") && (
          <div style={{ marginBottom: 12 }}>
            {request.method === "input" ? (
              <input
                ref={(node) => { inputRef.current = node; }}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onRespond(request.id, { value });
                }}
                placeholder={request.placeholder ?? ""}
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "7px 9px",
                  fontSize: 12,
                  color: "var(--text)",
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  outline: "none",
                }}
              />
            ) : (
              <textarea
                ref={(node) => { inputRef.current = node; }}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                rows={8}
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "7px 9px",
                  fontSize: 12,
                  lineHeight: 1.5,
                  color: "var(--text)",
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  resize: "vertical",
                  outline: "none",
                }}
              />
            )}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button
            type="button"
            onClick={cancel}
            style={{
              padding: "5px 11px",
              fontSize: 12,
              color: "var(--text-muted)",
              background: "none",
              border: "1px solid var(--border)",
              borderRadius: 6,
              cursor: "pointer",
            }}
          >
            Cancel
          </button>
          {request.method !== "select" && (
            <button
              type="button"
              onClick={() => (
                request.method === "confirm"
                  ? onRespond(request.id, { confirmed: true })
                  : onRespond(request.id, { value })
              )}
              style={{
                padding: "5px 12px",
                fontSize: 12,
                fontWeight: 600,
                color: "var(--text)",
                background: "var(--bg-hover)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                cursor: "pointer",
              }}
            >
              {request.method === "confirm" ? "Confirm" : "OK"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
