"use client";

import { useCallback, useEffect, useState } from "react";

interface FolderEntry {
  name: string;
  path: string;
}

interface BrowseResponse {
  current?: string;
  parent?: string | null;
  directories?: FolderEntry[];
  drives?: string[];
  error?: string;
}

interface ProjectFolderPickerProps {
  open: boolean;
  initialPath?: string | null;
  onClose: () => void;
  onSelect: (path: string) => void;
}

export function ProjectFolderPicker({ open, initialPath, onClose, onSelect }: ProjectFolderPickerProps) {
  const [currentDir, setCurrentDir] = useState("");
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [directories, setDirectories] = useState<FolderEntry[]>([]);
  const [drives, setDrives] = useState<string[]>([]);
  const [pathInput, setPathInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browse = useCallback(async (dir?: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const url = dir ? `/api/projects/browse?dir=${encodeURIComponent(dir)}` : "/api/projects/browse";
      const res = await fetch(url);
      const data = await res.json() as BrowseResponse;
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setCurrentDir(data.current ?? "");
      setParentDir(data.parent ?? null);
      setDirectories(data.directories ?? []);
      setDrives(data.drives ?? []);
      setPathInput(data.current ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void browse(initialPath || undefined);
  }, [browse, initialPath, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 18,
        background: "rgba(0,0,0,0.34)",
      }}
    >
      <div style={{ width: "min(560px, 100%)", maxHeight: "min(720px, 88dvh)", display: "flex", flexDirection: "column", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, boxShadow: "0 12px 40px rgba(0,0,0,0.25)", overflow: "hidden" }}>
        <div style={{ height: 48, padding: "0 14px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "1px solid var(--border)" }}>
          <div>
            <div style={{ color: "var(--text)", fontSize: 14, fontWeight: 750 }}>Select project path</div>
            <div style={{ marginTop: 2, color: "var(--text-dim)", fontSize: 11 }}>Server filesystem</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close"
            style={{ width: 30, height: 30, border: "none", borderRadius: 6, background: "transparent", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1 }}
            onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; event.currentTarget.style.color = "var(--text-muted)"; }}
          >
            x
          </button>
        </div>

        <div style={{ padding: 12, borderBottom: "1px solid var(--border)" }}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const nextPath = pathInput.trim();
              if (nextPath) onSelect(nextPath);
            }}
            style={{ display: "flex", gap: 8 }}
          >
            <input
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              placeholder="/path/to/project"
              style={{ flex: 1, minWidth: 0, height: 32, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 12, outline: "none" }}
            />
            <button
              type="button"
              onClick={() => {
                const nextPath = pathInput.trim();
                if (nextPath) void browse(nextPath);
              }}
              disabled={!pathInput.trim() || loading}
              style={{ height: 32, padding: "0 11px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: pathInput.trim() && !loading ? "var(--text-muted)" : "var(--text-dim)", cursor: pathInput.trim() && !loading ? "pointer" : "default", fontSize: 12 }}
            >
              Browse
            </button>
            <button type="submit" disabled={!pathInput.trim()} style={{ height: 32, padding: "0 11px", border: "none", borderRadius: 6, background: pathInput.trim() ? "var(--accent)" : "var(--bg-hover)", color: pathInput.trim() ? "#fff" : "var(--text-dim)", cursor: pathInput.trim() ? "pointer" : "default", fontSize: 12, fontWeight: 650 }}>
              Use Path
            </button>
          </form>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)" }}>
          <button
            type="button"
            onClick={() => parentDir && void browse(parentDir)}
            disabled={!parentDir}
            style={{ width: 28, height: 28, border: "1px solid var(--border)", borderRadius: 6, background: parentDir ? "var(--bg)" : "transparent", color: parentDir ? "var(--text-muted)" : "var(--text-dim)", cursor: parentDir ? "pointer" : "default", padding: 0 }}
            title="Up"
          >
            <svg width="13" height="13" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="2 6.5 5 3.5 8 6.5" />
            </svg>
          </button>
          {drives.length > 0 && (
            <select
              value={drives.find((drive) => currentDir.toLowerCase().startsWith(drive.toLowerCase())) ?? ""}
              onChange={(event) => { if (event.target.value) void browse(event.target.value); }}
              style={{ height: 28, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg)", color: "var(--text-muted)", fontSize: 12 }}
            >
              <option value="">Drive</option>
              {drives.map((drive) => <option key={drive} value={drive}>{drive}</option>)}
            </select>
          )}
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 11 }} title={currentDir}>
            {currentDir}
          </span>
        </div>

        <div style={{ flex: 1, minHeight: 220, maxHeight: 360, overflowY: "auto", padding: 6 }}>
          {loading ? (
            <div style={{ padding: 18, color: "var(--text-muted)", fontSize: 12 }}>Loading...</div>
          ) : error ? (
            <div style={{ padding: 18, color: "#f87171", fontSize: 12 }}>{error}</div>
          ) : directories.length === 0 ? (
            <div style={{ padding: 18, color: "var(--text-muted)", fontSize: 12 }}>No subdirectories</div>
          ) : (
            directories.map((dir) => (
              <button
                key={dir.path}
                type="button"
                onClick={() => void browse(dir.path)}
                style={{ width: "100%", display: "flex", alignItems: "center", gap: 9, padding: "8px 9px", border: "none", borderRadius: 6, background: "transparent", color: "var(--text-muted)", cursor: "pointer", textAlign: "left", fontSize: 12 }}
                onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; }}
                onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; event.currentTarget.style.color = "var(--text-muted)"; }}
                title={dir.path}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--accent)", flexShrink: 0 }}>
                  <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2.5h6.5A2.5 2.5 0 0 1 21 9v8.5A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11Z" />
                </svg>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{dir.name}</span>
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)", flexShrink: 0 }}>
                  <polyline points="3.5 2 6.5 5 3.5 8" />
                </svg>
              </button>
            ))
          )}
        </div>

        <div style={{ padding: 12, borderTop: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ minWidth: 0, color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={currentDir}>
            {currentDir}
          </div>
          <div style={{ display: "flex", gap: 7, flexShrink: 0 }}>
            <button type="button" onClick={onClose} style={{ height: 32, padding: "0 12px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => currentDir && onSelect(currentDir)}
              disabled={!currentDir}
              style={{ height: 32, padding: "0 12px", border: "none", borderRadius: 6, background: currentDir ? "var(--accent)" : "var(--bg-hover)", color: currentDir ? "#fff" : "var(--text-dim)", cursor: currentDir ? "pointer" : "default", fontSize: 12, fontWeight: 650 }}
            >
              Select
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
