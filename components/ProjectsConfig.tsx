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

type KernelLanguage = "python" | "r";

interface KernelEntry {
  id: string;
  language: KernelLanguage;
  displayName: string;
  command: string;
  args?: string[];
  isDefault?: boolean;
  isProjectSelected?: boolean;
  isEffective?: boolean;
}

interface PlotKernelsState {
  kernels: KernelEntry[];
  selectedKernels: Partial<Record<KernelLanguage, string>>;
  defaultKernel: Partial<Record<KernelLanguage, string>>;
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

const panelStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 10,
  background: "var(--bg-panel)",
};

const smallButtonStyle: React.CSSProperties = {
  height: 28,
  padding: "0 9px",
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "var(--bg-panel)",
  color: "var(--text-muted)",
  cursor: "pointer",
  fontSize: 12,
};

function ProjectKernelSettings({ cwd }: { cwd: string }) {
  const [state, setState] = useState<PlotKernelsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<KernelLanguage | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/plot-kernels?cwd=${encodeURIComponent(cwd)}`);
      const data = await res.json().catch(() => ({})) as PlotKernelsState & { error?: string };
      if (!res.ok || data.error || !Array.isArray(data.kernels)) throw new Error(data.error ?? `HTTP ${res.status}`);
      setState(data);
    } catch (err) {
      setState(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => { void load(); }, [load]);

  const selectKernel = useCallback(async (language: KernelLanguage, kernelId: string) => {
    setSaving(language);
    setError(null);
    try {
      const res = await fetch("/api/plot-kernels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "select", cwd, language, kernelId }),
      });
      const data = await res.json().catch(() => ({})) as PlotKernelsState & { error?: string };
      if (!res.ok || data.error || !Array.isArray(data.kernels)) throw new Error(data.error ?? `HTTP ${res.status}`);
      setState(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  }, [cwd]);

  const renderSelect = (language: KernelLanguage) => {
    const kernels = state?.kernels.filter((kernel) => kernel.language === language) ?? [];
    const effective = kernels.find((kernel) => kernel.isEffective) ?? kernels[0] ?? null;
    return (
      <label style={{ display: "grid", gap: 6 }}>
        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>{language === "r" ? "Default R kernel" : "Default Python kernel"}</span>
        <select
          value={effective?.id ?? ""}
          disabled={loading || saving === language || kernels.length === 0}
          onChange={(event) => { if (event.target.value) void selectKernel(language, event.target.value); }}
          style={{
            height: 32,
            padding: "0 9px",
            borderRadius: 6,
            border: "1px solid var(--border)",
            background: "var(--bg)",
            color: "var(--text)",
            fontSize: 12,
          }}
        >
          {kernels.length === 0 ? (
            <option value="">{loading ? "Loading..." : "No configured kernel"}</option>
          ) : kernels.map((kernel) => (
            <option key={kernel.id} value={kernel.id}>
              {kernel.displayName}{kernel.isProjectSelected ? " · project" : kernel.isDefault ? " · global" : ""} — {kernel.command} {(kernel.args ?? []).join(" ")}
            </option>
          ))}
        </select>
      </label>
    );
  };

  return (
    <section style={{ ...panelStyle, padding: 14, display: "grid", gap: 12 }}>
      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>Default kernels</div>
        <div style={{ marginTop: 3, fontSize: 11, color: "var(--text-dim)", lineHeight: 1.45 }}>
          Used as the default R/Python kernels for Workbench sessions. Normal chats also use these when they call Workbench kernel tools for analysis.
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
        {renderSelect("r")}
        {renderSelect("python")}
      </div>
      {error && <div style={{ fontSize: 12, color: "#f87171" }}>{error}</div>}
    </section>
  );
}

export function ProjectsConfig({ activeCwd, onSelectProject, onProjectsChanged }: ProjectsConfigProps) {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(activeCwd);
  const [hoveredCwd, setHoveredCwd] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pathValue, setPathValue] = useState("");
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [editingCwd, setEditingCwd] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [draggedProjectCwd, setDraggedProjectCwd] = useState<string | null>(null);
  const [dropTargetCwd, setDropTargetCwd] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedProject = projects.find((project) => project.cwd === selectedCwd) ?? projects.find((project) => project.cwd === activeCwd) ?? projects[0] ?? null;

  const loadProjects = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/projects");
      const data = await res.json() as { projects?: ProjectInfo[]; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      const nextProjects = data.projects ?? [];
      setProjects(nextProjects);
      setSelectedCwd((current) => current && nextProjects.some((project) => project.cwd === current)
        ? current
        : activeCwd && nextProjects.some((project) => project.cwd === activeCwd)
          ? activeCwd
          : nextProjects[0]?.cwd ?? null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeCwd]);

  useEffect(() => { void loadProjects(); }, [loadProjects]);

  useEffect(() => {
    if (activeCwd && projects.some((project) => project.cwd === activeCwd)) setSelectedCwd(activeCwd);
  }, [activeCwd, projects]);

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
      setSelectedCwd(cwd);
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
      setSelectedCwd(cwd);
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
    if (!window.confirm("Remove this project from AnnoVibe? Sessions on disk will not be deleted.")) return;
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
      setSelectedCwd((current) => current === cwd ? null : current);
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
    const ordered = projects.map((project) => project.cwd).filter(Boolean);
    const draggedIndex = ordered.indexOf(draggedProjectCwd);
    const targetIndex = ordered.indexOf(targetCwd);
    if (draggedIndex < 0 || targetIndex < 0) {
      setDraggedProjectCwd(null);
      return;
    }
    ordered.splice(draggedIndex, 1);
    ordered.splice(targetIndex, 0, draggedProjectCwd);
    setProjects((prev) => {
      const map = new Map(prev.map((project) => [project.cwd, project]));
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
    <div style={{ height: "100%", overflow: "hidden", display: "flex", flexDirection: "column" }}>
      {error && (
        <div style={{ marginBottom: 12, padding: "10px 12px", borderRadius: 8, border: "1px solid rgba(248,113,113,0.35)", background: "rgba(248,113,113,0.08)", color: "#f87171", fontSize: 12 }}>
          {error}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginBottom: 14, flexShrink: 0 }}>
        <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
          <input
            type="text"
            value={pathValue}
            onChange={(event) => setPathValue(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") void addProject(); }}
            placeholder="/path/to/project"
            style={{ width: "100%", height: 30, padding: "0 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text)", fontSize: 12, fontFamily: "var(--font-mono)", outline: "none" }}
          />
        </div>
        <button type="button" disabled={busy === "add"} onClick={() => void addProject()} style={{ height: 30, padding: "0 11px", border: "none", borderRadius: 6, background: "var(--accent)", color: "#fff", cursor: "pointer", fontSize: 12, fontWeight: 500 }}>
          Add
        </button>
        <button type="button" onClick={() => setFolderPickerOpen(true)} style={{ ...smallButtonStyle, height: 30 }}>
          Browse…
        </button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(220px, 34%) minmax(0, 1fr)", gap: 14, minHeight: 0, flex: 1 }}>
        <aside style={{ ...panelStyle, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
          <div style={{ padding: "10px 12px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 700 }}>{totals.projects} Projects</div>
            <div style={{ marginTop: 3, color: "var(--text-dim)", fontSize: 11 }}>{totals.chats} chats total</div>
          </div>
          <div style={{ overflow: "auto", padding: 8, display: "grid", gap: 6 }}>
            {loading ? (
              <div style={{ padding: 12, color: "var(--text-muted)", fontSize: 12 }}>Loading projects...</div>
            ) : projects.length === 0 ? (
              <div style={{ padding: 12, color: "var(--text-muted)", fontSize: 12 }}>No projects yet.</div>
            ) : projects.map((project) => {
              const active = project.cwd === activeCwd;
              const selected = project.cwd === selectedProject?.cwd;
              const isDragged = draggedProjectCwd === project.cwd;
              const isDropTarget = dropTargetCwd === project.cwd && draggedProjectCwd !== project.cwd;
              const showRemove = hoveredCwd === project.cwd && !selected;
              return (
                <button
                  key={project.cwd}
                  type="button"
                  draggable
                  onClick={() => setSelectedCwd(project.cwd)}
                  onDragStart={(event) => handleDragStart(project.cwd, event)}
                  onDragOver={(event) => handleDragOver(project.cwd, event)}
                  onDrop={() => handleDrop(project.cwd)}
                  onDragEnd={handleDragEnd}
                  onMouseEnter={() => setHoveredCwd(project.cwd)}
                  onMouseLeave={() => setHoveredCwd(null)}
                  style={{
                    display: "grid",
                    gap: 4,
                    width: "100%",
                    textAlign: "left",
                    padding: "9px 10px",
                    border: `1px solid ${isDropTarget ? "rgba(37,99,235,0.45)" : selected ? "color-mix(in srgb, var(--accent) 45%, var(--border))" : "transparent"}`,
                    borderRadius: 8,
                    background: isDropTarget ? "rgba(37,99,235,0.06)" : selected ? "color-mix(in srgb, var(--accent) 8%, var(--bg-panel))" : "transparent",
                    color: "var(--text)",
                    cursor: "pointer",
                    opacity: isDragged ? 0.55 : 1,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12.5, fontWeight: selected ? 750 : 600 }}>{project.displayName}</span>
                    {active && <span style={{ fontSize: 10, color: "var(--accent)", fontWeight: 700 }}>current</span>}
                    {showRemove && (
                      <span
                        onClick={(event) => { event.stopPropagation(); void removeProject(project.cwd); }}
                        style={{ color: "#f87171", fontSize: 11, fontWeight: 650 }}
                      >
                        remove
                      </span>
                    )}
                  </div>
                  <div style={{ color: "var(--text-dim)", fontSize: 10.5, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={project.cwd}>
                    {shortenPath(project.cwd)}
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        <main style={{ minHeight: 0, overflow: "auto" }}>
          {!selectedProject ? (
            <div style={{ ...panelStyle, padding: 18, color: "var(--text-muted)", fontSize: 12 }}>Select a project to edit settings.</div>
          ) : (
            <div style={{ display: "grid", gap: 14 }}>
              <section style={{ ...panelStyle, padding: 14, display: "grid", gap: 12 }}>
                <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    {editingCwd === selectedProject.cwd ? (
                      <input
                        ref={inputRef}
                        value={renameValue}
                        onChange={(event) => setRenameValue(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") void saveRename(selectedProject.cwd);
                          if (event.key === "Escape") setEditingCwd(null);
                        }}
                        style={{ width: "min(420px, 100%)", height: 32, padding: "0 9px", border: "1px solid var(--accent)", borderRadius: 6, background: "var(--bg)", color: "var(--text)", fontSize: 13, outline: "none" }}
                      />
                    ) : (
                      <div style={{ color: "var(--text)", fontSize: 16, fontWeight: 750 }}>{selectedProject.displayName}</div>
                    )}
                    <div style={{ marginTop: 5, color: "var(--text-dim)", fontSize: 11, fontFamily: "var(--font-mono)", wordBreak: "break-all" }}>{selectedProject.cwd}</div>
                    <div style={{ marginTop: 7, color: "var(--text-muted)", fontSize: 11 }}>
                      {selectedProject.chatCount} chats / last {formatRelativeTime(projectLastAccessed(selectedProject))}{!selectedProject.exists ? " / path missing" : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {editingCwd === selectedProject.cwd ? (
                      <>
                        <button type="button" disabled={busy === `rename:${selectedProject.cwd}`} onClick={() => void saveRename(selectedProject.cwd)} style={{ ...smallButtonStyle, border: "none", background: "var(--accent)", color: "#fff" }}>Save</button>
                        <button type="button" onClick={() => setEditingCwd(null)} style={smallButtonStyle}>Cancel</button>
                      </>
                    ) : (
                      <>
                        <button type="button" onClick={() => onSelectProject?.(selectedProject.cwd)} style={{ ...smallButtonStyle, background: selectedProject.cwd === activeCwd ? "var(--accent)" : "var(--bg-panel)", color: selectedProject.cwd === activeCwd ? "#fff" : "var(--text-muted)" }}>
                          {selectedProject.cwd === activeCwd ? "Current" : "Switch"}
                        </button>
                        <button type="button" onClick={() => beginRename(selectedProject)} style={smallButtonStyle}>Rename</button>
                        <button type="button" disabled={busy === `remove:${selectedProject.cwd}`} onClick={() => void removeProject(selectedProject.cwd)} style={{ ...smallButtonStyle, border: "1px solid rgba(248,113,113,0.35)", background: "transparent", color: "#f87171" }}>Remove</button>
                      </>
                    )}
                  </div>
                </div>
              </section>

              <ProjectKernelSettings cwd={selectedProject.cwd} />

              <section style={{ ...panelStyle, padding: 14, display: "grid", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>WeCom IM</div>
                  <div style={{ marginTop: 3, fontSize: 11, color: "var(--text-dim)" }}>Project notification and chat gateway settings.</div>
                </div>
                <ProjectImPanel cwd={selectedProject.cwd} embedded />
              </section>
            </div>
          )}
        </main>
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
