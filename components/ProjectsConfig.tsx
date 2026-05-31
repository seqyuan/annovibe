"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectInfo } from "@/lib/types";
import { ProjectFolderPicker } from "./ProjectFolderPicker";

interface ProjectsConfigProps {
  activeCwd: string | null;
  onSelectProject?: (cwd: string) => void;
  onProjectsChanged?: () => void;
}

function formatRelativeTime(dateStr: string | null): string {
  if (!dateStr) return "Never";
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString();
}

function shortenPath(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return cwd;
  return `.../${parts.slice(-3).join("/")}`;
}

function projectLastAccessed(project: ProjectInfo): string | null {
  return project.lastAccessed ?? project.created ?? null;
}

export function ProjectsConfig({ activeCwd, onSelectProject, onProjectsChanged }: ProjectsConfigProps) {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pathValue, setPathValue] = useState("");
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [editingCwd, setEditingCwd] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const loadProjects = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/projects");
      const data = await res.json() as { projects?: ProjectInfo[]; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setProjects(data.projects ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const totals = useMemo(() => ({
    projects: projects.length,
    chats: projects.reduce((sum, project) => sum + project.chatCount, 0),
  }), [projects]);

  const addProject = useCallback(async () => {
    const cwd = pathValue.trim();
    if (!cwd) return;
    setBusy("add");
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setPathValue("");
      onProjectsChanged?.();
      onSelectProject?.(cwd);
      void loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [loadProjects, onProjectsChanged, onSelectProject, pathValue]);

  const addSelectedProject = useCallback(async (cwd: string) => {
    setBusy("add");
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setPathValue("");
      setFolderPickerOpen(false);
      onProjectsChanged?.();
      onSelectProject?.(cwd);
      void loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [loadProjects, onProjectsChanged, onSelectProject]);

  const saveRename = useCallback(async (cwd: string) => {
    setBusy(`rename:${cwd}`);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, name: renameValue }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setEditingCwd(null);
      setRenameValue("");
      await loadProjects();
      onProjectsChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [loadProjects, onProjectsChanged, renameValue]);

  const removeProject = useCallback(async (cwd: string) => {
    setBusy(`remove:${cwd}`);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      await loadProjects();
      onProjectsChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [loadProjects, onProjectsChanged]);

  const beginRename = useCallback((project: ProjectInfo) => {
    setEditingCwd(project.cwd);
    setRenameValue(project.name ?? project.displayName);
    window.setTimeout(() => inputRef.current?.select(), 0);
  }, []);

  return (
    <div style={{ height: "100%", overflowY: "auto", padding: 20 }}>
      <div style={{ maxWidth: 900, display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 750, color: "var(--text)" }}>Projects</div>
            <div style={{ marginTop: 4, fontSize: 12, color: "var(--text-muted)" }}>
              {totals.projects} projects / {totals.chats} chats
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadProjects()}
            style={{ height: 30, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
          >
            Refresh
          </button>
        </div>

        <div style={{ border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)", padding: 12 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              value={pathValue}
              onChange={(event) => setPathValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void addProject();
              }}
              placeholder="/path/to/project"
              style={{ flex: 1, minWidth: 0, height: 32, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg)", color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 12, outline: "none" }}
            />
            <button
              type="button"
              onClick={() => setFolderPickerOpen(true)}
              style={{ height: 32, padding: "0 12px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
            >
              Browse
            </button>
            <button
              type="button"
              disabled={!pathValue.trim() || busy === "add"}
              onClick={() => void addProject()}
              style={{ height: 32, padding: "0 12px", border: "none", borderRadius: 6, background: pathValue.trim() ? "var(--accent)" : "var(--bg-hover)", color: pathValue.trim() ? "#fff" : "var(--text-dim)", cursor: pathValue.trim() ? "pointer" : "default", fontSize: 12, fontWeight: 650 }}
            >
              Add
            </button>
          </div>
        </div>

        {error && (
          <div style={{ padding: "9px 11px", border: "1px solid rgba(248,113,113,0.35)", borderRadius: 7, color: "#f87171", background: "rgba(248,113,113,0.08)", fontSize: 12 }}>
            {error}
          </div>
        )}

        <div style={{ border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden" }}>
          {loading ? (
            <div style={{ padding: 16, color: "var(--text-muted)", fontSize: 12 }}>Loading...</div>
          ) : projects.length === 0 ? (
            <div style={{ padding: 16, color: "var(--text-muted)", fontSize: 12 }}>No projects yet.</div>
          ) : (
            projects.map((project) => {
              const active = project.cwd === activeCwd;
              const editing = editingCwd === project.cwd;
              const last = projectLastAccessed(project);
              return (
                <div key={project.cwd} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 12, alignItems: "center", padding: "12px 14px", borderBottom: "1px solid var(--border)", background: active ? "var(--bg-selected)" : "var(--bg)" }}>
                  <div style={{ minWidth: 0 }}>
                    {editing ? (
                      <input
                        ref={inputRef}
                        value={renameValue}
                        onChange={(event) => setRenameValue(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") void saveRename(project.cwd);
                          if (event.key === "Escape") setEditingCwd(null);
                        }}
                        style={{ width: "min(360px, 100%)", height: 30, padding: "0 9px", border: "1px solid var(--accent)", borderRadius: 6, background: "var(--bg)", color: "var(--text)", fontSize: 13, outline: "none" }}
                      />
                    ) : (
                      <div style={{ color: "var(--text)", fontSize: 13, fontWeight: active ? 750 : 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {project.displayName}
                      </div>
                    )}
                    <div style={{ marginTop: 4, color: "var(--text-dim)", fontSize: 11, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={project.cwd}>
                      {shortenPath(project.cwd)}
                    </div>
                    <div style={{ marginTop: 5, color: "var(--text-muted)", fontSize: 11 }}>
                      {project.chatCount} chats / last {formatRelativeTime(last)}{!project.exists ? " / path missing" : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {editing ? (
                      <>
                        <button type="button" disabled={busy === `rename:${project.cwd}`} onClick={() => void saveRename(project.cwd)} style={{ height: 28, padding: "0 9px", border: "none", borderRadius: 6, background: "var(--accent)", color: "#fff", cursor: "pointer", fontSize: 12 }}>Save</button>
                        <button type="button" onClick={() => setEditingCwd(null)} style={{ height: 28, padding: "0 9px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>Cancel</button>
                      </>
                    ) : (
                      <>
                        <button type="button" onClick={() => onSelectProject?.(project.cwd)} style={{ height: 28, padding: "0 9px", border: "1px solid var(--border)", borderRadius: 6, background: active ? "var(--accent)" : "var(--bg-panel)", color: active ? "#fff" : "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>
                          {active ? "Current" : "Switch"}
                        </button>
                        <button type="button" onClick={() => beginRename(project)} style={{ height: 28, padding: "0 9px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>Rename</button>
                        <button type="button" disabled={busy === `remove:${project.cwd}`} onClick={() => void removeProject(project.cwd)} style={{ height: 28, padding: "0 9px", border: "1px solid rgba(248,113,113,0.35)", borderRadius: 6, background: "transparent", color: "#f87171", cursor: "pointer", fontSize: 12 }}>Remove</button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      <ProjectFolderPicker
        open={folderPickerOpen}
        initialPath={activeCwd}
        onClose={() => setFolderPickerOpen(false)}
        onSelect={(path) => void addSelectedProject(path)}
      />
    </div>
  );
}
