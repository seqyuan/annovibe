"use client";

import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import type { ProjectInfo, SessionInfo } from "@/lib/types";
import { ConversationSearch } from "./ConversationSearch";
import { ProjectFolderPicker } from "./ProjectFolderPicker";
import { APP_NAME } from "@/lib/brand";
import { subscribeRunningSessionIds } from "@/lib/running-session-feed";

interface Props {
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean) => void;
  onNewSession?: (sessionId: string, cwd: string) => void;
  onNewWorkbench?: (cwd: string) => void;
  initialSessionId?: string | null;
  onInitialRestoreDone?: () => void;
  /** Session id to restore after a project switch (workspace memory). */
  restoreSessionId?: string | null;
  onRestoreSessionDone?: () => void;
  refreshKey?: number;
  onSessionDeleted?: (sessionId: string) => void;
  selectedCwd?: string | null;
  onCwdChange?: (cwd: string | null) => void;
}

type NewSessionKind = "agent" | "workbench";
type FolderPickerMode = "project" | "agent" | "workbench";

const SESSION_TRUNCATE_LIMIT = 10;
const SIDEBAR_FETCH_TIMEOUT_MS = 60_000;
const COLLAPSED_PROJECTS_KEY = "annovibe:sidebar:collapsed-projects";
const LEGACY_COLLAPSED_PROJECTS_KEY = "pidex:sidebar:collapsed-projects";
const COLLAPSED_PROJECTS_INITIALIZED_KEY = "annovibe:sidebar:collapsed-projects:init-v3";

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

function abortTimeoutError(message: string): DOMException {
  return new DOMException(message, "TimeoutError");
}

function sidebarFetchError(error: unknown, fallback: string): string {
  if (error instanceof DOMException
    && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return fallback;
  }
  if (error instanceof Error && /aborted without reason|AbortError/i.test(error.message)) {
    return fallback;
  }
  return error instanceof Error ? error.message : String(error);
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

function jitterMs(ms: number): number {
  const range = ms * 0.2;
  return ms + (Math.random() * 2 - 1) * range;
}

function backoffMs(attempt: number): number {
  const base = [250, 500, 1000, 2000][Math.min(Math.max(attempt, 0), 3)] ?? 2000;
  return Math.random() * base;
}

function maxIso(a: string | null | undefined, b: string | null | undefined): string | null {
  const av = a ? new Date(a).getTime() : Number.NEGATIVE_INFINITY;
  const bv = b ? new Date(b).getTime() : Number.NEGATIVE_INFINITY;
  if (!Number.isFinite(av) && !Number.isFinite(bv)) return null;
  return av >= bv ? (a ?? null) : (b ?? null);
}

interface ProjectGroup {
  project: ProjectInfo;
  cwd: string;
  displayName: string;
  sessions: SessionInfo[];
  sessionsState?: ProjectSessionsState;
  chatCount: number;
  lastAccessed: string;
}

interface ProjectSessionsState {
  sessions: SessionInfo[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  stale?: boolean;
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
    nodes.sort((a, b) => (b.session.modified || "").localeCompare(a.session.modified || ""));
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

export function SessionSidebar({ selectedSessionId, onSelectSession, onNewSession, onNewWorkbench, initialSessionId, onInitialRestoreDone, restoreSessionId, onRestoreSessionDone, refreshKey, onSessionDeleted, selectedCwd: selectedCwdProp, onCwdChange }: Props) {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [sessionsByCwd, setSessionsByCwd] = useState<Record<string, ProjectSessionsState>>({});
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const sseAuthoritativeRef = useRef(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  const [homeDir, setHomeDir] = useState<string>("");
  const [customPathError, setCustomPathError] = useState<string | null>(null);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [folderPickerMode, setFolderPickerMode] = useState<FolderPickerMode>("project");
  const [newSessionChooserCwd, setNewSessionChooserCwd] = useState<string | null>(null);
  const [newSessionChooserOpen, setNewSessionChooserOpen] = useState(false);
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const [expandedSessionGroups, setExpandedSessionGroups] = useState<Set<string>>(() => new Set());
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => loadCollapsedProjects());
  const [draggedProjectCwd, setDraggedProjectCwd] = useState<string | null>(null);
  const [dropTargetCwd, setDropTargetCwd] = useState<string | null>(null);
  const [projectActionBusy, setProjectActionBusy] = useState<string | null>(null);
  const [projectDropdownOpen, setProjectDropdownOpen] = useState(false);
  const projectDropdownRef = useRef<HTMLDivElement>(null);
  const selectingSessionRef = useRef(false);
  const projectSelectSyncRef = useRef(false);
  const projectCollapseInitializedRef = useRef(false);
  const inflightSessionLoadsRef = useRef<Map<string, Promise<void>>>(new Map());

  // ── Live-refresh data layer ──────────────────────────────────────────────
  const projectLiveRef = useRef({ revision: null as string | null, seq: 0, retry: 0, inFlight: false });
  const cwdLiveRef = useRef<Record<string, { revision: string | null; seq: number; retry: number; inFlight: boolean }>>({});
  const retryTimersRef = useRef<Record<string, ReturnType<typeof setTimeout> | null>>({});
  const probeTimersRef = useRef<Record<string, ReturnType<typeof setTimeout> | null>>({});
  const loadedCwdsRef = useRef<Set<string>>(new Set());

  function getCwdLive(cwd: string) {
    let entry = cwdLiveRef.current[cwd];
    if (!entry) {
      entry = { revision: null, seq: 0, retry: 0, inFlight: false };
      cwdLiveRef.current[cwd] = entry;
    }
    return entry;
  }

  const scheduleRetry = useCallback((key: string, attempt: number, fn: () => void) => {
    const existing = retryTimersRef.current[key];
    if (existing) clearTimeout(existing);
    retryTimersRef.current[key] = setTimeout(() => {
      retryTimersRef.current[key] = null;
      fn();
    }, backoffMs(attempt));
  }, []);

  const scheduleProbe = useCallback((key: string, fn: () => void) => {
    const existing = probeTimersRef.current[key];
    if (existing) clearTimeout(existing);
    probeTimersRef.current[key] = setTimeout(() => {
      probeTimersRef.current[key] = null;
      fn();
    }, 120);
  }, []);

  const loadProjects = useCallback(async (showLoading = false, opts: { force?: boolean } = {}) => {
    const live = projectLiveRef.current;
    const seq = ++live.seq;
    live.inFlight = true;
    try {
      if (showLoading) setInitialLoading(true);
      const controller = new AbortController();
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        timeoutId = setTimeout(
          () => controller.abort(abortTimeoutError("Project loading timed out")),
          SIDEBAR_FETCH_TIMEOUT_MS,
        );
        const url = opts.force ? "/api/projects?force=1" : "/api/projects";
        const projectsRes = await fetch(url, { signal: controller.signal });
        if (!projectsRes.ok) throw new Error(await getResponseError("projects", projectsRes));
        const projectsData = await projectsRes.json() as { projects: ProjectInfo[]; revision?: string | null; stale?: boolean };
        if (seq !== live.seq) return;
        if (projectsData.stale) {
          scheduleRetry("projects", live.retry++, () => void loadProjects(false));
          return;
        }
        live.retry = 0;
        if (projectsData.revision) live.revision = projectsData.revision;
        setProjects(projectsData.projects);
        setError(null);
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (e) {
      if (seq !== live.seq) return;
      const message = sidebarFetchError(e, "Loading projects timed out. Codex may still be starting; click Refresh to retry.");
      setError(message);
      scheduleRetry("projects", live.retry++, () => void loadProjects(false));
    } finally {
      if (seq === live.seq) live.inFlight = false;
      if (showLoading) setInitialLoading(false);
    }
  }, [scheduleRetry]);

  const loadSessionsForCwd = useCallback(async (cwd: string | null, showLoading = false, opts: { force?: boolean } = {}) => {
    if (!cwd) return;

    // Deduplicate concurrent loads for the same CWD
    const existing = inflightSessionLoadsRef.current.get(cwd);
    if (existing) return existing;

    const promise = (async () => {
      const live = getCwdLive(cwd);
      const seq = ++live.seq;
      live.inFlight = true;
      setSessionsByCwd((prev) => ({
        ...prev,
        [cwd]: {
          sessions: prev[cwd]?.sessions ?? [],
          loaded: prev[cwd]?.loaded ?? false,
          error: null,
          loading: true,
          stale: prev[cwd]?.stale ?? false,
        },
      }));
      try {
        if (showLoading) setInitialLoading(true);
        const controller = new AbortController();
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        try {
          timeoutId = setTimeout(
            () => controller.abort(abortTimeoutError("Chat loading timed out")),
            SIDEBAR_FETCH_TIMEOUT_MS,
          );
          const url = opts.force
            ? `/api/sessions?cwd=${encodeURIComponent(cwd)}&force=1`
            : `/api/sessions?cwd=${encodeURIComponent(cwd)}`;
          const sessionsRes = await fetch(url, { signal: controller.signal });
          if (!sessionsRes.ok) throw new Error(await getResponseError("sessions", sessionsRes));
          const sessionsData = await sessionsRes.json() as { sessions: SessionInfo[]; runningSessionIds?: string[]; revision?: string | null; stale?: boolean };
          if (seq !== live.seq) return;
          // Use fetched running IDs as initial fallback before SSE connects
          if (sessionsData.runningSessionIds && !sseAuthoritativeRef.current) {
            setRunningSessionIds(new Set(sessionsData.runningSessionIds));
          }
          if (sessionsData.stale) {
            setSessionsByCwd((prev) => ({
              ...prev,
              [cwd]: {
                sessions: prev[cwd]?.sessions ?? [],
                loaded: prev[cwd]?.loaded ?? false,
                loading: false,
                error: null,
                stale: (prev[cwd]?.sessions?.length ?? 0) > 0,
              },
            }));
            scheduleRetry(`cwd:${cwd}`, live.retry++, () => void loadSessionsForCwd(cwd, false));
            return;
          }
          live.retry = 0;
          if (sessionsData.revision) live.revision = sessionsData.revision;
          loadedCwdsRef.current.add(cwd);
          setSessionsByCwd((prev) => ({
            ...prev,
            [cwd]: {
              sessions: sessionsData.sessions,
              loaded: true,
              loading: false,
              error: null,
              stale: false,
            },
          }));
        } finally {
          clearTimeout(timeoutId);
        }
      } catch (e) {
        if (seq !== live.seq) return;
        const nextError = sidebarFetchError(
          e,
          "Loading chats timed out. Codex may still be starting; click Refresh to retry.",
        );
        setSessionsByCwd((prev) => ({
          ...prev,
          [cwd]: {
            sessions: prev[cwd]?.sessions ?? [],
            loaded: prev[cwd]?.loaded ?? false,
            loading: false,
            error: nextError,
            stale: (prev[cwd]?.sessions?.length ?? 0) > 0,
          },
        }));
        scheduleRetry(`cwd:${cwd}`, live.retry++, () => void loadSessionsForCwd(cwd, false));
      } finally {
        if (seq === live.seq) live.inFlight = false;
        if (showLoading) setInitialLoading(false);
        inflightSessionLoadsRef.current.delete(cwd);
      }
    })();

    inflightSessionLoadsRef.current.set(cwd, promise);
    return promise;
  }, [scheduleRetry]);

  const probeProject = useCallback(async () => {
    const live = projectLiveRef.current;
    if (live.inFlight) return;
    const url = live.revision
      ? `/api/projects?fingerprint=1&revision=${encodeURIComponent(live.revision)}`
      : "/api/projects?fingerprint=1";
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(await getResponseError("projects", res));
      const data = await res.json() as { unchanged?: boolean; stale?: boolean };
      if (data.stale) { scheduleRetry("projects", live.retry++, () => void probeProject()); return; }
      if (data.unchanged === true) return;
      void loadProjects(false);
    } catch {
      scheduleRetry("projects", live.retry++, () => void probeProject());
    }
  }, [loadProjects, scheduleRetry]);

  const probeCwd = useCallback(async (cwd: string) => {
    const live = getCwdLive(cwd);
    if (live.inFlight) return;
    const url = live.revision
      ? `/api/sessions?cwd=${encodeURIComponent(cwd)}&fingerprint=1&revision=${encodeURIComponent(live.revision)}`
      : `/api/sessions?cwd=${encodeURIComponent(cwd)}&fingerprint=1`;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(await getResponseError("sessions", res));
      const data = await res.json() as { unchanged?: boolean; stale?: boolean };
      if (data.stale) { scheduleRetry(`cwd:${cwd}`, live.retry++, () => void probeCwd(cwd)); return; }
      if (data.unchanged === true) return;
      void loadSessionsForCwd(cwd, false);
    } catch {
      scheduleRetry(`cwd:${cwd}`, live.retry++, () => void probeCwd(cwd));
    }
  }, [loadSessionsForCwd, scheduleRetry]);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const isFirst = !initialLoadDone.current;
    initialLoadDone.current = true;
    // Always load in background — never block the sidebar with a spinner.
    loadProjects(isFirst);
  }, [loadProjects, refreshKey]);

  useEffect(() => {
    fetch("/api/home").then((r) => r.json()).then((d: { home?: string }) => {
      if (d.home) setHomeDir(d.home);
    }).catch(() => {});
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

  const registerProject = useCallback(async (cwd: string, create = false): Promise<string | null> => {
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, create }),
      });
      const data = await res.json() as { error?: string; ok?: boolean; project?: { cwd?: string } };
      if (!res.ok || data.error) {
        setCustomPathError(data.error ?? `HTTP ${res.status}`);
        return null;
      }
      void loadProjects(false);
      return data.project?.cwd ?? cwd;
    } catch (error) {
      setCustomPathError(error instanceof Error ? error.message : String(error));
      return null;
    }
  }, [loadProjects]);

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
    void loadSessionsForCwd(cwd, false);
  }, [loadSessionsForCwd, onCwdChange, touchProject]);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if (projects.length === 0) return;

    if (selectedCwd === null) {
      // If restoring a session, set cwd to match that session
      if (initialSessionId && !restoredRef.current) {
        restoredRef.current = true;
        const allLoadedSessions = Object.values(sessionsByCwd)
          .flatMap((state) => state.sessions);
        const target = allLoadedSessions.find((s) => s.id === initialSessionId);
        if (target) {
          setSelectedCwd(target.cwd);
          touchProject(target.cwd);
          onSelectSession(target, true);
          return;
        }
        // Session not found in loaded sessions — try fetching it
        fetch(`/api/sessions/${encodeURIComponent(initialSessionId)}?infoOnly=1`)
          .then((res) => res.ok ? res.json() : null)
          .then((data: { info?: SessionInfo | null } | null) => {
            if (!data?.info) { onInitialRestoreDone?.(); return; }
            setSelectedCwd(data.info.cwd);
            touchProject(data.info.cwd);
            onSelectSession(data.info, true);
          })
          .catch(() => onInitialRestoreDone?.());
        return;
      }
      const firstProject = projects[0]?.cwd;
      if (firstProject) {
        setSelectedCwd(firstProject);
        touchProject(firstProject);
      }
    }
  }, [projects, selectedCwd, initialSessionId, onSelectSession, onInitialRestoreDone, sessionsByCwd, touchProject]);

  // Workspace memory: after a project switch, restore the session last open in
  // that project. Wait until that project's session list has loaded.
  const restoredWorkspaceRef = useRef<string | null>(null);
  useEffect(() => {
    if (!restoreSessionId) return;
    const projectCwd = selectedCwdProp ?? selectedCwd;
    if (!projectCwd) return;
    const key = `${projectCwd}\0${restoreSessionId}`;
    if (restoredWorkspaceRef.current === key) return;

    const state = sessionsByCwd[projectCwd];
    const allLoaded = Object.values(sessionsByCwd).flatMap((entry) => entry.sessions);
    const target = allLoaded.find((session) => session.id === restoreSessionId);

    if (!target) {
      // The remembered session disappeared (deleted/moved) — give up once the
      // project list has settled.
      if (state?.loaded && !state.loading && !state.stale) {
        restoredWorkspaceRef.current = key;
        onRestoreSessionDone?.();
      }
      return;
    }

    restoredWorkspaceRef.current = key;
    if (target.cwd !== projectCwd) {
      onRestoreSessionDone?.();
      return;
    }
    setSelectedCwd(target.cwd);
    touchProject(target.cwd);
    onSelectSession(target, false);
    onRestoreSessionDone?.();
  }, [restoreSessionId, selectedCwdProp, selectedCwd, sessionsByCwd, onSelectSession, onRestoreSessionDone, touchProject]);

  const effectiveCwd = selectedCwdProp ?? selectedCwd;

  // Live running status via SSE — no polling needed for busy badges.
  // The server pushes the current set of running session ids whenever
  // any session starts/stops working.
  useEffect(() => subscribeRunningSessionIds((ids) => {
    sseAuthoritativeRef.current = true;
    setRunningSessionIds(new Set(ids));
  }), []);

  // ── Live-refresh: SSE hints, jittered polling, retry, visibility ──────────
  const effectiveCwdRef = useRef<string | null>(null);
  useEffect(() => {
    effectiveCwdRef.current = effectiveCwd;
  }, [effectiveCwd]);

  // SSE invalidation hints → debounced probe (fingerprint check first).
  useEffect(() => {
    const es = new EventSource("/api/session-index/events");
    es.onmessage = (event) => {
      let msg: { type?: string; scope?: string; cwd?: string } | null = null;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!msg || msg.type !== "index-invalidated" || !msg.scope) return;
      if (msg.scope === "projects" || msg.scope === "all-cwds") {
        scheduleProbe("projects", () => void probeProject());
      }
      if (msg.scope === "cwd" && msg.cwd) {
        const cwd = msg.cwd;
        scheduleProbe(`cwd:${cwd}`, () => void probeCwd(cwd));
      }
      if (msg.scope === "all-cwds") {
        for (const cwd of loadedCwdsRef.current) {
          scheduleProbe(`cwd:${cwd}`, () => void probeCwd(cwd));
        }
      }
    };
    es.onerror = () => {
      // EventSource auto-reconnects; correctness falls back to polling.
    };
    return () => es.close();
  }, [probeProject, probeCwd, scheduleProbe]);

  // Project polling (~30s ±20% jitter).
  useEffect(() => {
    const timer = window.setInterval(() => { void probeProject(); }, jitterMs(30_000));
    return () => window.clearInterval(timer);
  }, [probeProject]);

  // Cwd polling (~10s ±20% jitter) for the current + loaded cwds.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const cwds = new Set<string>();
      if (effectiveCwdRef.current) cwds.add(effectiveCwdRef.current);
      for (const cwd of loadedCwdsRef.current) cwds.add(cwd);
      for (const cwd of cwds) void probeCwd(cwd);
    }, jitterMs(10_000));
    return () => window.clearInterval(timer);
  }, [probeCwd]);

  // Resume probing immediately when the tab becomes visible again.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      void probeProject();
      const cwds = new Set<string>();
      if (effectiveCwdRef.current) cwds.add(effectiveCwdRef.current);
      for (const cwd of loadedCwdsRef.current) cwds.add(cwd);
      for (const cwd of cwds) void probeCwd(cwd);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [probeProject, probeCwd]);

  // Listen for session-created events (dispatched by AppShell on new session)
  useEffect(() => {
    const handler = () => {
      if (effectiveCwd) void loadSessionsForCwd(effectiveCwd, false);
    };
    window.addEventListener("session-created", handler);
    return () => window.removeEventListener("session-created", handler);
  }, [effectiveCwd, loadSessionsForCwd]);

  const createAgentSessionInCwd = useCallback((cwd: string | null) => {
    if (!cwd) {
      setFolderPickerMode("agent");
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

  const createWorkbenchSessionInCwd = useCallback((cwd: string | null) => {
    if (!cwd) {
      setFolderPickerMode("workbench");
      setFolderPickerOpen(true);
      return;
    }
    onNewWorkbench?.(cwd);
  }, [onNewWorkbench]);

  const handleFolderPickerSelect = useCallback(async (path: string) => {
    const canonical = await registerProject(path, true);
    if (!canonical) return;
    chooseProject(canonical);
    setFolderPickerOpen(false);
    setCustomPathError(null);
    if (folderPickerMode === "agent") createAgentSessionInCwd(canonical);
    if (folderPickerMode === "workbench") createWorkbenchSessionInCwd(canonical);
  }, [chooseProject, createAgentSessionInCwd, createWorkbenchSessionInCwd, folderPickerMode, registerProject]);

  const openNewSessionChooser = useCallback((cwd: string | null) => {
    setNewSessionChooserCwd(cwd);
    setNewSessionChooserOpen(true);
  }, []);

  const closeNewSessionChooser = useCallback(() => {
    setNewSessionChooserOpen(false);
    setNewSessionChooserCwd(null);
  }, []);

  const handleChooseNewSessionKind = useCallback((kind: NewSessionKind) => {
    const cwd = newSessionChooserCwd ?? effectiveCwd;
    closeNewSessionChooser();
    if (kind === "agent") createAgentSessionInCwd(cwd);
    else createWorkbenchSessionInCwd(cwd);
  }, [closeNewSessionChooser, createAgentSessionInCwd, createWorkbenchSessionInCwd, effectiveCwd, newSessionChooserCwd]);

  const handleNewSession = useCallback(() => {
    openNewSessionChooser(effectiveCwd);
  }, [effectiveCwd, openNewSessionChooser]);

  const handleNewProject = useCallback(() => {
    setFolderPickerMode("project");
    setCustomPathError(null);
    setFolderPickerOpen(true);
  }, []);

  const sortedProjects = useMemo(() => {
    const withActive = effectiveCwd && !projects.some((project) => project.cwd === effectiveCwd)
      ? [{
          cwd: effectiveCwd,
          displayName: projectNameFromCwd(effectiveCwd, homeDir),
          chatCount: sessionsByCwd[effectiveCwd]?.sessions.length ?? 0,
          lastAccessed: null,
          created: null,
          pinned: false,
          sortOrder: null,
          exists: true,
          source: "manual" as const,
        }]
      : [];
    return [...withActive, ...projects].sort((a, b) => {
      const aPinned = a.pinned === true;
      const bPinned = b.pinned === true;
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      const aOrder = typeof a.sortOrder === "number" ? a.sortOrder : Number.MAX_SAFE_INTEGER;
      const bOrder = typeof b.sortOrder === "number" ? b.sortOrder : Number.MAX_SAFE_INTEGER;
      if (aOrder !== bOrder) return aOrder - bOrder;
      return (a.displayName || "").localeCompare(b.displayName || "", undefined, { numeric: true, sensitivity: "base" });
    });
  }, [effectiveCwd, homeDir, projects, sessionsByCwd]);

  const projectGroups = useMemo<ProjectGroup[]>(() => {
    const buildGroup = (project: ProjectInfo): ProjectGroup => {
      const state = sessionsByCwd[project.cwd];
      const sessions = [...(state?.sessions ?? [])]
        .sort((a, b) => (b.modified || "").localeCompare(a.modified || ""));
      // Loaded cwd: chatCount is the live session count; lastAccessed is the
      // newer of the registry value and the newest loaded session.
      const chatCount = state?.loaded ? state.sessions.length : project.chatCount;
      const lastAccessed = maxIso(
        project.lastAccessed,
        state?.loaded ? state.sessions[0]?.modified : null,
      );
      return {
        project,
        cwd: project.cwd,
        displayName: project.displayName || projectNameFromCwd(project.cwd, homeDir),
        sessions,
        sessionsState: state,
        chatCount: chatCount ?? 0,
        lastAccessed: lastAccessed ?? "",
      };
    };

    // Only pinned projects in sidebar, plus current project if not pinned
    const groups: ProjectGroup[] = sortedProjects
      .filter((project) => project.pinned === true)
      .map(buildGroup);

    if (effectiveCwd) {
      const current = sortedProjects.find((project) => project.cwd === effectiveCwd);
      if (current && current.pinned !== true) {
        groups.push(buildGroup(current));
      }
    }

    return groups;
  }, [effectiveCwd, homeDir, sessionsByCwd, sortedProjects]);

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

  // Lazy-load sessions for visible projects (non-collapsed or current)
  useEffect(() => {
    for (const group of projectGroups) {
      const state = sessionsByCwd[group.cwd];
      if (!state?.loaded && !state?.loading) {
        // Only auto-load current project or non-collapsed ones
        const isCurrent = group.cwd === effectiveCwd;
        const isCollapsed = collapsedProjects.has(group.cwd);
        if (!isCurrent && isCollapsed) continue;
        void loadSessionsForCwd(group.cwd, false);
      }
    }
  }, [collapsedProjects, effectiveCwd, loadSessionsForCwd, projectGroups, sessionsByCwd]);

  const toggleExpandedSessions = useCallback((cwd: string) => {
    setExpandedSessionGroups((prev) => {
      const next = new Set(prev);
      if (next.has(cwd)) next.delete(cwd);
      else next.add(cwd);
      return next;
    });
  }, []);

  const persistProjectOrder = useCallback(async (order: string[]) => {
    setProjectActionBusy("reorder");
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order }),
      });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setError(null);
      void loadProjects(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void loadProjects(false);
    } finally {
      setProjectActionBusy(null);
    }
  }, [loadProjects]);

  const toggleProjectPinned = useCallback(async (cwd: string, pinned: boolean) => {
    setProjectActionBusy(`pin:${cwd}`);
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, pinned }),
      });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setError(null);
      void loadProjects(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void loadProjects(false);
    } finally {
      setProjectActionBusy(null);
    }
  }, [loadProjects]);

  const moveProjectBefore = useCallback((draggedCwd: string, targetCwd: string) => {
    if (!draggedCwd || !targetCwd || draggedCwd === targetCwd) return;
    const order = sortedProjects.map((project) => project.cwd).filter(Boolean);
    const draggedIndex = order.indexOf(draggedCwd);
    const targetIndex = order.indexOf(targetCwd);
    if (draggedIndex === -1 || targetIndex === -1) return;
    const next = [...order];
    next.splice(draggedIndex, 1);
    const insertIndex = next.indexOf(targetCwd);
    next.splice(insertIndex, 0, draggedCwd);
    void persistProjectOrder(next);
  }, [persistProjectOrder, sortedProjects]);

  const handleRefreshProject = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await loadProjects(false, { force: true });
      const cwds = new Set<string>([
        ...Object.entries(sessionsByCwd).filter(([, state]) => state.loaded || state.loading).map(([cwd]) => cwd),
        ...(effectiveCwd ? [effectiveCwd] : []),
      ]);
      await Promise.all([...cwds].map((cwd) => loadSessionsForCwd(cwd, false, { force: true })));
    } finally {
      setIsRefreshing(false);
    }
  }, [effectiveCwd, loadProjects, loadSessionsForCwd, sessionsByCwd]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!projectDropdownOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (projectDropdownRef.current && !projectDropdownRef.current.contains(event.target as Node)) {
        setProjectDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [projectDropdownOpen]);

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
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <AnnoVibeTitle />
          <div style={{ display: "flex", gap: 6, minWidth: 0 }}>
            <button
              onClick={handleNewSession}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
                background: "var(--bg-hover)",
                border: "1px solid var(--border)",
                color: "var(--text-muted)",
                cursor: "pointer",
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
              title={effectiveCwd ? `New chat in ${effectiveCwd}` : "New chat in a project path"}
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
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="6" y1="1" x2="6" y2="11" />
                <line x1="1" y1="6" x2="11" y2="6" />
              </svg>
              New Chat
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

      {/* Project switcher */}
      <div ref={projectDropdownRef} style={{ position: "relative", marginTop: 8, padding: "0 10px", display: "flex", alignItems: "stretch", gap: 4 }}>
        <button
          type="button"
          onClick={() => setProjectDropdownOpen((open: boolean) => !open)}
          style={{
            flex: 1,
            minWidth: 0,
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 10px",
            background: effectiveCwd ? "var(--bg-hover)" : "rgba(37,99,235,0.06)",
            border: effectiveCwd ? "1px solid var(--border)" : "1px solid rgba(37,99,235,0.4)",
            borderRadius: 7,
            cursor: "pointer",
            fontSize: 12,
            color: "var(--text)",
            textAlign: "left",
          }}
          title={effectiveCwd ?? "Select project"}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--accent)" }}>
            <path d="M1.5 5A1.5 1.5 0 0 1 3 3.5h3l1.2 1.5H13A1.5 1.5 0 0 1 14.5 6.5L13.6 11A1.5 1.5 0 0 1 12.1 12.5H3A1.5 1.5 0 0 1 1.5 11V5Z" />
          </svg>
          <span
            style={{
              flex: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              color: effectiveCwd ? "var(--text)" : "var(--text-dim)",
            }}
          >
            {effectiveCwd
              ? ((sortedProjects.find((p) => p.cwd === effectiveCwd)?.displayName) ?? shortenCwd(effectiveCwd, homeDir))
              : "Select project…"}
          </span>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: projectDropdownOpen ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
            <polyline points="2 3.5 5 6.5 8 3.5" />
          </svg>
        </button>
        {effectiveCwd && (
          <ProjectPinButton
            pinned={sortedProjects.find((p) => p.cwd === effectiveCwd)?.pinned === true}
            onToggle={() => void toggleProjectPinned(effectiveCwd, !(sortedProjects.find((p) => p.cwd === effectiveCwd)?.pinned === true))}
          />
        )}
        {projectDropdownOpen && (
          <div
            style={{
              position: "absolute",
              top: "calc(100% + 4px)",
              left: 10,
              right: 10,
              zIndex: 100,
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              boxShadow: "0 6px 20px rgba(0,0,0,0.10)",
              overflow: "hidden",
              maxHeight: 280,
              overflowY: "auto",
            }}
          >
            {sortedProjects.length === 0 && (
              <div style={{ padding: "10px 12px", color: "var(--text-dim)", fontSize: 11 }}>
                No projects yet
              </div>
            )}
            {sortedProjects.map((project) => {
              const isCurrent = project.cwd === effectiveCwd;
              return (
                <ProjectSwitcherRow
                  key={project.cwd}
                  project={project}
                  homeDir={homeDir}
                  isCurrent={isCurrent}
                  onSelect={() => {
                    chooseProject(project.cwd);
                    setProjectDropdownOpen(false);
                  }}
                  onTogglePinned={() => void toggleProjectPinned(project.cwd, !(project.pinned === true))}
                />
              );
            })}
          </div>
        )}
      </div>

      <div
        style={{
          flexShrink: 0,
          padding: "10px 10px 6px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ color: "var(--text-dim)", fontSize: 10, fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase" }}>
            Projects
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 4, marginLeft: "auto" }}>
            <button
              type="button"
              onClick={handleRefreshProject}
              disabled={isRefreshing}
              title="Refresh projects and chats"
              aria-label="Refresh projects and chats"
              style={{
                width: 22,
                height: 22,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 0,
                border: "1px solid var(--border)",
                borderRadius: 5,
                background: "var(--bg-panel)",
                color: isRefreshing ? "var(--accent)" : "var(--text-dim)",
                cursor: isRefreshing ? "default" : "pointer",
                flexShrink: 0,
              }}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ animation: isRefreshing ? "spin 0.9s linear infinite" : undefined }}
              >
                <path d="M21 12a9 9 0 0 1-15.5 6.2" />
                <path d="M3 12A9 9 0 0 1 18.5 5.8" />
                <path d="M7 18H5.5v1.5" />
                <path d="M17 6h1.5V4.5" />
              </svg>
            </button>
            <button
              type="button"
              onClick={handleNewProject}
              title="New project"
              aria-label="New project"
              style={{
                width: 28,
                height: 28,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 0,
                border: "none",
                borderRadius: "50%",
                background: "transparent",
                color: "var(--text-muted)",
                cursor: "pointer",
                flexShrink: 0,
                transition: "background 0.12s, color 0.12s",
              }}
              onMouseEnter={(event) => {
                event.currentTarget.style.background = "var(--bg-hover)";
                event.currentTarget.style.color = "var(--text)";
              }}
              onMouseLeave={(event) => {
                event.currentTarget.style.background = "transparent";
                event.currentTarget.style.color = "var(--text-muted)";
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0, display: "block" }}>
                <path transform="translate(9.52 2.52)" d="M3.55246 0L3.55246 2.44252L6 2.44252L6 3.55748L3.55246 3.55748L3.55246 6L2.43834 6L2.43834 3.55748L0 3.55748L0 2.44252L2.43834 2.44252L2.43834 0L3.55246 0Z" fill="currentColor" />
                <path transform="translate(0.3496 2.35)" d="M4.76367 0C5.36861 1.80598e-05 5.93113 0.310294 6.25488 0.821289L6.78027 1.64941C6.79685 1.67558 6.81791 1.69775 6.83887 1.71973C6.72186 2.15521 6.65702 2.61192 6.65137 3.08301C6.25601 2.96045 5.90909 2.70478 5.68164 2.3457L5.15723 1.5166C5.07183 1.38189 4.92318 1.3008 4.76367 1.30078L2.32422 1.30078C1.7589 1.30078 1.30078 1.7589 1.30078 2.32422L1.30078 10.1338C1.30078 10.6991 1.7589 11.1572 2.32422 11.1572L11.9766 11.1572C12.5419 11.1572 13 10.6991 13 10.1338L13 8.58398C13.4545 8.5135 13.8903 8.38748 14.3008 8.21289L14.3008 10.1338C14.3008 11.4171 13.2598 12.458 11.9766 12.458L2.32422 12.458C1.04093 12.458 0 11.4171 0 10.1338L0 2.32422C0 1.04093 1.04093 0 2.32422 0L4.76367 0Z" fill="currentColor" />
              </svg>
            </button>

          </div>
        </div>
        {customPathError && (
          <div style={{ marginTop: 6, color: "#f87171", fontSize: 11, lineHeight: 1.4, overflowWrap: "anywhere" }}>
            {customPathError}
          </div>
        )}
      </div>

      {/* Project/session list */}
      <div style={{ flex: "1 1 auto", overflowY: "auto", padding: "6px 8px 8px", minHeight: 80, scrollbarWidth: "thin", overscrollBehavior: "contain" }}>
        {initialLoading && projects.length === 0 && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            Loading…
          </div>
        )}
        {error && (
          <div style={{ padding: "12px 14px", color: "#f87171", fontSize: 12 }}>
            {error}
          </div>
        )}
        {!initialLoading && !error && projectGroups.length === 0 && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            Open or create a project to start chatting.
          </div>
        )}
        {!initialLoading && !error && projectGroups.map((group) => {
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
            <div
              key={group.cwd || "__no_project"}
              style={{
                marginBottom: 6,
                borderTop: dropTargetCwd === group.cwd ? "2px solid var(--accent)" : "2px solid transparent",
                paddingTop: dropTargetCwd === group.cwd ? 2 : 0,
                opacity: draggedProjectCwd === group.cwd ? 0.55 : 1,
              }}
              onDragOver={(event) => {
                if (!draggedProjectCwd || draggedProjectCwd === group.cwd) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTargetCwd(group.cwd);
              }}
              onDragLeave={() => {
                if (dropTargetCwd === group.cwd) setDropTargetCwd(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const draggedCwd = event.dataTransfer.getData("text/project-cwd") || draggedProjectCwd;
                setDropTargetCwd(null);
                setDraggedProjectCwd(null);
                if (draggedCwd) moveProjectBefore(draggedCwd, group.cwd);
              }}
            >
              <ProjectGroupHeader
                group={group}
                isCurrent={isCurrentProject}
                isCollapsed={isCollapsed}
                isDragging={draggedProjectCwd === group.cwd}
                pinBusy={projectActionBusy === `pin:${group.cwd}`}
                onToggle={() => toggleProjectCollapsed(group.cwd)}
                onSelect={() => chooseProject(group.cwd)}
                onTogglePinned={() => void toggleProjectPinned(group.cwd, !(group.project.pinned === true))}
                onDragStart={(event) => {
                  setDraggedProjectCwd(group.cwd);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/project-cwd", group.cwd);
                }}
                onDragEnd={() => {
                  setDraggedProjectCwd(null);
                  setDropTargetCwd(null);
                }}
              />
              {!isCollapsed && (
                <div style={{ marginTop: 2, overflow: "hidden", borderRadius: 7 }}>
                  {(() => {
                    const state = group.sessionsState;
                    if (state?.loading && !state?.loaded) {
                      return (
                        <div style={{ width: "100%", padding: "10px 12px", color: "var(--text-dim)", textAlign: "left", fontSize: 12, fontStyle: "italic" }}>
                          Loading chats…
                        </div>
                      );
                    }
                    if (state?.error && !state?.stale) {
                      return (
                        <div style={{ width: "100%", padding: "10px 12px", color: "#f87171", textAlign: "left", fontSize: 12 }}>
                          {state.error}
                        </div>
                      );
                    }
                    if (group.sessions.length === 0) {
                      return (
                        <div style={{ width: "100%", padding: "10px 12px", color: "var(--text-muted)", textAlign: "left", fontSize: 12 }}>
                          No sessions yet. Use New Chat above to start one.
                        </div>
                      );
                    }
                    return (
                      <>
                        {state?.stale && (
                          <div style={{ width: "100%", padding: "4px 12px", color: "var(--text-dim)", textAlign: "left", fontSize: 10, fontStyle: "italic" }}>
                            Showing cached data — refresh failed
                          </div>
                        )}
                        {visibleTree.map((node) => (
                          <SessionTreeItem
                            key={node.session.id}
                            node={node}
                            selectedSessionId={selectedSessionId}
                            onSelectSession={handleSelectSessionFromList}
                        onRenamed={() => void loadSessionsForCwd(group.cwd, false)}
                        onSessionDeleted={(id) => {
                          onSessionDeleted?.(id);
                          void loadSessionsForCwd(group.cwd, false);
                        }}
                        depth={0}
                        runningSessionIds={runningSessionIds}
                      />
                    ))}
                      </>
                    );
                  })()}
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

      {newSessionChooserOpen && (
        <NewSessionKindChooser
          cwd={newSessionChooserCwd}
          onChoose={handleChooseNewSessionKind}
          onClose={closeNewSessionChooser}
        />
      )}
      <ProjectFolderPicker
        open={folderPickerOpen}
        initialPath={effectiveCwd}
        onClose={() => setFolderPickerOpen(false)}
        onSelect={(path) => handleFolderPickerSelect(path)}
      />
    </div>
  );
}

function NewSessionKindChooser({
  cwd,
  onChoose,
  onClose,
}: {
  cwd: string | null;
  onChoose: (kind: NewSessionKind) => void;
  onClose: () => void;
}) {
  const projectName = cwd ? projectNameFromCwd(cwd) : "Choose a project path next";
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
        background: "rgba(0,0,0,0.28)",
      }}
    >
      <div
        style={{
          width: "min(420px, 100%)",
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: 12,
          boxShadow: "0 12px 40px rgba(0,0,0,0.24)",
          overflow: "hidden",
        }}
      >
        <div style={{ padding: "14px 16px 12px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ color: "var(--text)", fontSize: 14, fontWeight: 750 }}>Start a new session</div>
            <div style={{ marginTop: 5, color: "var(--text-dim)", fontSize: 11 }}>Current project</div>
            <div title={cwd ?? undefined} style={{ marginTop: 2, color: "var(--text)", fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {projectName}
            </div>
            {cwd && (
              <div style={{ marginTop: 2, color: "var(--text-dim)", fontSize: 10, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {cwd}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close"
            style={{ width: 28, height: 28, border: "none", borderRadius: 6, background: "transparent", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1 }}
          >
            x
          </button>
        </div>
        <div style={{ padding: 14, display: "grid", gap: 10 }}>
          <button
            type="button"
            onClick={() => onChoose("agent")}
            style={{ display: "grid", gap: 5, textAlign: "left", padding: "13px 14px", border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer" }}
          >
            <span style={{ fontSize: 13, fontWeight: 750 }}>Agent Chat</span>
            <span style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.45 }}>General coding or analysis chat in this project.</span>
          </button>
          <button
            type="button"
            onClick={() => onChoose("workbench")}
            style={{ display: "grid", gap: 5, textAlign: "left", padding: "13px 14px", border: "1px solid rgba(37,99,235,0.45)", borderRadius: 10, background: "rgba(37,99,235,0.08)", color: "var(--text)", cursor: "pointer" }}
          >
            <span style={{ fontSize: 13, fontWeight: 750, color: "var(--accent)" }}>Workbench</span>
            <span style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.45 }}>Dedicated R/Python warm-runtime session for data loading, plots, and artifacts.</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function ProjectPinButton({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={pinned ? "Unpin project" : "Pin project to sidebar"}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 32,
        height: "auto",
        padding: 0,
        border: "1px solid var(--border)",
        borderRadius: 7,
        background: pinned ? "rgba(234,179,8,0.12)" : "var(--bg-hover)",
        color: pinned ? "#ca8a04" : "var(--text-muted)",
        cursor: "pointer",
        flexShrink: 0,
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 17v5" />
        <path d="M5 3h14l-4 7v4l-6 3v-7L5 3Z" />
      </svg>
    </button>
  );
}

function ProjectSwitcherRow({ project, homeDir, isCurrent, onSelect, onTogglePinned }: {
  project: ProjectInfo;
  homeDir: string;
  isCurrent: boolean;
  onSelect: () => void;
  onTogglePinned: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const label = project.displayName || projectNameFromCwd(project.cwd, homeDir);

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        background: isCurrent ? "var(--bg-selected)" : hovered ? "var(--bg-hover)" : "none",
        borderBottom: "1px solid var(--border)",
      }}
    >
      <span style={{ width: 10, marginLeft: 6, flexShrink: 0 }} />
      <button
        type="button"
        onClick={onSelect}
        title={project.cwd}
        style={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          alignItems: "center",
          gap: 7,
          padding: "8px 10px 8px 0",
          background: "none",
          border: "none",
          color: isCurrent ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer",
          textAlign: "left",
          fontSize: 11,
          fontFamily: "var(--font-mono)",
        }}
      >
        {isCurrent ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
            <polyline points="1.5 5 4 7.5 8.5 2.5" />
          </svg>
        ) : (
          <span style={{ width: 10, flexShrink: 0 }} />
        )}
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {label}
        </span>
        {!project.exists && <span style={{ flexShrink: 0, color: "#f87171", fontSize: 10 }}>missing</span>}
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onTogglePinned();
        }}
        title="Pin to sidebar"
        tabIndex={hovered ? 0 : -1}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 28,
          height: 28,
          marginRight: 4,
          padding: 0,
          border: "none",
          borderRadius: 5,
          background: "transparent",
          color: "var(--text-muted)",
          cursor: "pointer",
          flexShrink: 0,
          opacity: hovered ? 1 : 0,
          pointerEvents: hovered ? "auto" : "none",
        }}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 17v5" />
          <path d="M5 3h14l-4 7v4l-6 3v-7L5 3Z" />
        </svg>
      </button>
    </div>
  );
}

function ProjectGroupHeader({
  group,
  isCurrent,
  isCollapsed,
  isDragging,
  pinBusy,
  onToggle,
  onSelect,
  onTogglePinned,
  onDragStart,
  onDragEnd,
}: {
  group: ProjectGroup;
  isCurrent: boolean;
  isCollapsed: boolean;
  isDragging?: boolean;
  pinBusy?: boolean;
  onToggle: () => void;
  onSelect: () => void;
  onTogglePinned: () => void;
  onDragStart: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const last = group.lastAccessed;
  const chatCount = Math.max(0, group.chatCount ?? 0);
  const isPinned = group.project.pinned === true;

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
      draggable
      onClick={handleClick}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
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
        height: 32,
        display: "flex",
        alignItems: "center",
        gap: 5,
        padding: "0 8px",
        background: isCurrent ? "var(--bg-selected)" : hovered ? "var(--bg-hover)" : "transparent",
        border: "none",
        borderRadius: 6,
        color: "var(--text)",
        cursor: isDragging ? "grabbing" : "pointer",
        textAlign: "left",
        overflow: "hidden",
        transition: "background 0.12s, opacity 0.12s",
        opacity: isDragging ? 0.55 : 1,
      }}
    >
      <svg width="13" height="13" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" style={{ transform: isCollapsed ? "none" : "rotate(90deg)", transition: "transform 0.15s", flexShrink: 0, color: "var(--text-dim)" }}>
        <polyline points="3 2 7 5 3 8" />
      </svg>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: isCurrent ? "var(--accent)" : "var(--text-dim)" }}>
        {isCollapsed ? <path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3l1.2 1.5H13A1.5 1.5 0 0 1 14.5 6v5A1.5 1.5 0 0 1 13 12.5H3A1.5 1.5 0 0 1 1.5 11V4.5Z" /> : <path d="M1.5 5A1.5 1.5 0 0 1 3 3.5h3l1.2 1.5H13A1.5 1.5 0 0 1 14.5 6.5L13.6 11A1.5 1.5 0 0 1 12.1 12.5H3A1.5 1.5 0 0 1 1.5 11V5Z" />}
      </svg>
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13, fontWeight: isCurrent ? 650 : 560, color: "var(--text)" }}>
        {group.displayName}
      </span>
      {!group.project.exists && <span style={{ flexShrink: 0, color: "#f87171", fontSize: 10 }}>missing</span>}
      {!hovered && chatCount > 0 && (
        <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10, whiteSpace: "nowrap" }}>
          {chatCount} {chatCount === 1 ? "chat" : "chats"}
        </span>
      )}
      {!hovered && last && (
        <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10, whiteSpace: "nowrap" }}>
          {formatRelativeTime(last)}
        </span>
      )}
      {isPinned ? (
        <button type="button" onClick={(e) => { e.stopPropagation(); onTogglePinned(); }} title="Unpin project" tabIndex={hovered ? 0 : -1} style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, padding: 0, border: "none", borderRadius: 5, background: "rgba(234,179,8,0.12)", color: "#ca8a04", cursor: "pointer", flexShrink: 0, opacity: hovered ? 1 : 0.85, transition: "opacity 0.12s" }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 17v5" /><path d="M5 3h14l-4 7v4l-6 3v-7L5 3Z" /></svg>
        </button>
      ) : (
        <button type="button" onClick={(e) => { e.stopPropagation(); onTogglePinned(); }} disabled={pinBusy} title="Pin project to sidebar" tabIndex={hovered ? 0 : -1} style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, padding: 0, border: "none", borderRadius: 5, background: "transparent", color: "var(--text-muted)", cursor: pinBusy ? "wait" : "pointer", flexShrink: 0, opacity: hovered ? 1 : 0, transition: "opacity 0.12s, background 0.12s, color 0.12s" }}
          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "#ca8a04"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--text-muted)"; }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 17v5" /><path d="M5 3h14l-4 7v4l-6 3v-7L5 3Z" /></svg>
        </button>
      )}
      <span title="Drag to reorder" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 18, height: 22, flexShrink: 0, color: "var(--text-dim)", opacity: hovered ? 1 : 0.35, transition: "opacity 0.12s", cursor: "grab" }}>
        <svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor"><circle cx="2" cy="2" r="1" /><circle cx="8" cy="2" r="1" /><circle cx="2" cy="6" r="1" /><circle cx="8" cy="6" r="1" /><circle cx="2" cy="10" r="1" /><circle cx="8" cy="10" r="1" /></svg>
      </span>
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
  runningSessionIds,
}: {
  node: SessionTreeNode;
  selectedSessionId: string | null;
  onSelectSession: (s: SessionInfo) => void;
  onRenamed?: () => void;
  onSessionDeleted?: (id: string) => void;
  depth: number;
  runningSessionIds: Set<string>;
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
          isRunning={runningSessionIds.has(node.session.id)}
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
              runningSessionIds={runningSessionIds}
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
  isRunning = false,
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
  isRunning?: boolean;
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
    } catch { /* ignore */ }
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
    } catch { setDeleting(false); }
  }, [session.id, onDeleted]);

  const handleDeleteCancel = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDelete(false);
  }, []);

  const isWorkbenchSession = session.sessionKind === "workbench";

  return (
    <div
      onClick={confirmDelete || renaming ? undefined : onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); }}
      style={{
        display: "flex",
        alignItems: "center",
        padding: "7px 8px",
        paddingLeft: depth > 0 ? depth * 12 + 14 : 14,
        paddingRight: 8,
        cursor: confirmDelete || renaming ? "default" : "pointer",
        background: confirmDelete ? "rgba(239,68,68,0.06)" : isSelected ? "var(--bg-selected)" : hovered ? "var(--bg-hover)" : "transparent",
        borderLeft: confirmDelete ? "2px solid #ef4444" : isSelected ? "2px solid var(--accent)" : "2px solid transparent",
        transition: "background 0.1s",
        opacity: deleting ? 0.5 : 1,
        gap: 6,
        overflow: "hidden",
      }}
    >
      {confirmDelete ? (
        <>
          <div style={{ flex: 1, minWidth: 0, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            Delete <span style={{ fontWeight: 600 }}>“{title.slice(0, 22)}{title.length > 22 ? "…" : ""}”</span>?
          </div>
          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            <button onClick={handleDeleteConfirm} style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 4, height: 30, padding: "0 11px", background: "#ef4444", border: "none", borderRadius: 6, color: "#fff", cursor: "pointer", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap" }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></svg>
              Delete
            </button>
            <button onClick={handleDeleteCancel} style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 30, padding: "0 11px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-muted)", cursor: "pointer", fontSize: 12, fontWeight: 500, whiteSpace: "nowrap" }}>
              Cancel
            </button>
          </div>
        </>
      ) : renaming ? (
        <input ref={inputRef} value={renameValue} onChange={(e) => setRenameValue(e.target.value)} onBlur={commitRename} onKeyDown={(e) => { if (e.key === "Enter") commitRename(); if (e.key === "Escape") setRenaming(false); }} autoFocus style={{ flex: 1, fontSize: 12, padding: "5px 8px", border: "1px solid var(--accent)", borderRadius: 5, outline: "none", background: "var(--bg)", color: "var(--text)", height: 28 }} />
      ) : (
        <>
          {depth > 0 && (
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
          )}
          {depth === 0 && (
            <span aria-hidden="true" style={{
              width: isRunning ? 7 : 5,
              height: isRunning ? 7 : 5,
              borderRadius: "50%",
              background: isRunning ? "#22c55e" : isSelected ? "var(--accent)" : "var(--text-dim)",
              opacity: isSelected ? 1 : 0.35,
              flexShrink: 0,
              ...(isRunning ? { boxShadow: "0 0 6px rgba(34,197,94,0.5)", animation: "pulse 2s infinite" } : {}),
            }} />
          )}
          {isWorkbenchSession && (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><path d="M4 19V5" /><path d="M4 19h16" /><path d="m7 16 3-5 4 3 4-7" /></svg>
          )}

          {/* Two-line layout */}
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
            <div style={{ fontSize: 13, fontWeight: isSelected ? 600 : 500, lineHeight: "18px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: isWorkbenchSession ? "var(--accent)" : "var(--text)" }} title={title}>{title}</div>
            <div style={{ display: "flex", gap: 8, color: "var(--text-dim)", fontSize: 11 }}>
              <span title={session.modified}>{formatRelativeTime(session.modified)}</span>
              <span>{session.messageCount} msgs</span>
              {session.cwdExists === false && <span title={`Project path missing: ${session.cwd}`} style={{ color: "#f87171" }}>missing path</span>}
            </div>
          </div>

          {hasChildren && (
            <button onClick={(e) => { e.stopPropagation(); onToggleCollapse?.(); }} title={collapsed ? "Expand forks" : "Collapse forks"} style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 20, height: 20, padding: 0, flexShrink: 0, background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer", transform: collapsed ? "rotate(-90deg)" : "none", transition: "transform 0.15s" }}>
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="2 3.5 5 6.5 8 3.5" /></svg>
            </button>
          )}

          {hovered && (
            <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
              <button onClick={startRename} title="Rename" style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, padding: 0, background: "var(--bg-hover)", border: "1px solid var(--border)", borderRadius: 7, color: "var(--text-muted)", cursor: "pointer", transition: "background 0.12s, color 0.12s, border-color 0.12s" }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-selected)"; e.currentTarget.style.color = "var(--accent)"; e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.borderColor = "var(--border)"; }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" /></svg>
              </button>
              <button onClick={handleDeleteClick} title="Delete" style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, padding: 0, background: "var(--bg-hover)", border: "1px solid var(--border)", borderRadius: 7, color: "var(--text-muted)", cursor: "pointer", transition: "background 0.12s, color 0.12s, border-color 0.12s" }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.08)"; e.currentTarget.style.color = "#ef4444"; e.currentTarget.style.borderColor = "rgba(239,68,68,0.35)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.borderColor = "var(--border)"; }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></svg>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
