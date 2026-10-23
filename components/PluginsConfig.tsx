"use client";

import { useCallback, useEffect, useState } from "react";

interface PluginResources {
  extensions: number;
  skills: number;
  prompts: number;
  themes: number;
}

interface PluginPackage {
  source: string;
  scope: "user" | "project";
  filtered: boolean;
  installedPath?: string;
  resources: PluginResources;
}

export function PluginsConfig({ cwd, embedded = false }: { cwd: string | null; embedded?: boolean }) {
  const [packages, setPackages] = useState<PluginPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const [installLocal, setInstallLocal] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
      const res = await fetch(`/api/plugins${params}`, { cache: "no-store" });
      const data = await res.json() as { packages?: PluginPackage[]; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setPackages(Array.isArray(data.packages) ? data.packages : []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(async (action: "install" | "remove" | "update", pkgSource: string, local: boolean) => {
    if (busy) return;
    setBusy(pkgSource);
    setNotice(null);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, source: pkgSource, cwd, local }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setNotice(
        action === "install"
          ? `Installed ${pkgSource}`
          : action === "remove"
            ? `Removed ${pkgSource}`
            : `Updated ${pkgSource}`,
      );
      if (action === "install" && !local) setSource("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, [busy, cwd, load]);

  const install = useCallback(() => {
    const value = source.trim();
    if (!value || busy) return;
    void run("install", value, installLocal && Boolean(cwd));
  }, [busy, cwd, installLocal, run, source]);

  return (
    <div style={{ height: "100%", overflowY: "auto", padding: embedded ? 20 : 0 }}>
      <div style={{ maxWidth: 760, display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>Package plugins</div>
          <div style={{ marginTop: 4, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.55 }}>
            Install pi packages from npm or git. They can add extensions, skills, prompt templates, and themes.
            Changes apply to newly started sessions.
          </div>
        </div>

        <div style={{ padding: 12, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)" }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              value={source}
              onChange={(event) => setSource(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") install(); }}
              placeholder="npm package, @scope/package, or git URL"
              style={{
                flex: "1 1 300px",
                minWidth: 0,
                padding: "7px 9px",
                fontSize: 12,
                color: "var(--text)",
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                outline: "none",
              }}
            />
            <button
              type="button"
              onClick={install}
              disabled={!source.trim() || Boolean(busy)}
              style={{
                padding: "7px 14px",
                fontSize: 12,
                fontWeight: 600,
                color: "var(--text)",
                background: "var(--bg-hover)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                cursor: !source.trim() || busy ? "not-allowed" : "pointer",
                opacity: !source.trim() || busy ? 0.55 : 1,
              }}
            >
              {busy === source.trim() ? "Installing…" : "Install"}
            </button>
          </div>
          {cwd && (
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 11.5, color: "var(--text-muted)", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={installLocal}
                onChange={(event) => setInstallLocal(event.target.checked)}
                style={{ margin: 0 }}
              />
              Install into this project (otherwise global)
            </label>
          )}
        </div>

        {error && (
          <div style={{ padding: "7px 10px", fontSize: 11.5, color: "#f87171", border: "1px solid rgba(248,113,113,0.35)", background: "rgba(248,113,113,0.06)", borderRadius: 6 }}>
            {error}
          </div>
        )}
        {notice && (
          <div style={{ padding: "7px 10px", fontSize: 11.5, color: "#34d399", border: "1px solid rgba(52,211,153,0.35)", background: "rgba(52,211,153,0.06)", borderRadius: 6 }}>
            {notice}
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
            Installed ({packages.length})
          </div>
          <button
            type="button"
            onClick={() => { void load(); }}
            disabled={loading}
            style={{ padding: "3px 9px", fontSize: 11, color: "var(--text-muted)", background: "none", border: "1px solid var(--border)", borderRadius: 5, cursor: loading ? "wait" : "pointer" }}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        {loading && packages.length === 0 ? (
          <div style={{ padding: "18px 0", fontSize: 12, color: "var(--text-dim)", textAlign: "center" }}>Loading packages…</div>
        ) : packages.length === 0 ? (
          <div style={{ padding: "18px 0", fontSize: 12, color: "var(--text-dim)", textAlign: "center", border: "1px dashed var(--border)", borderRadius: 8 }}>
            No package plugins installed.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {packages.map((pkg) => {
              const resources = [
                pkg.resources.extensions > 0 ? `${pkg.resources.extensions} ext` : "",
                pkg.resources.skills > 0 ? `${pkg.resources.skills} skills` : "",
                pkg.resources.prompts > 0 ? `${pkg.resources.prompts} prompts` : "",
                pkg.resources.themes > 0 ? `${pkg.resources.themes} themes` : "",
              ].filter(Boolean).join(" · ") || "no resources resolved";
              const isBusy = busy === pkg.source;
              return (
                <div
                  key={pkg.source}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 10,
                    padding: "10px 12px",
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                    background: "var(--bg-panel)",
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {pkg.source}
                      </span>
                      <span style={{ flexShrink: 0, padding: "0 5px", fontSize: 9.5, color: "var(--text-dim)", border: "1px solid var(--border)", borderRadius: 3, textTransform: "uppercase" }}>
                        {pkg.scope}
                      </span>
                      {pkg.filtered && (
                        <span style={{ flexShrink: 0, padding: "0 5px", fontSize: 9.5, color: "var(--text-dim)", border: "1px solid var(--border)", borderRadius: 3 }}>
                          filtered
                        </span>
                      )}
                    </div>
                    <div style={{ marginTop: 3, fontSize: 11, color: "var(--text-muted)" }}>{resources}</div>
                    {pkg.installedPath && (
                      <div title={pkg.installedPath} style={{ marginTop: 2, fontSize: 10.5, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {pkg.installedPath}
                      </div>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => { void run("update", pkg.source, pkg.scope === "project"); }}
                      style={{ padding: "4px 9px", fontSize: 11, color: "var(--text-muted)", background: "none", border: "1px solid var(--border)", borderRadius: 5, cursor: busy ? "not-allowed" : "pointer", opacity: busy ? 0.55 : 1 }}
                    >
                      {isBusy ? "Working…" : "Update"}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => {
                        if (!window.confirm(`Remove ${pkg.source}?`)) return;
                        void run("remove", pkg.source, pkg.scope === "project");
                      }}
                      style={{ padding: "4px 9px", fontSize: 11, color: "#f87171", background: "none", border: "1px solid rgba(248,113,113,0.35)", borderRadius: 5, cursor: busy ? "not-allowed" : "pointer", opacity: busy ? 0.55 : 1 }}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div style={{ fontSize: 11, color: "var(--text-dim)", lineHeight: 1.55 }}>
          Tip: a package can also be a local path or git URL. Project installs require the project to be trusted.
        </div>
      </div>
    </div>
  );
}
