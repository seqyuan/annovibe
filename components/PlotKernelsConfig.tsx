"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type KernelLanguage = "python" | "r";

interface KernelEntry {
  id: string;
  language: KernelLanguage;
  command: string;
  args: string[];
  displayName: string;
  env: Record<string, string>;
  isDefault: boolean;
  isProjectSelected: boolean;
  isEffective: boolean;
}

interface PlotKernelsState {
  kernels: KernelEntry[];
  defaultKernel: Partial<Record<KernelLanguage, string>>;
  selectedKernels: Partial<Record<KernelLanguage, string>>;
  scanCache?: {
    lastScan?: string;
    scannedKernels?: string[];
  };
  paths: {
    global: string;
    project: string | null;
  };
}

interface SaveResponse extends PlotKernelsState {
  success?: boolean;
  error?: string;
  added?: KernelEntry[];
  skipped?: number;
  errors?: string[];
}

interface SettingsResponse {
  settings?: {
    plotIdleTimeoutMs?: number;
    saveFormat?: string;
    saveDpi?: number;
    saveWidth?: number;
    saveHeight?: number;
  };
  error?: string;
}

interface KernelDraft {
  id: string;
  language: KernelLanguage;
  displayName: string;
  command: string;
  argsText: string;
  envText: string;
}

const DEFAULT_PLOT_IDLE_TIMEOUT_MS = 48 * 60 * 60 * 1000;

const IDLE_TIMEOUT_OPTIONS = [
  { label: "30m", value: 30 * 60 * 1000 },
  { label: "2h", value: 2 * 60 * 60 * 1000 },
  { label: "6h", value: 6 * 60 * 60 * 1000 },
  { label: "24h", value: 24 * 60 * 60 * 1000 },
  { label: "48h", value: DEFAULT_PLOT_IDLE_TIMEOUT_MS },
  { label: "Never", value: 0 },
] as const;

function shortPath(path: string | null): string {
  if (!path) return "";
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function formatIdleTimeout(ms: number): string {
  if (ms <= 0) return "never";
  const minutes = ms / 60 / 1000;
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hours = minutes / 60;
  if (Number.isInteger(hours)) return `${hours}h`;
  return `${hours.toFixed(1)}h`;
}

function formatDate(value: string | undefined): string {
  if (!value) return "never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function defaultDraft(language: KernelLanguage): KernelDraft {
  return {
    id: "",
    language,
    displayName: "",
    command: language === "python" ? "python3" : "R",
    argsText: JSON.stringify(language === "python" ? ["-u"] : ["--slave", "--vanilla"]),
    envText: "{}",
  };
}

function draftFromKernel(kernel: KernelEntry): KernelDraft {
  return {
    id: kernel.id,
    language: kernel.language,
    displayName: kernel.displayName,
    command: kernel.command,
    argsText: JSON.stringify(kernel.args),
    envText: JSON.stringify(kernel.env, null, 2),
  };
}

function parseDraft(draft: KernelDraft) {
  const args = JSON.parse(draft.argsText || "[]") as unknown;
  const env = JSON.parse(draft.envText || "{}") as unknown;
  if (!Array.isArray(args)) throw new Error("Args must be a JSON array");
  if (!env || typeof env !== "object" || Array.isArray(env)) throw new Error("Env must be a JSON object");
  return {
    language: draft.language,
    command: draft.command.trim(),
    displayName: draft.displayName.trim(),
    args: args.map((arg) => String(arg)),
    env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, String(value)])),
  };
}

const buttonBase: React.CSSProperties = {
  height: 30,
  padding: "0 11px",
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

const inputBase: React.CSSProperties = {
  width: "100%",
  minWidth: 0,
  padding: "7px 9px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
  outline: "none",
  fontFamily: "var(--font-mono)",
};

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
      <span style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 500 }}>{label}</span>
      {children}
    </label>
  );
}

export function PlotKernelsConfig({ cwd }: { cwd: string | null }) {
  const [language, setLanguage] = useState<KernelLanguage>("python");
  const [state, setState] = useState<PlotKernelsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<"view" | "new" | "edit">("view");
  const [draft, setDraft] = useState<KernelDraft>(() => defaultDraft("python"));
  const [idleTimeoutMs, setIdleTimeoutMs] = useState(DEFAULT_PLOT_IDLE_TIMEOUT_MS);
  const [saveFormat, setSaveFormat] = useState<"pdf" | "png" | "svg">("pdf");
  const [saveDpi, setSaveDpi] = useState(300);
  const [saveWidth, setSaveWidth] = useState(800);
  const [saveHeight, setSaveHeight] = useState(600);
  const [settingsBusy, setSettingsBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
      const res = await fetch(`/api/plot-kernels${query}`);
      const data = await res.json() as SaveResponse;
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setState(data);
      setWarnings([]);
      setNotice(null);
      setSelectedId((current) => {
        if (current && data.kernels.some((kernel) => kernel.id === current)) return current;
        const effective = data.kernels.find((kernel) => kernel.language === language && kernel.isEffective);
        return effective?.id ?? data.kernels.find((kernel) => kernel.language === language)?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cwd, language]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings")
      .then((res) => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
      .then((data: SettingsResponse) => {
        if (!cancelled && typeof data.settings?.plotIdleTimeoutMs === "number") {
          setIdleTimeoutMs(data.settings.plotIdleTimeoutMs);
        }
        if (!cancelled) {
          if (typeof data.settings?.saveFormat === "string" && ["pdf","png","svg"].includes(data.settings.saveFormat)) setSaveFormat(data.settings.saveFormat as "pdf"|"png"|"svg");
          if (typeof data.settings?.saveDpi === "number") setSaveDpi(data.settings.saveDpi);
          if (typeof data.settings?.saveWidth === "number") setSaveWidth(data.settings.saveWidth);
          if (typeof data.settings?.saveHeight === "number") setSaveHeight(data.settings.saveHeight);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const kernels = useMemo(
    () => (state?.kernels ?? []).filter((kernel) => kernel.language === language),
    [language, state?.kernels],
  );
  const selectedKernel = kernels.find((kernel) => kernel.id === selectedId) ?? null;

  useEffect(() => {
    if (mode === "new") {
      setDraft(defaultDraft(language));
      return;
    }
    const next = selectedKernel ?? kernels.find((kernel) => kernel.isEffective) ?? kernels[0] ?? null;
    if (next) {
      if (selectedId !== next.id) setSelectedId(next.id);
      setDraft(draftFromKernel(next));
      setMode("view");
    } else {
      setSelectedId(null);
      setDraft(defaultDraft(language));
      setMode("new");
    }
    // Keep this keyed to language and the selected row; draft edits are managed separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, state?.kernels]);

  const post = useCallback(async (body: Record<string, unknown>, busyLabel: string) => {
    setBusy(busyLabel);
    setError(null);
    setNotice(null);
    setWarnings([]);
    try {
      const res = await fetch("/api/plot-kernels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, ...body }),
      });
      const data = await res.json() as SaveResponse;
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setState(data);
      setWarnings(data.errors ?? []);
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(null);
    }
  }, [cwd]);

  const scan = useCallback(async (scope: KernelLanguage | "all") => {
    const data = await post({
      action: "scan",
      ...(scope === "all" ? {} : { language: scope }),
    }, "scan");
    if (!data) return;
    setNotice(`Scan added ${data.added?.length ?? 0} kernel${(data.added?.length ?? 0) === 1 ? "" : "s"}${data.skipped ? `, skipped ${data.skipped} existing` : ""}.`);
  }, [post]);

  const selectProject = useCallback(async (kernel: KernelEntry) => {
    const data = await post({ action: "select", language: kernel.language, kernelId: kernel.id }, "select");
    if (data) setNotice(`Selected ${kernel.displayName} for this project.`);
  }, [post]);

  const setDefault = useCallback(async (kernel: KernelEntry) => {
    const data = await post({ action: "setDefault", language: kernel.language, kernelId: kernel.id }, "default");
    if (data) setNotice(`Set ${kernel.displayName} as global default.`);
  }, [post]);

  const saveDraft = useCallback(async () => {
    const kernelId = draft.id.trim();
    if (!kernelId) {
      setError("Kernel ID is required");
      return;
    }
    try {
      const kernel = parseDraft(draft);
      if (!kernel.command) throw new Error("Command is required");
      const data = await post({
        action: mode === "new" ? "add" : "edit",
        kernelId,
        kernel,
      }, "save");
      if (!data) return;
      setSelectedId(kernelId);
      setMode("view");
      setNotice(mode === "new" ? "Kernel added." : "Kernel saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [draft, mode, post]);

  const deleteKernel = useCallback(async (kernel: KernelEntry) => {
    const data = await post({ action: "delete", kernelId: kernel.id }, "delete");
    if (!data) return;
    const next = data.kernels.find((item) => item.language === language && item.isEffective)
      ?? data.kernels.find((item) => item.language === language)
      ?? null;
    setSelectedId(next?.id ?? null);
    setMode(next ? "view" : "new");
    setNotice("Kernel deleted.");
  }, [language, post]);

  const startAdd = () => {
    setMode("new");
    setSelectedId(null);
    setDraft(defaultDraft(language));
    setError(null);
    setNotice(null);
  };

  const startEdit = (kernel: KernelEntry) => {
    setMode("edit");
    setSelectedId(kernel.id);
    setDraft(draftFromKernel(kernel));
    setError(null);
    setNotice(null);
  };

  const saveIdleTimeout = useCallback(async (value: number) => {
    const previous = idleTimeoutMs;
    setIdleTimeoutMs(value);
    setSettingsBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: { plotIdleTimeoutMs: value } }),
      });
      const data = await res.json() as SettingsResponse;
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (typeof data.settings?.plotIdleTimeoutMs === "number") {
        setIdleTimeoutMs(data.settings.plotIdleTimeoutMs);
        setNotice(`Workbench idle timeout set to ${formatIdleTimeout(data.settings.plotIdleTimeoutMs)}.`);
      }
    } catch (err) {
      setIdleTimeoutMs(previous);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSettingsBusy(false);
    }
  }, [idleTimeoutMs]);

  const saveSaveDefaults = useCallback(async () => {
    setSettingsBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: { saveFormat, saveDpi, saveWidth, saveHeight } }),
      });
      const data = await res.json() as SettingsResponse;
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setNotice("Save defaults updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSettingsBusy(false);
    }
  }, [saveFormat, saveDpi, saveWidth, saveHeight]);

  return (
    <div style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <div style={{ flexShrink: 0, padding: "12px 16px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)" }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>Workbench Runtime</div>
        <div style={{ marginTop: 4, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
          Manage the warm R/Python kernels used by Workbench sessions and iterative analysis turns.
        </div>
      </div>
      <div style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--border)", flexWrap: "wrap" }}>
        <div style={{ display: "flex", padding: 2, border: "1px solid var(--border)", borderRadius: 7, background: "var(--bg-panel)" }}>
          {(["python", "r"] as const).map((item) => {
            const active = language === item;
            return (
              <button
                key={item}
                type="button"
                onClick={() => setLanguage(item)}
                style={{
                  height: 26,
                  padding: "0 12px",
                  border: "none",
                  borderRadius: 5,
                  background: active ? "var(--bg)" : "transparent",
                  color: active ? "var(--text)" : "var(--text-muted)",
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: active ? 600 : 500,
                }}
              >
                {item === "python" ? "Python" : "R"}
              </button>
            );
          })}
        </div>
        <button type="button" onClick={() => void scan(language)} disabled={!!busy} style={{ ...buttonBase, opacity: busy ? 0.55 : 1 }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a9 9 0 0 1-15.3 6.4" />
            <path d="M3 12A9 9 0 0 1 18.3 5.6" />
            <path d="M18 2v4h4" />
            <path d="M6 22v-4H2" />
          </svg>
          {busy === "scan" ? "Scanning..." : `Scan ${language === "python" ? "Python" : "R"}`}
        </button>
        <button type="button" onClick={() => void scan("all")} disabled={!!busy} style={{ ...buttonBase, opacity: busy ? 0.55 : 1 }}>
          Scan all
        </button>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" }}>
          <span style={{ color: "var(--text-dim)", fontSize: 11 }}>Idle</span>
          <div style={{ display: "flex", padding: 2, border: "1px solid var(--border)", borderRadius: 7, background: "var(--bg-panel)" }}>
            {IDLE_TIMEOUT_OPTIONS.map((option) => {
              const active = idleTimeoutMs === option.value;
              return (
                <button
                  key={option.label}
                  type="button"
                  onClick={() => { if (!active) void saveIdleTimeout(option.value); }}
                  disabled={settingsBusy}
                  title={`Close inactive Workbench kernels after ${formatIdleTimeout(option.value)}`}
                  style={{
                    height: 24,
                    padding: "0 8px",
                    border: "none",
                    borderRadius: 5,
                    background: active ? "var(--bg)" : "transparent",
                    color: active ? "var(--accent)" : "var(--text-muted)",
                    cursor: settingsBusy ? "default" : "pointer",
                    fontSize: 11,
                    fontWeight: active ? 700 : 500,
                    opacity: settingsBusy ? 0.65 : 1,
                  }}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        <button type="button" onClick={startAdd} style={{ ...buttonBase, marginLeft: "auto", color: "var(--accent)" }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          Add kernel
        </button>
      </div>

      <div style={{ flexShrink: 0, padding: "10px 16px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>Save defaults</span>
        <span style={{ color: "var(--text-dim)", fontSize: 11 }}>Format</span>
        <div style={{ display: "flex", padding: 2, border: "1px solid var(--border)", borderRadius: 7, background: "var(--bg-panel)" }}>
          {(["pdf", "png", "svg"] as const).map((fmt) => {
            const active = saveFormat === fmt;
            return (
              <button key={fmt} type="button" onClick={() => setSaveFormat(fmt)}
                style={{ height: 24, padding: "0 8px", border: "none", borderRadius: 5, background: active ? "var(--bg)" : "transparent", color: active ? "var(--accent)" : "var(--text-muted)", cursor: "pointer", fontSize: 11, fontWeight: active ? 700 : 500 }}>
                {fmt.toUpperCase()}
              </button>
            );
          })}
        </div>
        <span style={{ color: "var(--text-dim)", fontSize: 11 }}>DPI</span>
        <input type="number" value={saveDpi} onChange={(e) => setSaveDpi(Number(e.target.value) || 300)} min={72} max={1200}
          style={{ width: 60, height: 26, padding: "0 6px", fontSize: 11, border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg-panel)", color: "var(--text)" }} />
        <span style={{ color: "var(--text-dim)", fontSize: 11 }}>W</span>
        <input type="number" value={saveWidth} onChange={(e) => setSaveWidth(Number(e.target.value) || 800)} min={100} max={8000}
          style={{ width: 65, height: 26, padding: "0 6px", fontSize: 11, border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg-panel)", color: "var(--text)" }} />
        <span style={{ color: "var(--text-dim)", fontSize: 11 }}>H</span>
        <input type="number" value={saveHeight} onChange={(e) => setSaveHeight(Number(e.target.value) || 600)} min={100} max={8000}
          style={{ width: 65, height: 26, padding: "0 6px", fontSize: 11, border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg-panel)", color: "var(--text)" }} />
        <button type="button" onClick={() => void saveSaveDefaults()} disabled={settingsBusy}
          style={{ ...buttonBase, background: "var(--accent)", borderColor: "var(--accent)", color: "#fff", opacity: settingsBusy ? 0.6 : 1 }}>
          {settingsBusy ? "Saving..." : "Save"}
        </button>
      </div>

      {(error || notice || warnings.length > 0) && (
        <div style={{ flexShrink: 0, padding: "8px 16px", borderBottom: "1px solid var(--border)", fontSize: 12, lineHeight: 1.5 }}>
          {error && <div style={{ color: "#f87171" }}>{error}</div>}
          {notice && <div style={{ color: "var(--text-muted)" }}>{notice}</div>}
          {warnings.map((warning) => (
            <div key={warning} style={{ color: "rgba(234,179,8,0.95)" }}>{warning}</div>
          ))}
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
        <div style={{ width: 290, flexShrink: 0, borderRight: "1px solid var(--border)", background: "var(--bg-panel)", display: "flex", flexDirection: "column", minHeight: 0 }}>
          <div style={{ padding: "8px 10px", borderBottom: "1px solid var(--border)", fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>
            <div>Global: <code style={{ fontFamily: "var(--font-mono)", wordBreak: "break-all" }}>{shortPath(state?.paths.global ?? "")}</code></div>
            {cwd && <div>Project: <code style={{ fontFamily: "var(--font-mono)", wordBreak: "break-all" }}>{shortPath(state?.paths.project ?? "")}</code></div>}
            {!cwd && <div>Project selection requires an active cwd.</div>}
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "8px 6px" }}>
            {loading ? (
              <div style={{ padding: "10px 8px", color: "var(--text-muted)", fontSize: 12 }}>Loading...</div>
            ) : kernels.length === 0 ? (
              <div style={{ padding: "10px 8px", color: "var(--text-dim)", fontSize: 12 }}>No kernels found</div>
            ) : kernels.map((kernel) => {
              const active = selectedId === kernel.id && mode !== "new";
              return (
                <button
                  key={kernel.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(kernel.id);
                    setMode("view");
                    setDraft(draftFromKernel(kernel));
                    setError(null);
                    setNotice(null);
                  }}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 9px",
                    border: "none",
                    borderRadius: 6,
                    background: active ? "var(--bg-selected)" : "transparent",
                    color: "var(--text)",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                  onMouseEnter={(event) => { if (!active) event.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(event) => { if (!active) event.currentTarget.style.background = "transparent"; }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: kernel.isEffective ? "var(--accent)" : "var(--border)",
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span style={{ display: "block", color: "var(--text)", fontSize: 12, fontWeight: active ? 600 : 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {kernel.displayName}
                    </span>
                    <span style={{ display: "block", color: "var(--text-dim)", fontSize: 10, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {kernel.id}
                    </span>
                  </span>
                  {(kernel.isProjectSelected || kernel.isDefault) && (
                    <span style={{ flexShrink: 0, display: "flex", gap: 3 }}>
                      {kernel.isProjectSelected && <span title="Project selected" style={{ fontSize: 9, color: "var(--accent)", border: "1px solid rgba(37,99,235,0.35)", borderRadius: 4, padding: "1px 4px" }}>P</span>}
                      {kernel.isDefault && <span title="Global default" style={{ fontSize: 9, color: "var(--text-muted)", border: "1px solid var(--border)", borderRadius: 4, padding: "1px 4px" }}>D</span>}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div style={{ padding: "8px 10px", borderTop: "1px solid var(--border)", color: "var(--text-dim)", fontSize: 11 }}>
            Last scan: {formatDate(state?.scanCache?.lastScan)}
          </div>
        </div>

        <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: "auto", padding: 18 }}>
          {mode === "view" && selectedKernel ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 760 }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <h3 style={{ margin: 0, color: "var(--text)", fontSize: 15, lineHeight: 1.3 }}>{selectedKernel.displayName}</h3>
                  {selectedKernel.isEffective && <span style={{ fontSize: 10, color: "var(--accent)", border: "1px solid rgba(37,99,235,0.35)", borderRadius: 4, padding: "1px 5px" }}>active</span>}
                </div>
                <div style={{ marginTop: 5, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)" }}>{selectedKernel.id}</div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
                <Field label="Command">
                  <input readOnly value={selectedKernel.command} style={{ ...inputBase, color: "var(--text-muted)" }} />
                </Field>
                <Field label="Args">
                  <input readOnly value={JSON.stringify(selectedKernel.args)} style={{ ...inputBase, color: "var(--text-muted)" }} />
                </Field>
              </div>

              <Field label="Environment">
                <textarea readOnly value={JSON.stringify(selectedKernel.env, null, 2)} rows={5} style={{ ...inputBase, resize: "vertical", color: "var(--text-muted)" }} />
              </Field>

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" onClick={() => cwd && void selectProject(selectedKernel)} disabled={!cwd || busy === "select"} style={{ ...buttonBase, background: cwd ? "var(--accent)" : "var(--bg-panel)", color: cwd ? "#fff" : "var(--text-dim)", opacity: busy === "select" ? 0.6 : 1 }}>
                  Use for project
                </button>
                <button type="button" onClick={() => void setDefault(selectedKernel)} disabled={busy === "default"} style={{ ...buttonBase, opacity: busy === "default" ? 0.6 : 1 }}>
                  Set default
                </button>
                <button type="button" onClick={() => startEdit(selectedKernel)} style={buttonBase}>
                  Edit
                </button>
                {!selectedKernel.id.startsWith("default-") && (
                  <button type="button" onClick={() => void deleteKernel(selectedKernel)} disabled={busy === "delete"} style={{ ...buttonBase, color: "#f87171", opacity: busy === "delete" ? 0.6 : 1 }}>
                    Delete
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 760 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <h3 style={{ margin: 0, color: "var(--text)", fontSize: 15 }}>{mode === "new" ? "Add Kernel" : "Edit Kernel"}</h3>
                <span style={{ color: "var(--text-dim)", fontSize: 11 }}>{language === "python" ? "Python" : "R"}</span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
                <Field label="Kernel ID">
                  <input
                    value={draft.id}
                    readOnly={mode === "edit"}
                    onChange={(event) => setDraft((cur) => ({ ...cur, id: event.target.value }))}
                    placeholder={language === "python" ? "my-python" : "my-r"}
                    style={{ ...inputBase, color: mode === "edit" ? "var(--text-muted)" : "var(--text)" }}
                  />
                </Field>
                <Field label="Display name">
                  <input value={draft.displayName} onChange={(event) => setDraft((cur) => ({ ...cur, displayName: event.target.value }))} placeholder={language === "python" ? "Python 3 (Project)" : "R (Project)"} style={inputBase} />
                </Field>
              </div>

              <Field label="Command">
                <input value={draft.command} onChange={(event) => setDraft((cur) => ({ ...cur, command: event.target.value }))} placeholder="/usr/bin/python3" style={inputBase} />
              </Field>

              <Field label="Args JSON">
                <input value={draft.argsText} onChange={(event) => setDraft((cur) => ({ ...cur, argsText: event.target.value }))} style={inputBase} />
              </Field>

              <Field label="Env JSON">
                <textarea value={draft.envText} onChange={(event) => setDraft((cur) => ({ ...cur, envText: event.target.value }))} rows={6} style={{ ...inputBase, resize: "vertical" }} />
              </Field>

              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" onClick={() => void saveDraft()} disabled={busy === "save"} style={{ ...buttonBase, background: "var(--accent)", borderColor: "var(--accent)", color: "#fff", opacity: busy === "save" ? 0.6 : 1 }}>
                  {busy === "save" ? "Saving..." : "Save"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fallbackKernel = selectedKernel ?? kernels.find((kernel) => kernel.isEffective) ?? kernels[0] ?? null;
                    if (fallbackKernel) {
                      setSelectedId(fallbackKernel.id);
                      setDraft(draftFromKernel(fallbackKernel));
                      setMode("view");
                    } else {
                      startAdd();
                    }
                    setError(null);
                  }}
                  style={buttonBase}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
