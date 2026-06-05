"use client";

import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import type { ProjectInfo, SessionInfo } from "@/lib/types";
import { ConversationSearch } from "./ConversationSearch";
import { ProjectFolderPicker } from "./ProjectFolderPicker";
import { APP_NAME } from "@/lib/brand";

interface Props {
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean) => void;
  onNewSession?: (sessionId: string, cwd: string) => void;
  initialSessionId?: string | null;
  onInitialRestoreDone?: () => void;
  refreshKey?: number;
  onSessionDeleted?: (sessionId: string) => void;
  selectedCwd?: string | null;
  onCwdChange?: (cwd: string | null) => void;
}

const SESSION_TRUNCATE_LIMIT = 10;
const COLLAPSED_PROJECTS_KEY = "annovibe:sidebar:collapsed-projects";
const LEGACY_COLLAPSED_PROJECTS_KEY = "pidex:sidebar:collapsed-projects";
const COLLAPSED_PROJECTS_INITIALIZED_KEY = "annovibe:sidebar:collapsed-projects:init-v2";

function loadCollapsedProjects(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(COLLAPSED_PROJECTS_KEY)
      ?? window.localStorage.getItem(LEGACY_COLLAPSED_PROJECTS_KEY);
    return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

function saveCollapsedProjects(collapsed: Set<string>): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...collapsed]));
}

function sameStringSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

async function getResponseError(label: string, res: Response): Promise<string> {
  const fallback = `${label}: HTTP ${res.status}`;
  try {
    const data = await res.json() as { error?: unknown };
    return typeof data.error === "string" && data.error ? `${label}: ${data.error}` : fallback;
  } catch {
    return fallback;
  }
}

function formatRelativeTime(dateStr: string): string {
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

function shortenCwd(cwd: string, homeDir?: string): string {
  const path = (homeDir && cwd.startsWith(homeDir)) ? "~" + cwd.slice(homeDir.length) : cwd;
  const sep = path.includes("/") ? "/" : "\\";
  const parts = path.split(sep).filter(Boolean);
  if (parts.length <= 2) return path;
  return "…/" + parts.slice(-2).join(sep);
}

function projectNameFromCwd(cwd: string, homeDir?: string): string {
  if (!cwd) return "No Project";
  const normalized = cwd.replace(/[\\/]+$/, "");
  const sep = normalized.includes("/") ? "/" : "\\";
  const name = normalized.split(sep).filter(Boolean).pop();
  return name || shortenCwd(cwd, homeDir);
}

function projectLastAccessed(project: ProjectInfo): string {
  return project.lastAccessed ?? project.created ?? "";
}

interface ProjectGroup {
  project: ProjectInfo;
  cwd: string;
  displayName: string;
  sessions: SessionInfo[];
  lastAccessed: string;
}

interface SessionTreeNode {
  session: SessionInfo;
  children: SessionTreeNode[];
}

function buildSessionTree(sessions: SessionInfo[]): SessionTreeNode[] {
  const byId = new Map<string, SessionTreeNode>();
  for (const s of sessions) {
    byId.set(s.id, { session: s, children: [] });
  }

  // Build a map of parentSessionId chains so we can resolve missing ancestors
  const parentOf = new Map<string, string>();
  for (const s of sessions) {
    if (s.parentSessionId) parentOf.set(s.id, s.parentSessionId);
  }

  // Walk up the parentSessionId chain to find the nearest ancestor that exists in byId
  function resolveAncestor(id: string): string | null {
    let cur = parentOf.get(id);
    const visited = new Set<string>();
    while (cur) {
      if (visited.has(cur)) return null; // cycle guard
      visited.add(cur);
      if (byId.has(cur)) return cur;
      cur = parentOf.get(cur);
    }
    return null;
  }

  const roots: SessionTreeNode[] = [];
  for (const node of byId.values()) {
    const ancestor = resolveAncestor(node.session.id);
    if (ancestor) {
      byId.get(ancestor)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Sort each level by modified desc
  const sort = (nodes: SessionTreeNode[]) => {
    nodes.sort((a, b) => b.session.modified.localeCompare(a.session.modified));
    nodes.forEach((n) => sort(n.children));
  };
  sort(roots);
  return roots;
}

function containsSession(node: SessionTreeNode, sessionId: string | null): boolean {
  if (!sessionId) return false;
  if (node.session.id === sessionId) return true;
  return node.children.some((child) => containsSession(child, sessionId));
}

const SCRAMBLE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*";

function useScramble(target: string, running: boolean): string {
  const [display, setDisplay] = useState(target);
  const frameRef = useRef<number | null>(null);
  const iterRef = useRef(0);

  useEffect(() => {
    if (!running) {
      setDisplay(target);
      return;
    }
    iterRef.current = 0;
    const totalFrames = target.length * 4;

    const step = () => {
      iterRef.current += 1;
      const progress = iterRef.current / totalFrames;
      const resolved = Math.floor(progress * target.length);

      setDisplay(
        target
          .split("")
          .map((char, i) => {
            if (char === " ") return " ";
            if (i < resolved) return char;
            return SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
          })
          .join("")
      );

      if (iterRef.current < totalFrames) {
        frameRef.current = requestAnimationFrame(step);
      } else {
        setDisplay(target);
      }
    };

    frameRef.current = requestAnimationFrame(step);
    return () => { if (frameRef.current) cancelAnimationFrame(frameRef.current); };
  }, [target, running]);

  return display;
}

function AnnoVibeTitle() {
  const [showVersion, setShowVersion] = useState(false);
  const [scrambling, setScrambling] = useState(false);
  const revertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const target = showVersion ? `v${process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"}` : APP_NAME;
  const display = useScramble(target, scrambling);

  const triggerScramble = useCallback((toVersion: boolean) => {
    setShowVersion(toVersion);
    setScrambling(true);
    setTimeout(() => setScrambling(false), (toVersion ? 6 : 8) * 4 * (1000 / 60) + 100);
  }, []);

  const handleClick = useCallback(() => {
    if (revertTimerRef.current) clearTimeout(revertTimerRef.current);

    const next = !showVersion;
    triggerScramble(next);

    if (next) {
      revertTimerRef.current = setTimeout(() => triggerScramble(false), 3000);
    }
  }, [showVersion, triggerScramble]);

  useEffect(() => () => { if (revertTimerRef.current) clearTimeout(revertTimerRef.current); }, []);

  return (
    <button
      onClick={handleClick}
      style={{
        background: "none", border: "none", padding: 0, cursor: "default",
        fontWeight: 700, fontSize: 15, letterSpacing: "-0.01em",
        color: showVersion ? "var(--accent)" : "var(--text)",
        fontFamily: "var(--font-mono)",
        minWidth: "9ch",
      }}
    >
      {display}
    </button>
  );
}

export function SessionSidebar({ selectedSessionId, onSelectSession, onNewSession, initialSessionId, onInitialRestoreDone, refreshKey, onSessionDeleted, selectedCwd: selectedCwdProp, onCwdChange }: Props) {
  const [allSessions, setAllSessions] = useState<SessionInfo[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  const [homeDir, setHomeDir] = useState<string>("");
  const [customPathError, setCustomPathError] = useState<string | null>(null);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const [expandedSessionGroups, setExpandedSessionGroups] = useState<Set<string>>(() => new Set());
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => loadCollapsedProjects());
  const [projectDropdownOpen, setProjectDropdownOpen] = useState(false);
  const selectingSessionRef = useRef(false);
  const projectSelectSyncRef = useRef(false);
  const projectCollapseInitializedRef = useRef(false);
  const projectPickerRef = useRef<HTMLDivElement>(null);
  const loadSessions = useCallback(async (showLoading = false) => {
    try {
      if (showLoading) {
        setError(null);
        setLoading(true);
      }
      const [sessionsRes, projectsRes] = await Promise.all([
        fetch("/api/sessions"),
        fetch("/api/projects"),
      ]);
      if (!sessionsRes.ok) throw new Error(await getResponseError("sessions", sessionsRes));
      if (!projectsRes.ok) throw new Error(await getResponseError("projects", projectsRes));
      const sessionsData = await sessionsRes.json() as { sessions: SessionInfo[] };
      const projectsData = await projectsRes.json() as { projects: ProjectInfo[] };
      setAllSessions(sessionsData.sessions);
      setProjects(projectsData.projects);
      setError(null);
      // no-op — refresh signal handled by re-render
    } catch (e) {
      setError(String(e));
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const isFirst = !initialLoadDone.current;
    initialLoadDone.current = true;
    loadSessions(isFirst);
  }, [loadSessions, refreshKey]);

  useEffect(() => {
    fetch("/api/home").then((r) => r.json()).then((d: { home?: string }) => {
      if (d.home) setHomeDir(d.home);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const handler = (event: MouseEvent) => {
      if (projectPickerRef.current && !projectPickerRef.current.contains(event.target as Node)) {
        setProjectDropdownOpen(false);
        setCustomPathError(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const restoredRef = useRef(false);

  useEffect(() => {
    if (selectingSessionRef.current) {
      selectingSessionRef.current = false;
      return;
    }
    if (projectSelectSyncRef.current) {
      projectSelectSyncRef.current = false;
      return;
    }
    onCwdChange?.(selectedCwd);
  }, [selectedCwd, onCwdChange]);

  const registerProject = useCallback(async (cwd: string, create = false): Promise<boolean> => {
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, create }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) {
        setCustomPathError(data.error ?? `HTTP ${res.status}`);
        return false;
      }
      void loadSessions(false);
      return true;
    } catch (error) {
      setCustomPathError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, [loadSessions]);

  const touchProject = useCallback((cwd: string) => {
    fetch("/api/projects", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd, touch: true }),
    }).catch(() => {});
  }, []);

  const chooseProject = useCallback((cwd: string) => {
    projectSelectSyncRef.current = true;
    setSelectedCwd(cwd);
    setProjectDropdownOpen(false);
    setCustomPathError(null);
    setCollapsedProjects((prev) => {
      if (!prev.has(cwd)) return prev;
      const next = new Set(prev);
      next.delete(cwd);
      saveCollapsedProjects(next);
      return next;
    });
    onCwdChange?.(cwd);
    touchProject(cwd);
  }, [onCwdChange, touchProject]);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if (allSessions.length === 0 && projects.length === 0) return;

    if (selectedCwd === null) {
      // If restoring a session, set cwd to match that session
      if (initialSessionId && !restoredRef.current) {
        restoredRef.current = true;
        const target = allSessions.find((s) => s.id === initialSessionId);
        if (target) {
          setSelectedCwd(target.cwd);
          touchProject(target.cwd);
          onSelectSession(target, true);
          return;
        }
        // Session not found — notify parent so it can show the placeholder
        onInitialRestoreDone?.();
      }
      const firstProject = projects[0]?.cwd;
      if (firstProject) {
        setSelectedCwd(firstProject);
        touchProject(firstProject);
      }
    }
  }, [allSessions, projects, selectedCwd, initialSessionId, onSelectSession, onInitialRestoreDone, touchProject]);

  const handleDefaultCwd = useCallback(async () => {
    try {
      const res = await fetch("/api/default-cwd", { method: "POST" });
      const data = await res.json() as { cwd?: string; error?: string };
      if (data.cwd) {
        await registerProject(data.cwd, false);
        chooseProject(data.cwd);
        setProjectDropdownOpen(false);
      }
    } catch {
      // ignore
    }
  }, [chooseProject, registerProject]);

  const handleFolderPickerSelect = useCallback(async (path: string) => {
    const ok = await registerProject(path, false);
    if (!ok) return;
    chooseProject(path);
    setFolderPickerOpen(false);
    setCustomPathError(null);
  }, [chooseProject, registerProject]);

  const effectiveCwd = selectedCwdProp ?? selectedCwd;

  const createSessionInCwd = useCallback((cwd: string | null) => {
    if (!cwd) {
      setFolderPickerOpen(true);
      return;
    }
    // Generate a temporary UUID client-side — no backend call needed.
    // Pi will be spawned lazily when the user sends the first message.
    const tempId = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    onNewSession?.(tempId, cwd);
  }, [onNewSession]);

  const handleNewSession = useCallback(() => {
    createSessionInCwd(effectiveCwd);
  }, [createSessionInCwd, effectiveCwd]);

  const sortedProjects = useMemo(() => {
    const withActive = effectiveCwd && !projects.some((project) => project.cwd === effectiveCwd)
      ? [{
          cwd: effectiveCwd,
          displayName: projectNameFromCwd(effectiveCwd, homeDir),
          chatCount: allSessions.filter((session) => session.cwd === effectiveCwd).length,
          lastAccessed: null,
          created: null,
          exists: true,
          source: "manual" as const,
        }]
      : [];
    return [...withActive, ...projects].sort((a, b) => {
      if (effectiveCwd && a.cwd === effectiveCwd) return -1;
      if (effectiveCwd && b.cwd === effectiveCwd) return 1;
      const aTime = projectLastAccessed(a);
      const bTime = projectLastAccessed(b);
      if (aTime !== bTime) return bTime.localeCompare(aTime);
      return a.displayName.localeCompare(b.displayName);
    });
  }, [allSessions, effectiveCwd, homeDir, projects]);

  const projectGroups = useMemo<ProjectGroup[]>(() => {
    const sessionsByCwd = new Map<string, SessionInfo[]>();
    for (const session of allSessions) {
      const cwd = session.cwd || "";
      if (!sessionsByCwd.has(cwd)) sessionsByCwd.set(cwd, []);
      sessionsByCwd.get(cwd)!.push(session);
    }

    return sortedProjects.map((project) => {
      const sessions = [...(sessionsByCwd.get(project.cwd) ?? [])]
        .sort((a, b) => b.modified.localeCompare(a.modified));
      return {
        project,
        cwd: project.cwd,
        displayName: project.displayName || projectNameFromCwd(project.cwd, homeDir),
        sessions,
        lastAccessed: projectLastAccessed(project) || sessions[0]?.modified || "",
      };
    });
  }, [allSessions, homeDir, sortedProjects]);

  useEffect(() => {
    if (projectGroups.length === 0 || projectCollapseInitializedRef.current) return;
    projectCollapseInitializedRef.current = true;

    const firstCwd = projectGroups[0]?.cwd;
    if (!firstCwd) return;

    if (typeof window !== "undefined" && window.localStorage.getItem(COLLAPSED_PROJECTS_INITIALIZED_KEY)) {
      return;
    }

    const next = new Set(projectGroups.slice(1).map((group) => group.cwd));
    setCollapsedProjects((prev) => {
      if (sameStringSet(prev, next)) return prev;
      saveCollapsedProjects(next);
      return next;
    });
    if (typeof window !== "undefined") window.localStorage.setItem(COLLAPSED_PROJECTS_INITIALIZED_KEY, "1");
  }, [projectGroups]);

  const handleSelectSessionFromList = useCallback((session: SessionInfo, isRestore = false) => {
    if (session.cwd !== effectiveCwd) {
      selectingSessionRef.current = true;
      setSelectedCwd(session.cwd);
    }
    setCollapsedProjects((prev) => {
      if (!prev.has(session.cwd)) return prev;
      const next = new Set(prev);
      next.delete(session.cwd);
      saveCollapsedProjects(next);
      return next;
    });
    touchProject(session.cwd);
    onSelectSession(session, isRestore);
  }, [onSelectSession, effectiveCwd, touchProject]);

  const toggleProjectCollapsed = useCallback((cwd: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(cwd)) next.delete(cwd);
      else next.add(cwd);
      saveCollapsedProjects(next);
      return next;
    });
  }, []);

  const toggleExpandedSessions = useCallback((cwd: string) => {
    setExpandedSessionGroups((prev) => {
      const next = new Set(prev);
      if (next.has(cwd)) next.delete(cwd);
      else next.add(cwd);
      return next;
    });
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* Header */}
      <div
        style={{
          padding: "12px 10px 10px",
          borderBottom: "1px solid var(--border)",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <AnnoVibeTitle />
          <div style={{ display: "flex", gap: 6 }}>
            <button
              onClick={handleNewSession}
              disabled={!effectiveCwd}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
                background: "var(--bg-hover)",
                border: "1px solid var(--border)",
                color: effectiveCwd ? "var(--text-muted)" : "var(--text-dim)",
                cursor: effectiveCwd ? "pointer" : "not-allowed",
                height: 32,
                paddingLeft: 10,
                paddingRight: 12,
                borderRadius: 7,
                fontSize: 12,
                fontWeight: 500,
                letterSpacing: "-0.01em",
                flexShrink: 0,
                transition: "background 0.12s, color 0.12s, border-color 0.12s",
              }}
              title={effectiveCwd ? `New session in ${effectiveCwd}` : "Select a project first"}
              onMouseEnter={(e) => {
                if (!effectiveCwd) return;
                e.currentTarget.style.background = "var(--bg-selected)";
                e.currentTarget.style.color = "var(--accent)";
                e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "var(--bg-hover)";
                e.currentTarget.style.color = effectiveCwd ? "var(--text-muted)" : "var(--text-dim)";
                e.currentTarget.style.borderColor = "var(--border)";
              }}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="6" y1="1" x2="6" y2="11" />
                <line x1="1" y1="6" x2="11" y2="6" />
              </svg>
              New
            </button>
            <button
              onClick={() => setConversationSearchOpen(true)}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center",
                background: "var(--bg-hover)",
                border: "1px solid var(--border)",
                color: "var(--text-muted)",
                cursor: "pointer",
                width: 32, height: 32,
                borderRadius: 7,
                padding: 0,
                flexShrink: 0,
                transition: "background 0.12s, color 0.12s, border-color 0.12s",
              }}
              title="Search conversations"
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "var(--bg-selected)";
                e.currentTarget.style.color = "var(--accent)";
                e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "var(--bg-hover)";
                e.currentTarget.style.color = "var(--text-muted)";
                e.currentTarget.style.borderColor = "var(--border)";
              }}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="7" cy="7" r="4.4" />
                <path d="M10.4 10.4 13.2 13.2" />
              </svg>
            </button>
          </div>
        </div>

        {/* Project picker */}
        <div ref={projectPickerRef} style={{ position: "relative" }}>
          <button
            type="button"
            onClick={() => {
              setProjectDropdownOpen((value) => !value);
              setCustomPathError(null);
              void loadSessions(false);
            }}
            title={effectiveCwd ?? "Select project"}
            aria-expanded={projectDropdownOpen}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 10px",
              background: effectiveCwd ? "var(--bg-hover)" : "rgba(37,99,235,0.06)",
              border: effectiveCwd ? "1px solid var(--border)" : "1px solid rgba(37,99,235,0.4)",
              borderRadius: 7,
              color: "var(--text)",
              cursor: "pointer",
              fontSize: 12,
              textAlign: "left",
              transition: "border-color 0.15s, background 0.15s",
            }}
          >
            <span
              style={{
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                color: effectiveCwd ? "var(--text)" : "var(--text-dim)",
              }}
            >
              {effectiveCwd ? shortenCwd(effectiveCwd, homeDir) : (initialSessionId && !restoredRef.current ? "" : "Select project...")}
            </span>
            <svg
              width="10" height="10" viewBox="0 0 10 10" fill="none"
              stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
              style={{ transform: projectDropdownOpen ? "rotate(180deg)" : "none", transition: "transform 0.15s", flexShrink: 0, color: "var(--text-dim)" }}
            >
              <polyline points="2 3.5 5 6.5 8 3.5" />
            </svg>
          </button>

          {projectDropdownOpen && (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 4px)",
                left: 0,
                right: 0,
                zIndex: 100,
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                boxShadow: "0 6px 20px rgba(0,0,0,0.10)",
                overflow: "hidden",
              }}
            >
              {sortedProjects.length === 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setProjectDropdownOpen(false);
                    setFolderPickerOpen(true);
                  }}
                  style={{
                    width: "100%",
                    padding: "9px 10px",
                    border: "none",
                    borderBottom: "1px solid var(--border)",
                    background: "none",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    textAlign: "left",
                    fontSize: 11,
                  }}
                >
                  Open a project directory
                </button>
              ) : (
                <div style={{ maxHeight: 260, overflowY: "auto" }}>
                  {sortedProjects.map((project) => {
                    const active = project.cwd === effectiveCwd;
                    const last = projectLastAccessed(project);
                    return (
                      <button
                        key={project.cwd}
                        type="button"
                        onClick={() => {
                          chooseProject(project.cwd);
                          setCustomPathError(null);
                        }}
                        title={project.cwd}
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          gap: 7,
                          padding: "8px 10px",
                          border: "none",
                          borderBottom: "1px solid var(--border)",
                          background: active ? "var(--bg-selected)" : "transparent",
                          color: active ? "var(--text)" : "var(--text-muted)",
                          cursor: "pointer",
                          textAlign: "left",
                          fontSize: 11,
                          fontFamily: "var(--font-mono)",
                        }}
                      >
                        {active ? (
                          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                            <polyline points="1.5 5 4 7.5 8.5 2.5" />
                          </svg>
                        ) : (
                          <span style={{ width: 10, flexShrink: 0 }} />
                        )}
                        <span style={{ minWidth: 0, flex: 1 }}>
                          <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: active ? 650 : 500 }}>
                              {project.displayName}
                            </span>
                            {!project.exists && <span style={{ flexShrink: 0, color: "#f87171", fontSize: 10 }}>missing</span>}
                          </span>
                          <span style={{ display: "block", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)", color: "var(--text-dim)", fontSize: 10 }}>
                            {shortenCwd(project.cwd, homeDir)}
                          </span>
                        </span>
                        <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10, textAlign: "right" }}>
                          <span style={{ display: "block" }}>{project.chatCount}</span>
                          {last && <span style={{ display: "block", marginTop: 2 }}>{formatRelativeTime(last)}</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  void handleDefaultCwd();
                }}
                style={projectMenuActionStyle}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <path d="M1 3A1 1 0 0 1 2 2H4L5 3.5H8.5a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 1 8V3Z" />
                </svg>
                <span>Use default directory</span>
              </button>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setCustomPathError(null);
                  setProjectDropdownOpen(false);
                  setFolderPickerOpen(true);
                }}
                style={projectMenuActionStyle}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" style={{ flexShrink: 0 }}>
                  <line x1="5" y1="1" x2="5" y2="9" />
                  <line x1="1" y1="5" x2="9" y2="5" />
                </svg>
                <span>Add path...</span>
              </button>
              {customPathError && (
                <div style={{ padding: "6px 10px 8px", color: "#f87171", fontSize: 10, lineHeight: 1.4, overflowWrap: "anywhere" }}>
                  {customPathError}
                </div>
              )}
            </div>
          )}
        </div>

      </div>

      <ConversationSearch
        open={conversationSearchOpen}
        cwd={effectiveCwd}
        homeDir={homeDir}
        onClose={() => setConversationSearchOpen(false)}
        onSelectSession={(session) => {
          handleSelectSessionFromList(session);
        }}
      />

      {/* Project/session list */}
      <div style={{ flex: "1 1 auto", overflowY: "auto", padding: "6px 8px 8px", minHeight: 80 }}>
        {loading && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            Loading...
          </div>
        )}
        {error && (
          <div style={{ padding: "12px 14px", color: "#f87171", fontSize: 12 }}>
            {error}
          </div>
        )}
        {!loading && !error && projectGroups.length === 0 && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            Open or create a project to start chatting.
          </div>
        )}
        {!loading && !error && projectGroups.map((group) => {
          const isCollapsed = collapsedProjects.has(group.cwd);
          const isCurrentProject = group.cwd === effectiveCwd;
          const isExpandedSessions = expandedSessionGroups.has(group.cwd);
          const tree = buildSessionTree(group.sessions);
          const flatRootCount = tree.length;
          let visibleTree = tree;
          if (flatRootCount > SESSION_TRUNCATE_LIMIT && !isExpandedSessions) {
            visibleTree = tree.slice(0, SESSION_TRUNCATE_LIMIT);
            const activeRoot = tree.find((node) => containsSession(node, selectedSessionId));
            if (activeRoot && !visibleTree.includes(activeRoot)) visibleTree = [...visibleTree, activeRoot];
          }
          const hiddenCount = flatRootCount - visibleTree.length;

          return (
            <div key={group.cwd || "__no_project"} style={{ marginBottom: 6 }}>
              <ProjectGroupHeader
                group={group}
                homeDir={homeDir}
                isCurrent={isCurrentProject}
                isCollapsed={isCollapsed}
                onToggle={() => toggleProjectCollapsed(group.cwd)}
                onSelect={() => chooseProject(group.cwd)}
                onNewSession={(event) => {
                  event.stopPropagation();
                  chooseProject(group.cwd);
                  createSessionInCwd(group.cwd);
                }}
              />
              {!isCollapsed && (
                <div style={{ marginTop: 2, overflow: "hidden", borderRadius: 7 }}>
                  {group.sessions.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        chooseProject(group.cwd);
                        createSessionInCwd(group.cwd);
                      }}
                      style={{
                        width: "100%",
                        padding: "10px 12px",
                        background: "transparent",
                        border: "none",
                        color: "var(--text-muted)",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: 12,
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--text-muted)"; }}
                    >
                      Start a new session in this project
                    </button>
                  ) : (
                    visibleTree.map((node) => (
                      <SessionTreeItem
                        key={node.session.id}
                        node={node}
                        selectedSessionId={selectedSessionId}
                        onSelectSession={handleSelectSessionFromList}
                        onRenamed={loadSessions}
                        onSessionDeleted={(id) => {
                          onSessionDeleted?.(id);
                          loadSessions();
                        }}
                        depth={0}
                      />
                    ))
                  )}
                  {(isExpandedSessions || hiddenCount > 0) && flatRootCount > SESSION_TRUNCATE_LIMIT && (
                    <button
                      type="button"
                      onClick={() => toggleExpandedSessions(group.cwd)}
                      style={{
                        width: "100%",
                        padding: "6px 10px",
                        background: "transparent",
                        border: "none",
                        color: "var(--text-dim)",
                        cursor: "pointer",
                        fontSize: 11,
                        textAlign: "center",
                      }}
                    >
                      {isExpandedSessions ? "Show less" : `Show ${Math.max(0, hiddenCount)} more`}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ProjectFolderPicker
        open={folderPickerOpen}
        initialPath={effectiveCwd || homeDir || null}
        onClose={() => setFolderPickerOpen(false)}
        onSelect={(path) => void handleFolderPickerSelect(path)}
      />
    </div>
  );
}

function ProjectGroupHeader({
  group,
  homeDir,
  isCurrent,
  isCollapsed,
  onToggle,
  onSelect,
  onNewSession,
}: {
  group: ProjectGroup;
  homeDir: string;
  isCurrent: boolean;
  isCollapsed: boolean;
  onToggle: () => void;
  onSelect: () => void;
  onNewSession: (event: React.MouseEvent) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const last = group.lastAccessed;

  const handleClick = useCallback(() => {
    if (isCurrent) {
      onToggle();
    } else {
      onSelect();
    }
  }, [isCurrent, onSelect, onToggle]);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          handleClick();
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={group.cwd}
      style={{
        width: "100%",
        minHeight: 42,
        display: "flex",
        alignItems: "center",
        gap: 7,
        padding: "7px 8px",
        background: isCurrent ? "var(--bg-selected)" : hovered ? "var(--bg-hover)" : "transparent",
        border: "none",
        borderLeft: isCurrent ? "2px solid var(--accent)" : "2px solid transparent",
        borderRadius: 7,
        color: "var(--text)",
        cursor: "pointer",
        textAlign: "left",
        overflow: "hidden",
        transition: "background 0.12s",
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
        style={{
          transform: isCollapsed ? "none" : "rotate(90deg)",
          transition: "transform 0.15s",
          flexShrink: 0,
          color: "var(--text-dim)",
        }}
      >
        <polyline points="3 2 7 5 3 8" />
      </svg>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: isCurrent ? "var(--accent)" : "var(--text-dim)" }}>
        {isCollapsed ? (
          <path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3l1.2 1.5H13A1.5 1.5 0 0 1 14.5 6v5A1.5 1.5 0 0 1 13 12.5H3A1.5 1.5 0 0 1 1.5 11V4.5Z" />
        ) : (
          <path d="M1.5 5A1.5 1.5 0 0 1 3 3.5h3l1.2 1.5H13A1.5 1.5 0 0 1 14.5 6.5L13.6 11A1.5 1.5 0 0 1 12.1 12.5H3A1.5 1.5 0 0 1 1.5 11V5Z" />
        )}
      </svg>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12, fontWeight: isCurrent ? 650 : 600, color: "var(--text)" }}>
            {group.displayName}
          </span>
          {!group.project.exists && <span style={{ flexShrink: 0, color: "#f87171", fontSize: 10 }}>missing</span>}
        </div>
        <div style={{ marginTop: 2, display: "flex", gap: 8, minWidth: 0, color: "var(--text-dim)", fontSize: 10 }}>
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>
            {shortenCwd(group.cwd, homeDir)}
          </span>
          <span style={{ flexShrink: 0 }}>
            {group.sessions.length} chat{group.sessions.length === 1 ? "" : "s"}
          </span>
          {last && <span style={{ flexShrink: 0 }}>{formatRelativeTime(last)}</span>}
        </div>
      </div>
      <button
        type="button"
        onClick={onNewSession}
        title="New chat in this project"
        tabIndex={hovered ? 0 : -1}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 24,
          height: 24,
          padding: 0,
          border: "1px solid var(--border)",
          borderRadius: 6,
          background: "var(--bg-hover)",
          color: "var(--text-muted)",
          cursor: "pointer",
          flexShrink: 0,
          opacity: hovered ? 1 : 0,
          pointerEvents: hovered ? "auto" : "none",
          transition: "opacity 0.12s, background 0.12s, color 0.12s, border-color 0.12s",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = "var(--bg-selected)";
          e.currentTarget.style.color = "var(--accent)";
          e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = "var(--bg-hover)";
          e.currentTarget.style.color = "var(--text-muted)";
          e.currentTarget.style.borderColor = "var(--border)";
        }}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
          <line x1="6" y1="1.5" x2="6" y2="10.5" />
          <line x1="1.5" y1="6" x2="10.5" y2="6" />
        </svg>
      </button>
    </div>
  );
}

function SessionTreeItem({
  node,
  selectedSessionId,
  onSelectSession,
  onRenamed,
  onSessionDeleted,
  depth,
}: {
  node: SessionTreeNode;
  selectedSessionId: string | null;
  onSelectSession: (s: SessionInfo) => void;
  onRenamed?: () => void;
  onSessionDeleted?: (id: string) => void;
  depth: number;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const hasChildren = node.children.length > 0;

  return (
    <div>
      <div style={{ position: "relative" }}>
        {/* Indent line for child sessions */}
        {depth > 0 && (
          <div style={{
            position: "absolute",
            left: depth * 12 + 6,
            top: 0, bottom: 0,
            width: 1,
            background: "var(--border)",
            pointerEvents: "none",
          }} />
        )}
        <SessionItem
          session={node.session}
          isSelected={node.session.id === selectedSessionId}
          onClick={() => onSelectSession(node.session)}
          onRenamed={onRenamed}
          onDeleted={(id) => onSessionDeleted?.(id)}
          depth={depth}
          hasChildren={hasChildren}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((v) => !v)}
        />
      </div>
      {hasChildren && !collapsed && (
        <div>
          {node.children.map((child) => (
            <SessionTreeItem
              key={child.session.id}
              node={child}
              selectedSessionId={selectedSessionId}
              onSelectSession={onSelectSession}
              onRenamed={onRenamed}
              onSessionDeleted={onSessionDeleted}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SessionItem({
  session,
  isSelected,
  onClick,
  onRenamed,
  onDeleted,
  depth = 0,
  hasChildren = false,
  collapsed = false,
  onToggleCollapse,
}: {
  session: SessionInfo;
  isSelected: boolean;
  onClick: () => void;
  onRenamed?: () => void;
  onDeleted?: (id: string) => void;
  depth?: number;
  hasChildren?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const title = session.name || session.firstMessage.slice(0, 50) || session.id.slice(0, 12);

  const startRename = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setRenameValue(session.name ?? "");
    setRenaming(true);
    setTimeout(() => inputRef.current?.select(), 0);
  }, [session.name]);

  const commitRename = useCallback(async () => {
    const name = renameValue.trim();
    setRenaming(false);
    if (name === (session.name ?? "")) return;
    try {
      await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      onRenamed?.();
    } catch {
      // ignore
    }
  }, [renameValue, session.id, session.name, onRenamed]);

  const handleDeleteClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDelete(true);
  }, []);

  const handleDeleteConfirm = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDelete(false);
    setDeleting(true);
    try {
      await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" });
      onDeleted?.(session.id);
    } catch {
      setDeleting(false);
    }
  }, [session.id, onDeleted]);

  const handleDeleteCancel = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDelete(false);
  }, []);

  // Fixed-height outer wrapper — content swaps in place so the list never reflows
  const ITEM_HEIGHT = 54;

  return (
    <div
      onClick={confirmDelete || renaming ? undefined : onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); }}
      style={{
        height: ITEM_HEIGHT,
        display: "flex",
        alignItems: "center",
        paddingLeft: depth > 0 ? depth * 12 + 14 : 14,
        paddingRight: 8,
        cursor: confirmDelete || renaming ? "default" : "pointer",
        background: confirmDelete
          ? "rgba(239,68,68,0.06)"
          : isSelected ? "var(--bg-selected)" : hovered ? "var(--bg-hover)" : "transparent",
        borderLeft: confirmDelete
          ? "2px solid #ef4444"
          : isSelected ? "2px solid var(--accent)" : "2px solid transparent",
        transition: "background 0.1s",
        opacity: deleting ? 0.5 : 1,
        gap: 6,
        overflow: "hidden",
      }}
    >
      {confirmDelete ? (
        /* ── Delete confirmation: same height, two flat buttons ── */
        <>
          <div style={{ flex: 1, minWidth: 0, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            Delete <span style={{ fontWeight: 600 }}>&ldquo;{title.slice(0, 22)}{title.length > 22 ? "…" : ""}&rdquo;</span>?
          </div>
          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            <button
              onClick={handleDeleteConfirm}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                height: 30, padding: "0 11px",
                background: "#ef4444", border: "none",
                borderRadius: 6, color: "#fff",
                cursor: "pointer", fontSize: 12, fontWeight: 600,
                whiteSpace: "nowrap",
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6M14 11v6" />
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
              </svg>
              Delete
            </button>
            <button
              onClick={handleDeleteCancel}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center",
                height: 30, padding: "0 11px",
                background: "var(--bg)", border: "1px solid var(--border)",
                borderRadius: 6, color: "var(--text-muted)",
                cursor: "pointer", fontSize: 12, fontWeight: 500,
                whiteSpace: "nowrap",
              }}
            >
              Cancel
            </button>
          </div>
        </>
      ) : renaming ? (
        /* ── Rename: input fills the same row ── */
        <input
          ref={inputRef}
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setRenaming(false);
          }}
          autoFocus
          style={{
            flex: 1,
            fontSize: 12,
            padding: "5px 8px",
            border: "1px solid var(--accent)",
            borderRadius: 5,
            outline: "none",
            background: "var(--bg)",
            color: "var(--text)",
            height: 30,
          }}
        />
      ) : (
        /* ── Normal view ── */
        <>
          {/* Fork indicator for child sessions */}
          {depth > 0 && (
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 12,
                fontWeight: isSelected ? 500 : 400,
                lineHeight: 1.4,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                color: "var(--text)",
              }}
              title={title}
            >
              {title}
            </div>
            <div style={{ marginTop: 2, display: "flex", gap: 8, color: "var(--text-dim)", fontSize: 11 }}>
              <span title={session.modified}>{formatRelativeTime(session.modified)}</span>
              <span>{session.messageCount} msgs</span>
            </div>
          </div>

          {/* Collapse toggle — always visible when has children */}
          {hasChildren && (
            <button
              onClick={(e) => { e.stopPropagation(); onToggleCollapse?.(); }}
              title={collapsed ? "Expand forks" : "Collapse forks"}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center",
                width: 20, height: 20, padding: 0, flexShrink: 0,
                background: "none", border: "none",
                color: "var(--text-dim)", cursor: "pointer",
                transform: collapsed ? "rotate(-90deg)" : "none",
                transition: "transform 0.15s",
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="2 3.5 5 6.5 8 3.5" />
              </svg>
            </button>
          )}

          {/* Action buttons — shown on hover */}
          {hovered && (
            <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
              <button
                onClick={startRename}
                title="Rename"
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: 32, height: 32, padding: 0,
                  background: "var(--bg-hover)", border: "1px solid var(--border)",
                  borderRadius: 7, color: "var(--text-muted)",
                  cursor: "pointer", flexShrink: 0,
                  transition: "background 0.12s, color 0.12s, border-color 0.12s",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--bg-selected)";
                  e.currentTarget.style.color = "var(--accent)";
                  e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = "var(--text-muted)";
                  e.currentTarget.style.borderColor = "var(--border)";
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                </svg>
              </button>
              <button
                onClick={handleDeleteClick}
                title="Delete"
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: 32, height: 32, padding: 0,
                  background: "var(--bg-hover)", border: "1px solid var(--border)",
                  borderRadius: 7, color: "var(--text-muted)",
                  cursor: "pointer", flexShrink: 0,
                  transition: "background 0.12s, color 0.12s, border-color 0.12s",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "rgba(239,68,68,0.08)";
                  e.currentTarget.style.color = "#ef4444";
                  e.currentTarget.style.borderColor = "rgba(239,68,68,0.35)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = "var(--text-muted)";
                  e.currentTarget.style.borderColor = "var(--border)";
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  <path d="M10 11v6M14 11v6" />
                  <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                </svg>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const projectMenuActionStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 7,
  width: "100%",
  padding: "8px 10px",
  background: "none",
  border: "none",
  color: "var(--text-muted)",
  cursor: "pointer",
  textAlign: "left",
  fontSize: 11,
};
