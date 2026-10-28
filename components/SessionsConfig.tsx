"use client";

import { useCallback, useEffect, useState } from "react";

interface ForkSettings {
  forkEnabled: boolean;
  forkSuggestEnabled: boolean;
  forkSuggestTokens: number;
  forkAutoTokens: number;
  forkMinMessages: number;
}

interface SettingsResponse {
  settings?: Partial<ForkSettings>;
  error?: string;
}

// Same ranges as lib/annovibe-settings.ts normalizeSettings()
const RANGES = {
  forkSuggestTokens: { min: 10_000, max: 900_000 },
  forkAutoTokens: { min: 20_000, max: 2_000_000 },
  forkMinMessages: { min: 5, max: 500 },
} as const;

const DEFAULTS: ForkSettings = {
  forkEnabled: false,
  forkSuggestEnabled: true,
  forkSuggestTokens: 180_000,
  forkAutoTokens: 400_000,
  forkMinMessages: 20,
};

function clamp(key: keyof typeof RANGES, value: number): number {
  const { min, max } = RANGES[key];
  if (!Number.isFinite(value)) return DEFAULTS[key];
  return Math.min(Math.max(Math.round(value), min), max);
}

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

function NumberField({
  label,
  hint,
  value,
  min,
  max,
  step,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6, padding: 14, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)", opacity: disabled ? 0.55 : 1 }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        style={{
          height: 30,
          padding: "0 9px",
          borderRadius: 6,
          border: "1px solid var(--border)",
          background: "var(--bg)",
          color: "var(--text)",
          fontSize: 12,
          outline: "none",
        }}
      />
      <span style={{ fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>{hint}</span>
    </label>
  );
}

const buttonBase: React.CSSProperties = {
  height: 30,
  padding: "0 13px",
  borderRadius: 6,
  border: "1px solid var(--border)",
  background: "var(--bg-panel)",
  color: "var(--text-muted)",
  cursor: "pointer",
  fontSize: 12,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 6,
  whiteSpace: "nowrap",
};

export function SessionsConfig({ onForkSettingsChanged }: { onForkSettingsChanged?: () => void }) {
  const [settings, setSettings] = useState<ForkSettings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: SettingsResponse) => {
        if (cancelled) return;
        const raw = data.settings ?? {};
        setSettings({
          forkEnabled: typeof raw.forkEnabled === "boolean" ? raw.forkEnabled : DEFAULTS.forkEnabled,
          forkSuggestEnabled: typeof raw.forkSuggestEnabled === "boolean" ? raw.forkSuggestEnabled : DEFAULTS.forkSuggestEnabled,
          forkSuggestTokens: typeof raw.forkSuggestTokens === "number" ? clamp("forkSuggestTokens", raw.forkSuggestTokens) : DEFAULTS.forkSuggestTokens,
          forkAutoTokens: typeof raw.forkAutoTokens === "number" ? clamp("forkAutoTokens", raw.forkAutoTokens) : DEFAULTS.forkAutoTokens,
          forkMinMessages: typeof raw.forkMinMessages === "number" ? clamp("forkMinMessages", raw.forkMinMessages) : DEFAULTS.forkMinMessages,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  const patch = useCallback((next: Partial<ForkSettings>) => {
    setSettings((cur) => ({ ...cur, ...next }));
    setDirty(true);
    setSaved(false);
    setError(null);
  }, []);

  const save = useCallback(async () => {
    const payload: ForkSettings = {
      forkEnabled: settings.forkEnabled,
      forkSuggestEnabled: settings.forkSuggestEnabled,
      forkSuggestTokens: clamp("forkSuggestTokens", settings.forkSuggestTokens),
      forkAutoTokens: clamp("forkAutoTokens", settings.forkAutoTokens),
      forkMinMessages: clamp("forkMinMessages", settings.forkMinMessages),
    };
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: payload }),
      });
      const data = (await res.json().catch(() => ({}))) as SettingsResponse;
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      const raw = data.settings ?? {};
      setSettings({
        forkEnabled: typeof raw.forkEnabled === "boolean" ? raw.forkEnabled : payload.forkEnabled,
        forkSuggestEnabled: typeof raw.forkSuggestEnabled === "boolean" ? raw.forkSuggestEnabled : payload.forkSuggestEnabled,
        forkSuggestTokens: typeof raw.forkSuggestTokens === "number" ? clamp("forkSuggestTokens", raw.forkSuggestTokens) : payload.forkSuggestTokens,
        forkAutoTokens: typeof raw.forkAutoTokens === "number" ? clamp("forkAutoTokens", raw.forkAutoTokens) : payload.forkAutoTokens,
        forkMinMessages: typeof raw.forkMinMessages === "number" ? clamp("forkMinMessages", raw.forkMinMessages) : payload.forkMinMessages,
      });
      setDirty(false);
      setSaved(true);
      onForkSettingsChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [settings, onForkSettingsChanged]);

  return (
    <div style={{ height: "100%", overflowY: "auto", padding: 20 }}>
      <div style={{ maxWidth: 720, display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 18, padding: 16, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)", lineHeight: 1.35 }}>Fork suggestion</div>
            <div style={{ marginTop: 5, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.55 }}>
              Shows a “Fork 新会话” button when the context reaches the threshold. Nothing is created until you click it and confirm. On by default.
            </div>
          </div>
          <Toggle checked={settings.forkSuggestEnabled} onChange={() => patch({ forkSuggestEnabled: !settings.forkSuggestEnabled })} />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
          <NumberField
            label="Suggest at (tokens)"
            hint="Show the suggestion once input tokens reach this value."
            value={settings.forkSuggestTokens}
            min={RANGES.forkSuggestTokens.min}
            max={RANGES.forkSuggestTokens.max}
            step={10_000}
            disabled={loading}
            onChange={(value) => patch({ forkSuggestTokens: value })}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 18, padding: 16, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)", lineHeight: 1.35 }}>Auto-fork long sessions</div>
            <div style={{ marginTop: 5, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.55 }}>
              Creates a new child session with a short summary automatically when the context crosses the threshold while idle. This is off by default; the suggestion and manual “Fork from here” remain available.
            </div>
          </div>
          <Toggle checked={settings.forkEnabled} onChange={() => patch({ forkEnabled: !settings.forkEnabled })} />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
          <NumberField
            label="Auto-fork at (tokens)"
            hint="Fork automatically once input tokens reach this value while idle."
            value={settings.forkAutoTokens}
            min={RANGES.forkAutoTokens.min}
            max={RANGES.forkAutoTokens.max}
            step={10_000}
            disabled={loading}
            onChange={(value) => patch({ forkAutoTokens: value })}
          />
          <NumberField
            label="Minimum messages"
            hint="Keep auto-fork off for short sessions."
            value={settings.forkMinMessages}
            min={RANGES.forkMinMessages.min}
            max={RANGES.forkMinMessages.max}
            step={1}
            disabled={loading}
            onChange={(value) => patch({ forkMinMessages: value })}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy || loading || !dirty}
            style={{
              ...buttonBase,
              background: "var(--accent)",
              borderColor: "var(--accent)",
              color: "#fff",
              opacity: busy || loading || !dirty ? 0.55 : 1,
              cursor: busy || loading || !dirty ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "Saving..." : "Save"}
          </button>
          {saved && !dirty && <span style={{ fontSize: 12, color: "var(--accent)" }}>Saved. The current chat picks these up immediately.</span>}
          {error && <span style={{ fontSize: 12, color: "#f87171" }}>{error}</span>}
        </div>
      </div>
    </div>
  );
}
