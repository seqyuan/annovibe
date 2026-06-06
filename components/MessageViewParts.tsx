"use client";

import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import { copyText } from "@/lib/clipboard";

interface MessageCopyButtonProps {
  text: string;
  title?: string;
  style?: CSSProperties;
}

interface AssistantMessageHeaderProps {
  provider?: string;
  model?: string;
  modelNames?: Record<string, string>;
  isStreaming?: boolean;
  estimatedTokens?: number;
  tps?: number | null;
}

interface MessageShellProps {
  children: ReactNode;
  hovered?: boolean;
  onHoverChange?: (hovered: boolean) => void;
  style?: CSSProperties;
}

interface MessageFooterProps {
  children: ReactNode;
  justify?: CSSProperties["justifyContent"];
  style?: CSSProperties;
}

interface MessageTimestampProps {
  children: ReactNode;
  alignEnd?: boolean;
  style?: CSSProperties;
}

interface MessageHoverRevealProps {
  children: ReactNode;
  visible: boolean;
  style?: CSSProperties;
}

interface MessageActionButtonProps {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  active?: boolean;
  style?: CSSProperties;
  onMouseEnterColor?: string;
  onMouseLeaveColor?: string;
}

interface UserMessageBubbleProps {
  children: ReactNode;
}

interface UserMessageMediaProps {
  children: ReactNode;
  hasBody?: boolean;
}

interface AssistantMessageBodyProps {
  children: ReactNode;
}

interface CustomMessageCardProps {
  children: ReactNode;
  accent?: "default" | "subagent";
}

interface CustomMessageIconRowProps {
  icon: ReactNode;
  children: ReactNode;
}

function getTpsBadgeColor(tps: number): string {
  if (tps >= 50) return "#53b3cb";
  if (tps >= 30) return "#9bc53d";
  if (tps >= 15) return "#f9c22e";
  return "#e01a4f";
}

export function MessageShell({
  children,
  hovered,
  onHoverChange,
  style,
}: MessageShellProps) {
  return (
    <div
      style={style}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
      data-message-hovered={hovered ? "true" : "false"}
    >
      {children}
    </div>
  );
}

export function MessageFooter({
  children,
  justify = "flex-start",
  style,
}: MessageFooterProps) {
  return (
    <div
      data-message-surface="footer"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: justify,
        gap: 6,
        marginTop: 4,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function MessageTimestamp({
  children,
  alignEnd = false,
  style,
}: MessageTimestampProps) {
  return (
    <span
      data-message-surface="timestamp"
      style={{
        fontSize: 10,
        color: "var(--text-dim)",
        marginLeft: alignEnd ? "auto" : undefined,
        ...style,
      }}
    >
      {children}
    </span>
  );
}

export function MessageHoverReveal({
  children,
  visible,
  style,
}: MessageHoverRevealProps) {
  return (
    <div
      style={{
        display: "flex",
        gap: 3,
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? "auto" : "none",
        transition: "opacity 0.12s",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function MessageActionButton({
  children,
  onClick,
  disabled = false,
  title,
  active = false,
  style,
  onMouseEnterColor = "var(--accent)",
  onMouseLeaveColor = "var(--text-dim)",
}: MessageActionButtonProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        padding: "3px 8px",
        height: 22,
        background: "none",
        border: "none",
        borderRadius: 5,
        color: active ? "var(--accent)" : "var(--text-dim)",
        cursor: disabled ? "not-allowed" : "pointer",
        fontSize: 11,
        fontWeight: 400,
        whiteSpace: "nowrap",
        transition: "color 0.12s",
        ...style,
      }}
      onMouseEnter={(e) => {
        if (!disabled) e.currentTarget.style.color = onMouseEnterColor;
      }}
      onMouseLeave={(e) => {
        if (!disabled) e.currentTarget.style.color = onMouseLeaveColor;
      }}
    >
      {children}
    </button>
  );
}

export function UserMessageRoot({
  children,
  hovered,
  onHoverChange,
}: Omit<MessageShellProps, "style">) {
  return (
    <MessageShell
      hovered={hovered}
      onHoverChange={onHoverChange}
      style={{
        marginBottom: 16,
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
      }}
    >
      {children}
    </MessageShell>
  );
}

export function UserMessageBubble({ children }: UserMessageBubbleProps) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 6, maxWidth: "85%" }}>
      <div
        style={{
          flex: 1,
          minWidth: 0,
          background: "var(--user-bg)",
          border: "1px solid rgba(59,130,246,0.2)",
          borderRadius: 12,
          padding: "8px 12px",
          fontSize: 14,
          lineHeight: 1.6,
          color: "var(--text)",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function UserMessageMedia({
  children,
  hasBody = false,
}: UserMessageMediaProps) {
  return (
    <div
      style={{
        display: "flex",
        gap: 6,
        flexWrap: "wrap",
        marginBottom: hasBody ? 8 : 0,
      }}
    >
      {children}
    </div>
  );
}

export function AssistantMessageRoot({
  children,
  hovered,
  onHoverChange,
}: Omit<MessageShellProps, "style">) {
  return (
    <MessageShell
      hovered={hovered}
      onHoverChange={onHoverChange}
      style={{ marginBottom: 16 }}
    >
      {children}
    </MessageShell>
  );
}

export function AssistantMessageBody({ children }: AssistantMessageBodyProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {children}
    </div>
  );
}

export function CustomMessageCard({
  children,
  accent = "default",
}: CustomMessageCardProps) {
  const isSubagent = accent === "subagent";
  return (
    <div
      data-message-surface="custom-card"
      data-message-accent={accent}
      style={{
        padding: "8px 14px",
        borderRadius: 8,
        border: `1px solid ${isSubagent ? "rgba(99,102,241,0.25)" : "var(--border)"}`,
        background: isSubagent ? "rgba(99,102,241,0.05)" : "var(--bg-panel)",
        fontSize: 13,
        lineHeight: 1.6,
        color: "var(--text-muted)",
      }}
    >
      {children}
    </div>
  );
}

export function CustomMessageIconRow({
  icon,
  children,
}: CustomMessageIconRowProps) {
  return (
    <div
      data-message-surface="custom-icon-row"
      style={{ display: "flex", alignItems: "flex-start", gap: 8 }}
    >
      <span style={{ flexShrink: 0, fontSize: 14 }}>{icon}</span>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}

export function MessageCopyButton({
  text,
  title = "Copy message",
  style,
}: MessageCopyButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    copyText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <button
      onClick={handleCopy}
      title={title}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        padding: "3px 8px",
        height: 22,
        background: "none",
        border: "none",
        borderRadius: 5,
        color: copied ? "var(--accent)" : "var(--text-dim)",
        cursor: "pointer",
        fontSize: 11,
        fontWeight: 400,
        whiteSpace: "nowrap",
        transition: "color 0.12s",
        ...style,
      }}
      onMouseEnter={(e) => {
        if (!copied) e.currentTarget.style.color = "var(--accent)";
      }}
      onMouseLeave={(e) => {
        if (!copied) e.currentTarget.style.color = "var(--text-dim)";
      }}
    >
      {copied ? (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function AssistantMessageHeader({
  provider,
  model,
  modelNames,
  isStreaming = false,
  estimatedTokens = 0,
  tps = null,
}: AssistantMessageHeaderProps) {
  const modelLabel = provider && model
    ? (modelNames?.[`${provider}:${model}`] ?? modelNames?.[model] ?? model)
    : null;

  return (
    <div
      style={{
        fontSize: 11,
        color: "var(--text-dim)",
        marginBottom: 4,
        display: "flex",
        alignItems: "center",
        gap: 6,
      }}
    >
      {modelLabel && <span>{modelLabel}</span>}
      {isStreaming && estimatedTokens > 0 && (
        <span
          style={{ display: "flex", alignItems: "center", gap: 4, color: "var(--text)" }}
          title="预估 token 数（流式接收中）"
        >
          <span style={{ display: "flex", alignItems: "center", gap: 2, fontSize: 11, fontWeight: 400 }}>
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="5" y1="1.5" x2="5" y2="8.5" />
              <polyline points="2 6 5 8.5 8 6" />
            </svg>
            {estimatedTokens}
          </span>
          {tps !== null && (
            <span
              style={{
                marginLeft: 6,
                padding: "1px 6px",
                borderRadius: 4,
                background: getTpsBadgeColor(tps),
                color: "#fff",
                fontSize: 11,
                fontWeight: 400,
              }}
            >
              {tps.toFixed(1)} t/s
            </span>
          )}
        </span>
      )}
    </div>
  );
}
