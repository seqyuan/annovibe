"use client";

import { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { safeRedirectTarget } from "@/lib/safe-redirect";

const AUTH_CONFIG_INVALID_MESSAGE =
  "Authentication configuration is invalid. Fix web-auth.json and try again.";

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

type Step = "password" | "totp";

function LoginForm() {
  const [step, setStep] = useState<Step>("password");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [tempToken, setTempToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [configBroken, setConfigBroken] = useState(false);
  const searchParams = useSearchParams();
  const redirect = searchParams.get("redirect") ?? "/";

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/status")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { authConfigError?: boolean } | null) => {
        if (!cancelled && body?.authConfigError) setConfigBroken(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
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
      const body = await res.json() as {
        success?: boolean;
        step?: string;
        tempToken?: string;
        error?: string;
      };

      if (res.ok && body.success) {
        window.location.href = safeRedirectTarget(redirect);
        return;
      }

      if (res.ok && body.step === "totp" && body.tempToken) {
        setTempToken(body.tempToken);
        setStep("totp");
        return;
      }

      setError(body.error ?? "Login failed");
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  };

  const handleTOTPSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tempToken) return;
    const code = totpCode.trim() || recoveryCode.trim();
    if (!code) return;
    setLoading(true);
    setError(null);
    try {
      const bodyPayload: Record<string, string> = { tempToken };
      if (totpCode.trim()) bodyPayload.totpCode = totpCode.trim();
      else bodyPayload.recoveryCode = recoveryCode.trim();

      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const body = await res.json() as {
        success?: boolean;
        recoveryCodeUsed?: boolean;
        error?: string;
      };

      if (res.ok && body.success) {
        window.location.href = safeRedirectTarget(redirect);
        return;
      }

      setError(body.error ?? "Verification failed");
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  };

  const goBack = () => {
    setStep("password");
    setTempToken(null);
    setError(null);
    setTotpCode("");
    setRecoveryCode("");
  };

  const configNotice = configBroken ? (
    <div style={{
      fontSize: 12,
      color: "#ef4444",
      marginBottom: 12,
      padding: "6px 10px",
      background: "rgba(239,68,68,0.06)",
      borderRadius: 6,
    }}>
      {AUTH_CONFIG_INVALID_MESSAGE}
    </div>
  ) : null;

  // --- TOTP step ---
  if (step === "totp") {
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
            <div style={{ fontSize: 26, fontWeight: 750, color: "var(--text)", marginBottom: 4, letterSpacing: "-0.01em" }}>
              AnnoVibe
            </div>
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Two-factor authentication
            </div>
          </div>

          {configNotice}

          <form onSubmit={handleTOTPSubmit}>
            <label style={{ fontSize: 12, color: "var(--text-dim)", display: "block", marginBottom: 6 }}>
              Authenticator code
            </label>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              autoComplete="one-time-code"
              value={totpCode}
              onChange={(e) => {
                setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                setRecoveryCode("");
                if (error) setError(null);
              }}
              placeholder="000 000"
              autoFocus
              style={{
                width: "100%",
                padding: "10px 14px",
                fontSize: 18,
                fontFamily: "var(--font-mono), monospace",
                letterSpacing: "0.15em",
                textAlign: "center",
                background: "var(--bg)",
                border: `1px solid ${error ? "rgba(239,68,68,0.4)" : "var(--border)"}`,
                borderRadius: 8,
                color: "var(--text)",
                outline: "none",
                marginBottom: 16,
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
              disabled={loading || (totpCode.length < 6 && !recoveryCode.trim())}
              style={{
                width: "100%",
                padding: "10px 0",
                fontSize: 14,
                fontWeight: 600,
                background: (totpCode.length >= 6 || recoveryCode.trim()) ? "var(--accent)" : "var(--bg-hover)",
                color: (totpCode.length >= 6 || recoveryCode.trim()) ? "#fff" : "var(--text-dim)",
                border: "none",
                borderRadius: 8,
                cursor: (totpCode.length >= 6 || recoveryCode.trim()) ? "pointer" : "not-allowed",
                transition: "background 0.15s",
                marginBottom: 12,
              }}
            >
              {loading ? "Verifying…" : "Verify"}
            </button>
          </form>

          <details style={{ marginBottom: 12 }}>
            <summary style={{
              fontSize: 12,
              color: "var(--text-dim)",
              cursor: "pointer",
              userSelect: "none",
            }}>
              Can&apos;t access your authenticator?
            </summary>
            <div style={{ marginTop: 8 }}>
              <label style={{ fontSize: 12, color: "var(--text-dim)", display: "block", marginBottom: 4 }}>
                Enter a recovery code
              </label>
              <input
                type="text"
                value={recoveryCode}
                onChange={(e) => {
                  setRecoveryCode(e.target.value.trim());
                  setTotpCode("");
                  if (error) setError(null);
                }}
                placeholder="XXXX-XXXX-XXXX"
                style={{
                  width: "100%",
                  padding: "8px 12px",
                  fontSize: 13,
                  fontFamily: "var(--font-mono), monospace",
                  background: "var(--bg)",
                  border: `1px solid var(--border)`,
                  borderRadius: 6,
                  color: "var(--text)",
                  outline: "none",
                  marginBottom: 8,
                }}
              />
              <button
                type="button"
                disabled={loading || !recoveryCode.trim()}
                onClick={handleTOTPSubmit}
                style={{
                  width: "100%",
                  padding: "7px 0",
                  fontSize: 12,
                  fontWeight: 600,
                  background: recoveryCode.trim() ? "var(--accent)" : "var(--bg-hover)",
                  color: recoveryCode.trim() ? "#fff" : "var(--text-dim)",
                  border: "none",
                  borderRadius: 6,
                  cursor: recoveryCode.trim() ? "pointer" : "not-allowed",
                }}
              >
                Use recovery code
              </button>
            </div>
          </details>

          <button
            type="button"
            onClick={goBack}
            style={{
              width: "100%",
              padding: "8px 0",
              fontSize: 12,
              color: "var(--text-dim)",
              background: "transparent",
              border: "none",
              cursor: "pointer",
            }}
          >
            ← Back to password
          </button>
        </div>
      </div>
    );
  }

  // --- Password step (original UI) ---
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
          <div style={{ fontSize: 26, fontWeight: 750, color: "var(--text)", marginBottom: 4, letterSpacing: "-0.01em" }}>
            AnnoVibe
          </div>
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Enter password to continue
          </div>
        </div>

        {configNotice}

        <form onSubmit={handlePasswordSubmit}>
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
