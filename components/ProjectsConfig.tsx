"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectInfo } from "@/lib/types";
import { ProjectFolderPicker } from "./ProjectFolderPicker";

interface ProjectsConfigProps {
  activeCwd: string | null;
  onSelectProject?: (cwd: string, options?: { closeDialog?: boolean }) => void;
  onProjectsChanged?: () => void;
}

const PROJECTS_QUERY = "/api/projects?includeHidden=1";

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
  const [archivedOpen, setArchivedOpen] = useState(true);
  const [draggedProjectCwd, setDraggedProjectCwd] = useState<string | null>(null);
  const [dropTargetCwd, setDropTargetCwd] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadProjects = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch(PROJECTS_QUERY);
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
    projects: projects.filter((project) => !project.hidden).length,
    archived: projects.filter((project) => project.hidden).length,
    chats: projects.reduce((sum, project) => sum + project.chatCount, 0),
  }), [projects]);

  const orderStatus = useMemo(() => ({
    pinnedCount: projects.filter((project) => !project.hidden && project.pinned === true).length,
    hasManualOrder: projects.some((project) => !project.hidden && typeof project.sortOrder === "number"),
  }), [projects]);

  const visibleProjects = useMemo(
    () => projects.filter((project) => !project.hidden),
    [projects],
  );

  const archivedProjects = useMemo(
    () => projects.filter((project) => project.hidden),
    [projects],
  );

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
      onProjectsChanged?.();
      await loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void loadProjects();
    } finally {
      setBusy(null);
    }
  }, [loadProjects, onProjectsChanged, renameValue]);

  const archiveProject = useCallback(async (project: ProjectInfo) => {
    const cwd = project.cwd;
    const isCurrentProject = cwd === activeCwd;
    const fallbackProject = isCurrentProject
      ? visibleProjects.find((candidate) => candidate.cwd !== cwd) ?? null
      : null;

    setError(null);
    if (isCurrentProject && !fallbackProject) {
      setError("Restore or add another active project before archiving the current project.");
      return;
    }

    if (isCurrentProject && fallbackProject && typeof window !== "undefined") {
      const confirmed = window.confirm(
        `Archive the current project "${project.displayName}" and switch to "${fallbackProject.displayName}"?`,
      );
      if (!confirmed) return;
    }

    setBusy(`archive:${cwd}`);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, hidden: true }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (isCurrentProject && fallbackProject && onSelectProject) {
        onSelectProject(fallbackProject.cwd, { closeDialog: false });
      } else {
        onProjectsChanged?.();
      }
      await loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void loadProjects();
    } finally {
      setBusy(null);
    }
  }, [activeCwd, loadProjects, onProjectsChanged, onSelectProject, visibleProjects]);

  const restoreProject = useCallback(async (cwd: string) => {
    setBusy(`restore:${cwd}`);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, hidden: false }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      onProjectsChanged?.();
      await loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void loadProjects();
    } finally {
      setBusy(null);
    }
  }, [loadProjects, onProjectsChanged]);

  const togglePinned = useCallback(async (cwd: string, pinned: boolean) => {
    setBusy(`pin:${cwd}`);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, pinned }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      onProjectsChanged?.();
      await loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void loadProjects();
    } finally {
      setBusy(null);
    }
  }, [loadProjects, onProjectsChanged]);

  const persistProjectOrder = useCallback(async (order: string[]) => {
    setBusy("reorder");
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      onProjectsChanged?.();
      await loadProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void loadProjects();
    } finally {
      setBusy(null);
    }
  }, [loadProjects, onProjectsChanged]);

  const moveProjectBefore = useCallback((draggedCwd: string, targetCwd: string) => {
    if (!draggedCwd || !targetCwd || draggedCwd === targetCwd) return;
    const order = visibleProjects.map((project) => project.cwd).filter(Boolean);
    const draggedIndex = order.indexOf(draggedCwd);
    const targetIndex = order.indexOf(targetCwd);
    if (draggedIndex === -1 || targetIndex === -1) return;
    const next = [...order];
    next.splice(draggedIndex, 1);
    const insertIndex = next.indexOf(targetCwd);
    next.splice(insertIndex, 0, draggedCwd);
    void persistProjectOrder(next);
  }, [persistProjectOrder, visibleProjects]);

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
              {totals.projects} active / {totals.archived} archived / {totals.chats} chats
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

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)" }}>
          <div style={{ minWidth: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
            Active projects sort by pinned, manual drag order, then project name. Archived projects stay out of the sidebar until restored.
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <span style={{ padding: "2px 7px", borderRadius: 999, background: "var(--bg)", color: "var(--text-dim)", fontSize: 11 }}>
              {orderStatus.hasManualOrder ? "Manual order active" : "Name order active"}
            </span>
            {orderStatus.pinnedCount > 0 && (
              <span style={{ padding: "2px 7px", borderRadius: 999, background: "rgba(37,99,235,0.12)", color: "var(--accent)", fontSize: 11 }}>
                {orderStatus.pinnedCount} pinned
              </span>
            )}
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
          ) : visibleProjects.length === 0 ? (
            <div style={{ padding: 16, color: "var(--text-muted)", fontSize: 12 }}>No projects yet.</div>
          ) : (
            visibleProjects.map((project) => {
              const active = project.cwd === activeCwd;
              const editing = editingCwd === project.cwd;
              const last = projectLastAccessed(project);
              return (
                <div
                  key={project.cwd}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1fr) auto",
                    gap: 12,
                    alignItems: "center",
                    padding: "12px 14px",
                    borderBottom: "1px solid var(--border)",
                    borderTop: dropTargetCwd === project.cwd ? "2px solid var(--accent)" : "2px solid transparent",
                    background: active ? "var(--bg-selected)" : "var(--bg)",
                    opacity: draggedProjectCwd === project.cwd ? 0.55 : 1,
                  }}
                  onDragOver={(event) => {
                    if (!draggedProjectCwd || draggedProjectCwd === project.cwd || busy === "reorder") return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropTargetCwd(project.cwd);
                  }}
                  onDragLeave={() => {
                    if (dropTargetCwd === project.cwd) setDropTargetCwd(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const draggedCwd = event.dataTransfer.getData("text/project-cwd") || draggedProjectCwd;
                    setDropTargetCwd(null);
                    setDraggedProjectCwd(null);
                    if (draggedCwd) moveProjectBefore(draggedCwd, project.cwd);
                  }}
                >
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
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <div style={{ minWidth: 0, color: "var(--text)", fontSize: 13, fontWeight: active ? 750 : 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {project.displayName}
                        </div>
                        {project.pinned && (
                          <span style={{ flexShrink: 0, color: "var(--accent)", display: "flex", alignItems: "center" }} title="Pinned project">
                            <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M5 2.5h6l-1.8 4v3.2l1.3 2.3H5.5l1.3-2.3V6.5L5 2.5Z" />
                            </svg>
                          </span>
                        )}
                        {!project.exists && (
                          <span style={{ flexShrink: 0, color: "#f87171", fontSize: 10 }}>
                            missing
                          </span>
                        )}
                      </div>
                    )}
                    <div style={{ marginTop: 4, color: "var(--text-dim)", fontSize: 11, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={project.cwd}>
                      {shortenPath(project.cwd)}
                    </div>
                    <div style={{ marginTop: 5, color: "var(--text-muted)", fontSize: 11 }}>
                      {project.chatCount} chats / last {formatRelativeTime(last)}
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
                        <button
                          type="button"
                          disabled={busy === `pin:${project.cwd}`}
                          onClick={() => void togglePinned(project.cwd, !(project.pinned === true))}
                          title={project.pinned ? "Unpin project" : "Pin project"}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            width: 28,
                            height: 28,
                            padding: 0,
                            border: "1px solid var(--border)",
                            borderRadius: 6,
                            background: "var(--bg-panel)",
                            color: project.pinned ? "var(--accent)" : "var(--text-muted)",
                            cursor: busy === `pin:${project.cwd}` ? "wait" : "pointer",
                          }}
                        >
                          <svg width="12" height="12" viewBox="0 0 16 16" fill={project.pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M5 2.5h6l-1.8 4v3.2l1.3 2.3H5.5l1.3-2.3V6.5L5 2.5Z" />
                          </svg>
                        </button>
                        <button type="button" onClick={() => beginRename(project)} style={{ height: 28, padding: "0 9px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>Rename</button>
                        <button
                          type="button"
                          disabled={busy === `archive:${project.cwd}`}
                          onClick={() => void archiveProject(project)}
                          title={active && visibleProjects.length <= 1 ? "Add or restore another project before archiving the current project" : undefined}
                          style={{ height: 28, padding: "0 9px", border: "1px solid rgba(248,113,113,0.35)", borderRadius: 6, background: "transparent", color: "#f87171", cursor: "pointer", fontSize: 12 }}
                        >
                          {active ? "Archive Current" : "Archive"}
                        </button>
                        <div
                          role="button"
                          tabIndex={-1}
                          draggable
                          onDragStart={(event) => {
                            if (busy === "reorder") return;
                            setDraggedProjectCwd(project.cwd);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/project-cwd", project.cwd);
                          }}
                          onDragEnd={() => {
                            setDraggedProjectCwd(null);
                            setDropTargetCwd(null);
                          }}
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
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {archivedProjects.length > 0 && (
          <div style={{ border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden", background: "var(--bg-panel)" }}>
            <button
              type="button"
              onClick={() => setArchivedOpen((open) => !open)}
              aria-expanded={archivedOpen}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                padding: "10px 12px",
                border: "none",
                borderBottom: archivedOpen ? "1px solid var(--border)" : "none",
                background: "transparent",
                color: "var(--text)",
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 650,
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 10 10"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ flexShrink: 0, transform: archivedOpen ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 0.15s ease" }}
                  aria-hidden="true"
                >
                  <path d="M3 2l3 3-3 3" />
                </svg>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Archived Projects</span>
              </span>
              <span style={{ flexShrink: 0, padding: "2px 7px", borderRadius: 999, background: "var(--bg)", color: "var(--text-dim)", fontSize: 11 }}>
                {archivedProjects.length}
              </span>
            </button>
            {archivedOpen && archivedProjects.map((project) => {
              const last = projectLastAccessed(project);
              return (
                <div key={project.cwd} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 12, alignItems: "center", padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {project.displayName}
                    </div>
                    <div style={{ marginTop: 4, color: "var(--text-dim)", fontSize: 11, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={project.cwd}>
                      {shortenPath(project.cwd)}
                    </div>
                    <div style={{ marginTop: 5, color: "var(--text-muted)", fontSize: 11 }}>
                      {project.chatCount} chats / last {formatRelativeTime(last)}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      disabled={busy === `restore:${project.cwd}`}
                      onClick={() => void restoreProject(project.cwd)}
                      style={{ height: 28, padding: "0 9px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg)", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
                    >
                      Restore
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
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
