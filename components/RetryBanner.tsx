"use client";

/**
 * The retry banner above the composer.
 *
 * Extracted from `ChatInput` for two reasons: the copy is owned by
 * `lib/provider-error.ts` (a closed template — the provider's raw payload must
 * never reach this line), and being a component makes it renderable in the
 * `/smoke` gallery so `npm run smoke:ui` can assert the payload stays collapsed.
 */

export interface RetryBannerInfo {
  attempt: number;
  maxAttempts: number;
  /** Friendly one-line reason produced by the classifier. */
  errorMessage?: string;
  /** Remedy, e.g. "Retrying automatically". */
  actionHint?: string;
  /** Raw provider payload — only ever rendered inside the disclosure. */
  errorDetail?: string;
}

export function RetryBanner({
  info,
  compact = false,
}: {
  info: RetryBannerInfo;
  compact?: boolean;
}) {
  return (
    <div
      data-testid="retry-banner"
      style={{
        marginBottom: compact ? 6 : 8,
        padding: compact ? "4px 8px" : "5px 10px",
        background: "rgba(234,179,8,0.08)",
        border: "1px solid rgba(234,179,8,0.25)",
        borderRadius: 6,
        fontSize: compact ? 11 : 12,
        color: "rgba(180,130,0,0.9)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
          <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
        </svg>
        <span data-testid="retry-banner-text" style={{ flex: 1, minWidth: 0 }}>
          Retrying ({info.attempt}/{info.maxAttempts})…{info.errorMessage && <span style={{ opacity: 0.7, marginLeft: 4 }}>— {info.errorMessage}</span>}
          {info.actionHint && (
            <span style={{ opacity: 0.65, marginLeft: 6 }}>· {info.actionHint}</span>
          )}
        </span>
      </div>
      {info.errorDetail && (
        <details style={{ marginTop: 3 }}>
          <summary style={{ cursor: "pointer", fontSize: 11, opacity: 0.8 }}>详情</summary>
          <pre
            data-testid="retry-banner-detail"
            style={{
              margin: "4px 0 0",
              padding: "6px 8px",
              maxHeight: 140,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              color: "var(--text-dim)",
            }}
          >
            {info.errorDetail}
          </pre>
        </details>
      )}
    </div>
  );
}
