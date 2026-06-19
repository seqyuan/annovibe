"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectInfo } from "@/lib/types";
import { ProjectFolderPicker } from "./ProjectFolderPicker";
import { ProjectImPanel } from "./ProjectImPanel";

interface ProjectsConfigProps {
  activeCwd: string | null;
  onSelectProject?: (cwd: string, options?: { closeDialog?: boolean }) => void;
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
  const [expandedImCwds, setExpandedImCwds] = useState<Set<string>>(new Set());
  const [draggedProjectCwd, setDraggedProjectCwd] = useState<string | null>(null);
  const [dropTargetCwd, setDropTargetCwd] = useState<string | null>(null);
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
    setRenameValue(project.displayName);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  const toggleImExpanded = useCallback((cwd: string) => {
    setExpandedImCwds((prev) => {
      const next = new Set(prev);
      if (next.has(cwd)) next.delete(cwd);
      else next.add(cwd);
      return next;
    });
  }, []);

  const persistProjectOrder = useCallback(async (orderedCwds: string[]) => {
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order: orderedCwds }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      onProjectsChanged?.();
    } catch {
      void loadProjects();
    }
  }, [loadProjects, onProjectsChanged]);

  const handleDragStart = useCallback((cwd: string, event: React.DragEvent) => {
    if (busy === "reorder") return;
    setDraggedProjectCwd(cwd);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/project-cwd", cwd);
  }, [busy]);

  const handleDragOver = useCallback((cwd: string, event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTargetCwd(cwd);
  }, []);

  const handleDrop = useCallback((targetCwd: string) => {
    setDropTargetCwd(null);
    if (!draggedProjectCwd || draggedProjectCwd === targetCwd) {
      setDraggedProjectCwd(null);
      return;
    }
    const ordered = projects.map((p) => p.cwd).filter(Boolean);
    const draggedIndex = ordered.indexOf(draggedProjectCwd);
    const targetIndex = ordered.indexOf(targetCwd);
    if (draggedIndex < 0 || targetIndex < 0) {
      setDraggedProjectCwd(null);
      return;
    }
    ordered.splice(draggedIndex, 1);
    ordered.splice(targetIndex, 0, draggedProjectCwd);
    setProjects((prev) => {
      const map = new Map(prev.map((p) => [p.cwd, p]));
      return ordered.map((cwd) => map.get(cwd)!).filter(Boolean);
    });
    setDraggedProjectCwd(null);
    void persistProjectOrder(ordered);
  }, [draggedProjectCwd, persistProjectOrder, projects]);

  const handleDragEnd = useCallback(() => {
    setDraggedProjectCwd(null);
    setDropTargetCwd(null);
  }, []);

  return (
    <div style={{ height: "100%", overflowY: "auto" }}>
      {error && (
        <div style={{ marginBottom: 12, padding: "10px 12px", borderRadius: 8, border: "1px solid rgba(248,113,113,0.35)", background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 12 }}>
          {error}
        </div>
      )}
      <div style={{
        display: "flex", alignItems: "center", gap: 10,
        marginBottom: 14,
        padding: "10px 12px",
        border: "1px solid var(--border)",
        borderRadius: 8,
        background: "var(--bg-panel)",
      }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {totals.projects} Projects, {totals.chats} Chats
          </div>
          <div style={{ marginTop: 3, color: "var(--text-dim)", fontSize: 11 }}>
            Settings → Projects
          </div>
        </div>
      </div>

      {/* Add project row */}
      <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
          <input
            type="text"
            value={pathValue}
            onChange={(e) => setPathValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void addProject();
            }}
            placeholder="/path/to/project"
            style={{
              width: "100%",
              height: 30,
              padding: "0 8px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text)",
              fontSize: 12,
              fontFamily: "var(--font-mono)",
              outline: "none",
            }}
          />
        </div>
        <button type="button" disabled={busy === "add"} onClick={() => void addProject()} style={{ height: 30, padding: "0 11px", border: "none", borderRadius: 6, background: "var(--accent)", color: "#fff", cursor: "pointer", fontSize: 12, fontWeight: 500 }}>
          Add
        </button>
        <button type="button" onClick={() => setFolderPickerOpen(true)} style={{ height: 30, padding: "0 11px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>
          Browse…
        </button>
      </div>

      {loading && (
        <div style={{ padding: "16px 0", color: "var(--text-muted)", fontSize: 12 }}>
          Loading projects...
        </div>
      )}

      {!loading && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {projects.map((project) => {
            const last = projectLastAccessed(project);
            const active = project.cwd === activeCwd;
            const editing = editingCwd === project.cwd;
            const imExpanded = expandedImCwds.has(project.cwd);
            const isDragged = draggedProjectCwd === project.cwd;
            const isDropTarget = dropTargetCwd === project.cwd && draggedProjectCwd !== project.cwd;

            return (
              <div key={project.cwd}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "12px 14px",
                    border: `1px solid ${isDropTarget ? "rgba(37,99,235,0.45)" : active ? "color-mix(in srgb, var(--accent) 40%, var(--border))" : "var(--border)"}`,
                    borderRadius: 8,
                    background: isDropTarget ? "rgba(37,99,235,0.06)" : active ? "color-mix(in srgb, var(--accent) 8%, var(--bg-panel))" : "var(--bg-panel)",
                    opacity: isDragged ? 0.55 : 1,
                    transition: "background 0.12s, box-shadow 0.12s",
                  }}
                  onDragOver={(event) => handleDragOver(project.cwd, event)}
                  onDrop={() => handleDrop(project.cwd)}
                >
                  {/* Drag handle */}
                  <div
                    draggable
                    onDragStart={(event) => handleDragStart(project.cwd, event)}
                    onDragEnd={handleDragEnd}
                    title="Drag to reorder"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 28,
                      height: 28,
                      border: "1px solid var(--border)",
                      borderRadius: 6,
                      background: "var(--bg-panel)",
                      color: "var(--text-dim)",
                      cursor: busy === "reorder" ? "wait" : "grab",
                      opacity: busy === "reorder" ? 0.65 : 1,
                      flexShrink: 0,
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                      <circle cx="3" cy="2.5" r="1" />
                      <circle cx="9" cy="2.5" r="1" />
                      <circle cx="3" cy="6" r="1" />
                      <circle cx="9" cy="6" r="1" />
                      <circle cx="3" cy="9.5" r="1" />
                      <circle cx="9" cy="9.5" r="1" />
                    </svg>
                  </div>

                  <div style={{ minWidth: 0, flex: 1 }}>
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
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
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
                        <button
                          type="button"
                          onClick={() => toggleImExpanded(project.cwd)}
                          aria-expanded={imExpanded}
                          style={{
                            height: 28,
                            padding: "0 9px",
                            border: "1px solid var(--border)",
                            borderRadius: 6,
                            background: imExpanded ? "var(--bg-selected)" : "var(--bg-panel)",
                            color: imExpanded ? "var(--accent)" : "var(--text-muted)",
                            cursor: "pointer",
                            fontSize: 12,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                          }}
                        >
                          <svg
                            width="10"
                            height="10"
                            viewBox="0 0 10 10"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            style={{ transform: imExpanded ? "rotate(90deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}
                          >
                            <polyline points="3 2 7 5 3 8" />
                          </svg>
                          WeCom IM
                        </button>
                        <button type="button" onClick={() => beginRename(project)} style={{ height: 28, padding: "0 9px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>Rename</button>
                        <button type="button" disabled={busy === `remove:${project.cwd}`} onClick={() => void removeProject(project.cwd)} style={{ height: 28, padding: "0 9px", border: "1px solid rgba(248,113,113,0.35)", borderRadius: 6, background: "transparent", color: "#f87171", cursor: "pointer", fontSize: 12 }}>Remove</button>
                      </>
                    )}
                  </div>
                </div>
                {imExpanded && (
                  <div style={{ padding: "0 14px 14px", border: "1px solid var(--border)", borderTop: "none", borderRadius: "0 0 8px 8px", background: "var(--bg-panel)" }}>
                    <ProjectImPanel cwd={project.cwd} embedded />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <ProjectFolderPicker
        open={folderPickerOpen}
        initialPath={activeCwd}
        onClose={() => setFolderPickerOpen(false)}
        onSelect={(path) => void addSelectedProject(path)}
      />
    </div>
  );
}
