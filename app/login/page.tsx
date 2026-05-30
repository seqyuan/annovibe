"use client";

import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg)" }}>
        <div style={{ color: "var(--text-muted)", fontSize: 14 }}>Loading…</div>
      </div>
    }>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const searchParams = useSearchParams();
  const redirect = searchParams.get("redirect") ?? "/";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        // Use hard navigation so SameSite=Lax cookie is sent on next request
        window.location.href = redirect;
      } else {
        const body = await res.json() as { error?: string };
        setError(body.error ?? "Login failed");
      }
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{
      minHeight: "100vh",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      background: "var(--bg)",
    }}>
      <div style={{
        width: 340,
        padding: "32px 28px",
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: 12,
        boxShadow: "0 4px 24px rgba(0,0,0,0.08)",
      }}>
        <div style={{ textAlign: "center", marginBottom: 24 }}>
          <div style={{ fontSize: 28, fontWeight: 700, color: "var(--text)", marginBottom: 4 }}>
            π<span style={{ fontSize: 20, marginLeft: 6 }}>pidex</span>
          </div>
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Enter password to continue
          </div>
        </div>

        <form onSubmit={handleSubmit}>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            autoFocus
            style={{
              width: "100%",
              padding: "10px 14px",
              fontSize: 14,
              background: "var(--bg)",
              border: `1px solid ${error ? "rgba(239,68,68,0.4)" : "var(--border)"}`,
              borderRadius: 8,
              color: "var(--text)",
              outline: "none",
              marginBottom: error ? 8 : 16,
            }}
            onFocus={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; }}
            onBlur={(e) => { e.currentTarget.style.borderColor = error ? "rgba(239,68,68,0.4)" : "var(--border)"; }}
          />

          {error && (
            <div style={{
              fontSize: 12,
              color: "#ef4444",
              marginBottom: 12,
              padding: "6px 10px",
              background: "rgba(239,68,68,0.06)",
              borderRadius: 6,
            }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !password.trim()}
            style={{
              width: "100%",
              padding: "10px 0",
              fontSize: 14,
              fontWeight: 600,
              background: password.trim() ? "var(--accent)" : "var(--bg-hover)",
              color: password.trim() ? "#fff" : "var(--text-dim)",
              border: "none",
              borderRadius: 8,
              cursor: password.trim() ? "pointer" : "not-allowed",
              transition: "background 0.15s",
            }}
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </div>
  );
}
