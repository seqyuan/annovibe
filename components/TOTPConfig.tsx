"use client";

import { useState, useEffect, useCallback } from "react";
import QRCode from "qrcode";

// ---------- Types ----------

interface TOTPStatus {
  status: "disabled" | "pending" | "enabled";
  enabled: boolean;
  requireMode: "always" | "untrusted";
  trustedNetworks: string[];
  /** False when ANNOVIBE_TRUST_PROXY_HEADERS is not enabled: the client IP is unknown. */
  proxyHeaderTrusted?: boolean;
}

const DEFAULT_TRUSTED_NETWORKS = [
  "127.0.0.0/8",
  "::1",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
];

// ---------- Toggle ----------

function Toggle({ checked, onChange }: { checked: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      onClick={onChange}
      aria-pressed={checked}
      style={{
        width: 44,
        height: 24,
        borderRadius: 999,
        border: "none",
        padding: 0,
        cursor: "pointer",
        background: checked ? "var(--accent)" : "var(--border)",
        position: "relative",
        transition: "background 0.18s",
        flexShrink: 0,
      }}
    >
      <span
        style={{
          position: "absolute",
          top: 3,
          left: checked ? 23 : 3,
          width: 18,
          height: 18,
          borderRadius: "50%",
          background: "var(--bg)",
          boxShadow: "0 1px 4px rgba(0,0,0,0.22)",
          transition: "left 0.18s cubic-bezier(.4,0,.2,1)",
        }}
      />
    </button>
  );
}

// ---------- Radio group ----------

function RadioOption({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label
      style={{
        display: "flex", alignItems: "flex-start", gap: 10,
        padding: "10px 12px", borderRadius: 8,
        border: `1px solid ${checked ? "var(--accent)" : "var(--border)"}`,
        background: checked ? "rgba(37,99,235,0.04)" : "var(--bg)",
        cursor: "pointer", fontSize: 12,
      }}
    >
      <input
        type="radio"
        checked={checked}
        onChange={onChange}
        style={{ marginTop: 2, accentColor: "var(--accent)" }}
      />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 600, color: "var(--text)", lineHeight: 1.4 }}>{label}</div>
        <div style={{ color: "var(--text-dim)", lineHeight: 1.5, marginTop: 2 }}>{description}</div>
      </div>
    </label>
  );
}

// ---------- Main component ----------

export function TOTPConfig() {
  const [status, setStatus] = useState<TOTPStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [manualUri, setManualUri] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);

  // Scope controls
  const [requireMode, setRequireMode] = useState<"always" | "untrusted">("always");
  const [proxyHeaderTrusted, setProxyHeaderTrusted] = useState(true);
  const [trustedNetworks, setTrustedNetworks] = useState<string[]>(DEFAULT_TRUSTED_NETWORKS);
  const [newCidr, setNewCidr] = useState("");

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/totp");
      const data = await res.json() as TOTPStatus;
      setStatus(data);
      setRequireMode(data.requireMode ?? "always");
      setTrustedNetworks(data.trustedNetworks ?? DEFAULT_TRUSTED_NETWORKS);
      setProxyHeaderTrusted(data.proxyHeaderTrusted !== false);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const handleToggle = async () => {
    if (!status) return;
    setError(null);

    if (status.status === "enabled") {
      if (!disableCode || !/^\d{6}$/.test(disableCode)) {
        setError("Enter your 6-digit authenticator code to disable");
        return;
      }
      setPending(true);
      try {
        const res = await fetch("/api/auth/totp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "disable", code: disableCode }),
        });
        const data = await res.json() as { success?: boolean; error?: string };
        if (res.ok) {
          setStatus({ status: "disabled", enabled: false, requireMode: "always", trustedNetworks: DEFAULT_TRUSTED_NETWORKS });
          setDisableCode("");
          setQrDataUrl(null);
          setManualUri(null);
          setRecoveryCodes(null);
          setMessage("Two-factor authentication disabled");
        } else {
          setError(data.error ?? "Failed to disable");
        }
      } catch {
        setError("Network error");
      } finally {
        setPending(false);
      }
      return;
    }

    // Enable: start setup
    setPending(true);
    try {
      const res = await fetch("/api/auth/totp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "setup" }),
      });
      const data = await res.json() as { secret?: string; uri?: string; error?: string };
      if (res.ok && data.uri) {
        setManualUri(data.uri);
        const qr = await QRCode.toDataURL(data.uri, { width: 200, margin: 1 });
        setQrDataUrl(qr);
        setStatus({ status: "pending", enabled: false, requireMode, trustedNetworks });
        setMessage(null);
      } else {
        setError(data.error ?? "Failed to start setup");
      }
    } catch {
      setError("Network error");
    } finally {
      setPending(false);
    }
  };

  const handleVerifySetup = async () => {
    if (!verifyCode || !/^\d{6}$/.test(verifyCode)) {
      setError("Enter the 6-digit code from your authenticator app");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/totp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify-setup", code: verifyCode }),
      });
      const data = await res.json() as {
        success?: boolean;
        recoveryCodes?: string[];
        error?: string;
      };
      if (res.ok && data.success) {
        // Apply the current requireMode / trustedNetworks
        await fetch("/api/auth/totp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "set-require-mode", requireMode }),
        });
        await fetch("/api/auth/totp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "set-trusted-networks", trustedNetworks }),
        });

        setStatus({ status: "enabled", enabled: true, requireMode, trustedNetworks });
        setVerifyCode("");
        setQrDataUrl(null);
        setManualUri(null);
        if (data.recoveryCodes) {
          setRecoveryCodes(data.recoveryCodes);
        }
        setMessage("Two-factor authentication enabled!");
      } else {
        setError(data.error ?? "Invalid code");
      }
    } catch {
      setError("Network error");
    } finally {
      setPending(false);
    }
  };

  const handleCancel = async () => {
    setQrDataUrl(null);
    setManualUri(null);
    setVerifyCode("");
    setError(null);
    try {
      await fetch("/api/auth/totp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disable" }),
      });
      setStatus({ status: "disabled", enabled: false, requireMode: "always", trustedNetworks: DEFAULT_TRUSTED_NETWORKS });
    } catch {
      // ignore
    }
  };

  const dismissRecoveryCodes = () => {
    setRecoveryCodes(null);
    setMessage(null);
  };

  // Save scope settings (when TOTP is enabled)
  const saveRequireMode = useCallback(async (mode: "always" | "untrusted") => {
    setRequireMode(mode);
    if (status?.status === "enabled") {
      try {
        await fetch("/api/auth/totp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "set-require-mode", requireMode: mode }),
        });
        setStatus((prev) => prev ? { ...prev, requireMode: mode } : prev);
      } catch {
        setRequireMode(status.requireMode);
      }
    }
  }, [status]);

  const addCidr = useCallback(async () => {
    const cleaned = newCidr.trim();
    if (!cleaned || trustedNetworks.includes(cleaned)) return;
    // Basic CIDR validation
    const parts = cleaned.split("/");
    if (parts.length !== 2) { setError("Invalid CIDR format (e.g. 192.168.1.0/24)"); return; }
    const bits = parseInt(parts[1], 10);
    if (isNaN(bits) || bits < 0 || bits > 128) { setError("Invalid CIDR prefix length"); return; }

    setError(null);
    const updated = [...trustedNetworks, cleaned];
    setTrustedNetworks(updated);
    setNewCidr("");

    if (status?.status === "enabled") {
      try {
        await fetch("/api/auth/totp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "set-trusted-networks", trustedNetworks: updated }),
        });
        setStatus((prev) => prev ? { ...prev, trustedNetworks: updated } : prev);
      } catch {
        setTrustedNetworks(trustedNetworks);
      }
    }
  }, [newCidr, trustedNetworks, status]);

  const removeCidr = useCallback(async (cidr: string) => {
    const updated = trustedNetworks.filter((n) => n !== cidr);
    setTrustedNetworks(updated);

    if (status?.status === "enabled") {
      try {
        await fetch("/api/auth/totp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "set-trusted-networks", trustedNetworks: updated }),
        });
        setStatus((prev) => prev ? { ...prev, trustedNetworks: updated } : prev);
      } catch {
        setTrustedNetworks(trustedNetworks);
      }
    }
  }, [trustedNetworks, status]);

  if (loading) {
    return (
      <div style={{ padding: 20, fontSize: 13, color: "var(--text-muted)" }}>
        Loading…
      </div>
    );
  }

  return (
    <div style={{ height: "100%", overflowY: "auto", padding: 20 }}>
      <div style={{ maxWidth: 600, display: "flex", flexDirection: "column", gap: 16 }}>

        {/* Header with toggle */}
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: 16, border: "1px solid var(--border)", borderRadius: 8,
          background: "var(--bg-panel)",
        }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)", lineHeight: 1.35 }}>
              Two-Factor Authentication
            </div>
            <div style={{ marginTop: 4, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.55 }}>
              Require a time-based one-time code in addition to your password.
            </div>
          </div>
          <Toggle
            checked={status?.status === "enabled"}
            onChange={() => { /* handled by the explicit enable/disable buttons */ }}
          />
        </div>

        {/* Status badge */}
        {status && (
          <div style={{
            fontSize: 11,
            padding: "4px 10px",
            borderRadius: 999,
            background: status.status === "enabled"
              ? "rgba(34,197,94,0.12)"
              : status.status === "pending"
                ? "rgba(250,204,21,0.12)"
                : "var(--bg-hover)",
            color: status.status === "enabled"
              ? "#16a34a"
              : status.status === "pending"
                ? "#ca8a04"
                : "var(--text-dim)",
            display: "inline-flex",
            alignSelf: "flex-start",
            fontWeight: 600,
          }}>
            {status.status === "enabled" ? "● Active" : status.status === "pending" ? "◐ Setup in progress" : "○ Inactive"}
          </div>
        )}

        {/* Error / Message */}
        {error && (
          <div style={{
            fontSize: 12, color: "#ef4444", padding: "8px 12px",
            background: "rgba(239,68,68,0.06)", borderRadius: 6,
          }}>
            {error}
          </div>
        )}
        {message && !error && (
          <div style={{
            fontSize: 12, color: "#16a34a", padding: "8px 12px",
            background: "rgba(34,197,94,0.06)", borderRadius: 6,
          }}>
            {message}
          </div>
        )}

        {/* Pending: show QR code + verify */}
        {status?.status === "pending" && qrDataUrl && (
          <div style={{
            padding: 20, border: "1px solid var(--border)", borderRadius: 8,
            background: "var(--bg-panel)", display: "flex", flexDirection: "column",
            alignItems: "center", gap: 14,
          }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>
              Scan with your authenticator app
            </div>

            <div style={{
              background: "#fff", padding: 12, borderRadius: 8,
              border: "1px solid var(--border)",
            }}>
              {/* Runtime-generated data URLs cannot use Next's image optimizer. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qrDataUrl}
                alt="TOTP QR Code"
                style={{ display: "block", width: 200, height: 200 }}
              />
            </div>

            {manualUri && (
              <div style={{ fontSize: 11, color: "var(--text-dim)", textAlign: "center", maxWidth: 280 }}>
                <div style={{ marginBottom: 4 }}>Or enter this key manually:</div>
                <code style={{
                  fontSize: 11, fontFamily: "var(--font-mono), monospace",
                  wordBreak: "break-all", background: "var(--bg)",
                  padding: "4px 8px", borderRadius: 4,
                }}>
                  {manualUri.split("secret=")[1]?.split("&")[0] ?? "—"}
                </code>
              </div>
            )}

            <div style={{ width: "100%", maxWidth: 260 }}>
              <label style={{ fontSize: 12, color: "var(--text-dim)", display: "block", marginBottom: 6 }}>
                Enter the 6-digit code to verify
              </label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="000 000"
                  style={{
                    flex: 1,
                    padding: "8px 12px",
                    fontSize: 16,
                    fontFamily: "var(--font-mono), monospace",
                    letterSpacing: "0.12em",
                    textAlign: "center",
                    background: "var(--bg)",
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    color: "var(--text)",
                    outline: "none",
                  }}
                />
                <button
                  type="button"
                  disabled={pending || verifyCode.length !== 6}
                  onClick={handleVerifySetup}
                  style={{
                    padding: "8px 16px",
                    fontSize: 13,
                    fontWeight: 600,
                    background: verifyCode.length === 6 ? "var(--accent)" : "var(--bg-hover)",
                    color: verifyCode.length === 6 ? "#fff" : "var(--text-dim)",
                    border: "none",
                    borderRadius: 6,
                    cursor: verifyCode.length === 6 ? "pointer" : "not-allowed",
                  }}
                >
                  {pending ? "…" : "Verify"}
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCancel}
              style={{
                fontSize: 12, color: "var(--text-dim)", background: "none",
                border: "none", cursor: "pointer",
              }}
            >
              Cancel setup
            </button>
          </div>
        )}

        {/* Recovery codes display */}
        {recoveryCodes && recoveryCodes.length > 0 && (
          <div style={{
            padding: 20, border: "1px solid rgba(34,197,94,0.3)", borderRadius: 8,
            background: "rgba(34,197,94,0.04)",
          }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>
              Recovery codes
            </div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 12, lineHeight: 1.55 }}>
              Save these codes in a safe place. Each can be used once to sign in if you lose
              access to your authenticator app. They will not be shown again.
            </div>
            <div style={{
              display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 6,
              fontFamily: "var(--font-mono), monospace",
              fontSize: 12, color: "var(--text)",
            }}>
              {recoveryCodes.map((code, i) => (
                <code key={i} style={{
                  padding: "6px 10px", background: "var(--bg)",
                  borderRadius: 4, border: "1px solid var(--border)",
                }}>
                  {code}
                </code>
              ))}
            </div>
            <button
              type="button"
              onClick={dismissRecoveryCodes}
              style={{
                marginTop: 14, padding: "8px 18px", fontSize: 13, fontWeight: 600,
                background: "var(--accent)", color: "#fff", border: "none",
                borderRadius: 6, cursor: "pointer",
              }}
            >
              I&apos;ve saved these codes
            </button>
          </div>
        )}

        {/* Scope: requireMode + trusted networks (shown when enabled or pending) */}
        {(status?.status === "enabled" || status?.status === "pending") && !recoveryCodes && (
          <div style={{
            padding: 16, border: "1px solid var(--border)", borderRadius: 8,
            background: "var(--bg-panel)",
          }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)", marginBottom: 12 }}>
              Scope
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
              <RadioOption
                label="Require on all networks"
                description="TOTP code is always required during login, even from localhost or LAN."
                checked={requireMode === "always"}
                onChange={() => saveRequireMode("always")}
              />
              <RadioOption
                label="Skip on trusted networks"
                description="TOTP code is only required when signing in from outside localhost or LAN."
                checked={requireMode === "untrusted"}
                onChange={() => saveRequireMode("untrusted")}
              />
            </div>

            {/* Without a trusted proxy the client IP is unknown, and unknown means
                "ask for TOTP" — say so instead of letting the mode look active. */}
            {requireMode === "untrusted" && !proxyHeaderTrusted && (
              <div style={{
                marginBottom: 10, padding: "9px 12px", borderRadius: 8,
                border: "1px solid var(--border)", background: "var(--bg)",
                fontSize: 12, color: "var(--text-muted)", lineHeight: 1.6,
              }}>
                This mode needs a trusted reverse proxy: set
                {" "}<code style={{ fontFamily: "var(--font-mono), monospace" }}>ANNOVIBE_TRUST_PROXY_HEADERS=1</code>{" "}
                so annovibe can read the client IP. Without it the IP is unknown and
                TOTP is required for every sign-in, including localhost.
              </div>
            )}

            {/* Trusted networks editor (shown when "untrusted" is selected) */}
            {requireMode === "untrusted" && (
              <div style={{
                padding: "10px 12px", background: "var(--bg)",
                borderRadius: 8, border: "1px solid var(--border)",
              }}>
                <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 8, lineHeight: 1.5 }}>
                  Trusted CIDR blocks (TOTP will be skipped for requests from these IP ranges):
                </div>

                {/* Existing CIDR list */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                  {trustedNetworks.map((cidr) => (
                    <span key={cidr} style={{
                      display: "inline-flex", alignItems: "center", gap: 4,
                      padding: "3px 8px", borderRadius: 999,
                      background: "var(--bg-panel)", border: "1px solid var(--border)",
                      fontSize: 11, fontFamily: "var(--font-mono), monospace",
                      color: "var(--text)",
                    }}>
                      {cidr}
                      <button
                        type="button"
                        onClick={() => removeCidr(cidr)}
                        style={{
                          background: "none", border: "none", cursor: "pointer",
                          color: "var(--text-dim)", fontSize: 13, lineHeight: 1,
                          padding: 0,
                        }}
                        title="Remove"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>

                {/* Add new CIDR */}
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    type="text"
                    value={newCidr}
                    onChange={(e) => setNewCidr(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") addCidr(); }}
                    placeholder="e.g. 192.168.1.0/24"
                    style={{
                      flex: 1,
                      padding: "6px 10px",
                      fontSize: 12,
                      fontFamily: "var(--font-mono), monospace",
                      background: "var(--bg-panel)",
                      border: "1px solid var(--border)",
                      borderRadius: 6,
                      color: "var(--text)",
                      outline: "none",
                    }}
                  />
                  <button
                    type="button"
                    onClick={addCidr}
                    style={{
                      padding: "6px 12px",
                      fontSize: 12,
                      fontWeight: 600,
                      background: newCidr.trim() ? "var(--accent)" : "var(--bg-hover)",
                      color: newCidr.trim() ? "#fff" : "var(--text-dim)",
                      border: "none",
                      borderRadius: 6,
                      cursor: newCidr.trim() ? "pointer" : "not-allowed",
                    }}
                  >
                    Add
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Enabled: show disable option */}
        {status?.status === "enabled" && !recoveryCodes && (
          <div style={{
            padding: 16, border: "1px solid var(--border)", borderRadius: 8,
            background: "var(--bg-panel)",
          }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", marginBottom: 8 }}>
              Disable two-factor authentication
            </div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 12, lineHeight: 1.5 }}>
              Enter your current authenticator code to disable 2FA. This will make your account
              less secure.
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000 000"
                style={{
                  flex: 1,
                  padding: "8px 12px",
                  fontSize: 16,
                  fontFamily: "var(--font-mono), monospace",
                  letterSpacing: "0.12em",
                  textAlign: "center",
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  color: "var(--text)",
                  outline: "none",
                }}
              />
              <button
                type="button"
                disabled={pending || disableCode.length !== 6}
                onClick={handleToggle}
                style={{
                  padding: "8px 16px",
                  fontSize: 13,
                  fontWeight: 600,
                  background: disableCode.length === 6
                    ? "rgba(239,68,68,0.85)"
                    : "var(--bg-hover)",
                  color: disableCode.length === 6 ? "#fff" : "var(--text-dim)",
                  border: "none",
                  borderRadius: 6,
                  cursor: disableCode.length === 6 ? "pointer" : "not-allowed",
                }}
              >
                {pending ? "…" : "Disable 2FA"}
              </button>
            </div>
          </div>
        )}

        {/* Disabled: show enable button */}
        {status?.status === "disabled" && (
          <div style={{
            padding: 16, border: "1px solid var(--border)", borderRadius: 8,
            background: "var(--bg-panel)",
          }}>
            <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.55 }}>
              When enabled, you&apos;ll need to enter a 6-digit code from your authenticator
              app (Google Authenticator, Authy, 1Password, etc.) each time you sign in
              from a new browser or after your session expires.
            </div>
            <button
              type="button"
              disabled={pending}
              onClick={handleToggle}
              style={{
                marginTop: 14,
                padding: "8px 18px",
                fontSize: 13,
                fontWeight: 600,
                background: "var(--accent)",
                color: "#fff",
                border: "none",
                borderRadius: 6,
                cursor: "pointer",
                opacity: pending ? 0.6 : 1,
              }}
            >
              {pending ? "Setting up…" : "Set up authenticator"}
            </button>
          </div>
        )}

      </div>
    </div>
  );
}
