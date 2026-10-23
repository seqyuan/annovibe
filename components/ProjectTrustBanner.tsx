"use client";

import { useEffect, useState } from "react";

interface TrustStatus {
  cwd: string;
  requiresTrust: boolean;
  trusted: boolean;
  busy?: string[];
}

/**
 * Shown when the session cwd contains project-local pi resources
 * (`.pi/extensions`, project settings, `.agents/skills`) that have not been
 * trusted yet. Until the user trusts the project those resources stay dormant.
 */
export function ProjectTrustBanner({ cwd }: { cwd: string | null }) {
  const [status, setStatus] = useState<TrustStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restartNote, setRestartNote] = useState(false);

  useEffect(() => {
    if (!cwd) {
      setStatus(null);
      setError(null);
      setRestartNote(false);
      return;
    }
    const controller = new AbortController();
    setStatus(null);
    setError(null);
    setRestartNote(false);
    fetch(`/api/project-trust?cwd=${encodeURIComponent(cwd)}`, { signal: controller.signal })
      .then((res) => res.json())
      .then((data: TrustStatus) => {
        if (!data?.requiresTrust) return;
        setStatus(data);
      })
      .catch(() => {
        // Trust status is advisory in the UI; a failed probe must not block chat.
      });
    return () => controller.abort();
  }, [cwd]);

  if (!cwd || !status?.requiresTrust || status.trusted) return null;

  const handleTrust = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/project-trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const data = await res.json() as TrustStatus & { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setStatus({ ...data, requiresTrust: true, trusted: true });
      setRestartNote((data.busy?.length ?? 0) > 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        margin: "0 0 10px",
        padding: "9px 12px",
        border: "1px solid rgba(245,158,11,0.38)",
        background: "rgba(245,158,11,0.08)",
        borderRadius: 8,
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        fontSize: 12,
        lineHeight: 1.45,
      }}
    >
      <span aria-hidden style={{ fontSize: 14, lineHeight: 1.2 }}>⚠</span>
      <div style={{ flex: 1, minWidth: 0, color: "var(--text)" }}>
        <div style={{ fontWeight: 600, marginBottom: 2 }}>This project contains untrusted pi resources</div>
        <div style={{ color: "var(--text-muted)" }}>
          Project-local extensions, settings and skills stay disabled until you trust this directory.
          The decision is shared with the <code>pi</code> CLI.
        </div>
        {restartNote && (
          <div style={{ marginTop: 4, color: "var(--text-muted)" }}>
            A session is currently running. Trust is applied the next time it starts.
          </div>
        )}
        {error && (
          <div style={{ marginTop: 4, color: "#f87171" }}>{error}</div>
        )}
      </div>
      <button
        onClick={handleTrust}
        disabled={busy}
        style={{
          flexShrink: 0,
          padding: "4px 10px",
          fontSize: 11.5,
          fontWeight: 600,
          color: "var(--text)",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: 6,
          cursor: busy ? "default" : "pointer",
          opacity: busy ? 0.6 : 1,
        }}
      >
        {busy ? "Trusting…" : "Trust project"}
      </button>
    </div>
  );
}
