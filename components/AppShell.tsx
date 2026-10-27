"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SessionSidebar } from "./SessionSidebar";
import {
  forgetSessionForCwd,
  getLastSessionForCwd,
  rememberSessionForCwd,
} from "@/lib/workspace-memory";
import { ChatWindow } from "./ChatWindow";
import { FileViewer } from "./FileViewer";
import { FileViewerErrorBoundary } from "./FileViewerErrorBoundary";
import { FilePreviewWindow } from "./FilePreviewWindow";
import { FileTreePanel } from "./FileTreePanel";
import { GlobalFileEditor } from "./GlobalFileEditor";
import { ResizeHandle } from "./ResizeHandle";
import { InteractiveAppModal } from "./InteractiveAppModal";
import { ToolsPanel } from "./ToolsPanel";
import { TabBar, type Tab } from "./TabBar";
import type { FileViewerState } from "@/lib/file-viewer-state";
import { BranchNavigator } from "./BranchNavigator";
import { SettingsDialog, type SettingsTab } from "./SettingsDialog";
import { AppToolbar } from "./AppToolbar";
import { useTheme } from "@/hooks/useTheme";
import { useResizable } from "@/hooks/useResizable";
import type { SessionInfo, SessionTreeNode } from "@/lib/types";
import type { ExternalAppType, SerializedExternalApp } from "@/lib/external-app-types";
import type { ChatInputHandle } from "./ChatInput";

interface AppSettings {
  generativeUI: boolean;
  forkEnabled: boolean;
  forkSuggestTokens: number;
  forkAutoTokens: number;
  forkMinMessages: number;
}

interface VersionStatus {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  updateCommand: string;
}

interface FilePreviewItem {
  id: string;
  filePath: string;
  fileName: string;
}

interface InteractiveAppWindow {
  mode: "start" | "existing";
  appType: ExternalAppType;
  filePath: string | null;
  cwd: string | null;
  appId: string | null;
}

const PREVIEW_FILE_EXTS = new Set(["pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"]);

function isStexpFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".rds") || lower.endsWith(".qs");
}

function isH5adFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(".h5ad");
}

function isPreviewFile(filePath: string): boolean {
  const base = filePath.split(/[\\/]/).pop() ?? filePath;
  const ext = base.toLowerCase().split(".").pop() ?? "";
  return PREVIEW_FILE_EXTS.has(ext);
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 768);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return isMobile;
}

export function AppShell() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isDark, toggleTheme } = useTheme();
  const isMobile = useIsMobile();
  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  // When user clicks +, we only store the cwd — no fake session id
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null);
  const [pendingRestoreSessionId, setPendingRestoreSessionId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [sessionKey, setSessionKey] = useState(0);
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("projects");
  const [settings, setSettings] = useState<AppSettings>({ generativeUI: true, forkEnabled: true, forkSuggestTokens: 180_000, forkAutoTokens: 400_000, forkMinMessages: 20 });
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // Resizable panels
  const sidebarResize = useResizable({ initialWidth: 260, minWidth: 180, maxWidth: 500, storageKey: "--pi-sidebar-width" });
  const rightPanelResize = useResizable({ initialWidth: 500, minWidth: 300, maxWidth: 1200, storageKey: "--pi-right-panel-width", direction: "left" });
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const topBarRef = useRef<HTMLDivElement>(null);

  // Branch navigator state — populated by ChatWindow via onBranchDataChange
  const [branchTree, setBranchTree] = useState<SessionTreeNode[]>([]);
  const [branchActiveLeafId, setBranchActiveLeafId] = useState<string | null>(null);
  const branchLeafChangeFnRef = useRef<((leafId: string | null) => void) | null>(null);

  const handleBranchDataChange = useCallback((tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => {
    setBranchTree(tree);
    setBranchActiveLeafId(activeLeafId);
    branchLeafChangeFnRef.current = onLeafChange;
  }, []);

  const handleBranchLeafChange = useCallback((leafId: string | null) => {
    branchLeafChangeFnRef.current?.(leafId);
  }, []);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleEditCanceledRef = useRef(false);

  // Auto session-title generation (mirrors pi-web's auto-name flow)
  const [autoNameStatus, setAutoNameStatus] = useState<{ kind: "idle" | "naming" | "success" | "error"; message?: string }>({ kind: "idle" });
  const autoNameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleAutoName = useCallback(async () => {
    const sessionId = selectedSession?.id;
    if (!sessionId || autoNameStatus.kind === "naming") return;
    if (autoNameTimerRef.current) clearTimeout(autoNameTimerRef.current);
    setAutoNameStatus({ kind: "naming" });

    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/auto-name`, {
        method: "POST",
      });
      const body = (await response.json().catch(() => ({}))) as { title?: string; error?: string };
      if (!response.ok || !body.title) {
        throw new Error(body.error || `HTTP ${response.status}`);
      }

      const title = body.title.trim();
      setRefreshKey((key) => key + 1);
      setSelectedSession((current) => current?.id === sessionId ? { ...current, name: title } : current);
      setAutoNameStatus({ kind: "success" });
      autoNameTimerRef.current = setTimeout(() => setAutoNameStatus({ kind: "idle" }), 1800);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAutoNameStatus({ kind: "error", message });
      autoNameTimerRef.current = setTimeout(() => setAutoNameStatus({ kind: "idle" }), 5000);
    }
  }, [autoNameStatus.kind, selectedSession?.id]);

  useEffect(() => {
    if (autoNameTimerRef.current) clearTimeout(autoNameTimerRef.current);
    setAutoNameStatus({ kind: "idle" });
  }, [selectedSession?.id]);

  useEffect(() => {
    setEditingTitle(false);
  }, [selectedSession?.id]);

  const getSessionTitle = useCallback((session: SessionInfo | null) => {
    if (!session) return "";
    return session.name || session.firstMessage.slice(0, 80) || session.id.slice(0, 12);
  }, []);

  const handleStartTitleEdit = useCallback(() => {
    if (!selectedSession) return;
    titleEditCanceledRef.current = false;
    setTitleDraft(selectedSession.name || getSessionTitle(selectedSession));
    setEditingTitle(true);
    setTimeout(() => titleInputRef.current?.select(), 0);
  }, [getSessionTitle, selectedSession]);

  const handleSaveTitle = useCallback(async () => {
    if (titleEditCanceledRef.current) {
      titleEditCanceledRef.current = false;
      setEditingTitle(false);
      return;
    }
    if (!selectedSession) {
      setEditingTitle(false);
      return;
    }
    const name = titleDraft.trim();
    const fallbackTitle = getSessionTitle(selectedSession);
    setEditingTitle(false);
    if (name === (selectedSession.name ?? "") || (!selectedSession.name && name === fallbackTitle)) return;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(selectedSession.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (res.ok) {
        setSelectedSession((prev) => prev && prev.id === selectedSession.id ? { ...prev, name } : prev);
        setRefreshKey((k) => k + 1);
      }
    } catch {
      // keep the local title unchanged if saving fails
    }
  }, [getSessionTitle, selectedSession, titleDraft]);

  const handleTitleKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void handleSaveTitle();
    } else if (event.key === "Escape") {
      titleEditCanceledRef.current = true;
      setEditingTitle(false);
    }
  }, [handleSaveTitle]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings")
      .then((res) => res.ok ? res.json() : null)
      .then((data: { settings?: Partial<AppSettings> } | null) => {
        if (cancelled) return;
        setSettings((cur) => ({
          generativeUI: typeof data?.settings?.generativeUI === "boolean" ? data.settings.generativeUI : cur.generativeUI,
          forkEnabled: typeof data?.settings?.forkEnabled === "boolean" ? data.settings.forkEnabled : cur.forkEnabled,
          forkSuggestTokens: typeof data?.settings?.forkSuggestTokens === "number" ? data.settings.forkSuggestTokens : cur.forkSuggestTokens,
          forkAutoTokens: typeof data?.settings?.forkAutoTokens === "number" ? data.settings.forkAutoTokens : cur.forkAutoTokens,
          forkMinMessages: typeof data?.settings?.forkMinMessages === "number" ? data.settings.forkMinMessages : cur.forkMinMessages,
        }));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const handleGenerativeUIToggle = useCallback(() => {
    const next = !settings.generativeUI;
    setSettings((cur) => ({ ...cur, generativeUI: next }));
    fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { generativeUI: next } }),
    })
      .then((res) => res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)))
      .then((data: { settings?: Partial<AppSettings> }) => {
        setSettings((cur) => ({
          ...cur,
          ...(typeof data.settings?.generativeUI === "boolean" ? { generativeUI: data.settings.generativeUI } : {}),
        }));
      })
      .catch(() => setSettings((cur) => ({ ...cur, generativeUI: !cur.generativeUI })));
  }, [settings.generativeUI]);

  // Session stats (tokens) — populated by ChatWindow, displayed in top bar
  const [sessionStats, setSessionStats] = useState<{ tokens: { input: number; output: number; cacheRead: number; cacheWrite: number } } | null>(null);
  const handleSessionStatsChange = useCallback((stats: { tokens: { input: number; output: number; cacheRead: number; cacheWrite: number } } | null) => {
    setSessionStats(stats);
  }, []);

  // Context usage — populated by ChatWindow, displayed in top bar
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null } | null>(null);
  const handleContextUsageChange = useCallback((usage: { percent: number | null; contextWindow: number; tokens: number | null } | null) => {
    setContextUsage(usage);
  }, []);

  const [versionStatus, setVersionStatus] = useState<VersionStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/version")
      .then((res) => res.ok ? res.json() : null)
      .then((data: VersionStatus | null) => {
        if (!cancelled && data?.updateAvailable) setVersionStatus(data);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const updateStatus = versionStatus?.updateAvailable && versionStatus.latest
    ? {
        label: `Update ${versionStatus.latest}`,
        title: `Current: v${versionStatus.current}\nLatest: v${versionStatus.latest}\nRun: ${versionStatus.updateCommand}`,
      }
    : null;

  // Right panel — files + tools + open file tabs
  const [fileTabs, setFileTabs] = useState<Tab[]>([]);
  const [activeRightTabId, setActiveRightTabId] = useState<string>("files");
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [interactiveApp, setInteractiveApp] = useState<InteractiveAppWindow | null>(null);
  const [appsRefreshKey, setAppsRefreshKey] = useState(0);
  const [filePreviewWindows, setFilePreviewWindows] = useState<FilePreviewItem[]>([]);

  const handleAtMention = useCallback((relativePath: string) => {
    chatInputRef.current?.insertText("`" + relativePath + "`");
  }, []);

  const [initialSessionId] = useState<string | null>(() => searchParams.get("session"));
  const [activeCwd, setActiveCwd] = useState<string | null>(null);
  // True once the initial ?session= URL param has been resolved (or confirmed absent)
  const [initialSessionRestored, setInitialSessionRestored] = useState<boolean>(() => !searchParams.get("session"));
  // Suppresses sessionKey bump in handleCwdChange during the initial URL restore
  const suppressCwdBumpRef = useRef(false);

  const handleCwdChange = useCallback((cwd: string | null) => {
    setActiveCwd(cwd);
    setInteractiveApp(null);
    // Skip if cwd is null (initial mount) or during the initial URL restore.
    if (!cwd || suppressCwdBumpRef.current) return;
    // Switching projects restores the session last open in that workspace.
    setPendingRestoreSessionId(getLastSessionForCwd(cwd));
    // Close any session that belongs to a different cwd — it no longer
    // matches the selected project directory.
    setSelectedSession((prev) => {
      if (prev && prev.cwd !== cwd) return null;
      return prev;
    });
    setNewSessionCwd((prev) => {
      if (prev && prev !== cwd) return null;
      return prev;
    });
    setSessionKey((k) => k + 1);
    setExplorerRefreshKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    router.replace("/", { scroll: false });
  }, [router]);

  const handleProjectSelect = useCallback((cwd: string, options?: { closeDialog?: boolean }) => {
    handleCwdChange(cwd);
    if (options?.closeDialog !== false) {
      setSettingsOpen(false);
    }
    setRefreshKey((k) => k + 1);
  }, [handleCwdChange]);

  const handleSelectSession = useCallback((session: SessionInfo, isRestore = false) => {
    setPendingRestoreSessionId(null);
    rememberSessionForCwd(session.cwd, session.id);
    setNewSessionCwd(null);
    setActiveCwd(session.cwd);
    setSelectedSession(session);
    setSessionKey((k) => k + 1);
    setInitialSessionRestored(true);
    if (isRestore) {
      // Suppress the redundant sessionKey bump that would come from the
      // onCwdChange effect firing after setSelectedCwd in the sidebar
      suppressCwdBumpRef.current = true;
      setTimeout(() => { suppressCwdBumpRef.current = false; }, 0);
    }
    // Skip router.replace when restoring from URL — the param is already correct
    // and calling replace in production Next.js triggers a Suspense remount loop
    if (!isRestore) {
      router.replace(`?session=${encodeURIComponent(session.id)}`, { scroll: false });
    }
  }, [router]);

  const handleNewSession = useCallback((_sessionId: string, cwd: string) => {
    setPendingRestoreSessionId(null);
    setSelectedSession(null);
    setNewSessionCwd(cwd);
    setActiveCwd(cwd);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    router.replace("/", { scroll: false });
  }, [router]);

  // Called by ChatWindow when a new session gets its real id from pi
  const handleSessionCreated = useCallback((session: SessionInfo) => {
    setPendingRestoreSessionId(null);
    rememberSessionForCwd(session.cwd, session.id);
    setNewSessionCwd(null);
    setActiveCwd(session.cwd);
    setSelectedSession(session);
    setRefreshKey((k) => k + 1);
    router.replace(`?session=${encodeURIComponent(session.id)}`, { scroll: false });
    window.dispatchEvent(new CustomEvent("session-created"));
  }, [router]);

  const handleAgentEnd = useCallback(() => {
    setRefreshKey((k) => k + 1);
    setExplorerRefreshKey((k) => k + 1);
  }, []);

  const handleSessionForked = useCallback((newSessionId: string) => {
    setPendingRestoreSessionId(null);
    setRefreshKey((k) => k + 1);
    setSessionKey((k) => k + 1);
    setNewSessionCwd(null);
    setSelectedSession((prev) => {
      const cwd = prev?.cwd ?? activeCwd ?? "";
      if (cwd) rememberSessionForCwd(cwd, newSessionId);
      return {
        ...(prev ?? { path: "", cwd: "", created: "", modified: "", messageCount: 0, firstMessage: "" }),
        id: newSessionId,
      };
    });
    router.replace(`?session=${encodeURIComponent(newSessionId)}`, { scroll: false });
  }, [activeCwd, router]);

  const handleInitialRestoreDone = useCallback(() => {
    setInitialSessionRestored(true);
  }, []);

  const handleSessionDeleted = useCallback((sessionId: string) => {
    setRefreshKey((k) => k + 1);
    if (selectedSession?.id === sessionId) {
      forgetSessionForCwd(selectedSession.cwd, sessionId);
      const cwd = selectedSession.cwd;
      setSelectedSession(null);
      setNewSessionCwd(cwd ?? null);
      setSessionKey((k) => k + 1);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      router.replace("/", { scroll: false });
    }
  }, [selectedSession, router]);

  const currentCwd = selectedSession?.cwd ?? newSessionCwd ?? activeCwd ?? null;

  // P4: Track pending scroll-to-line when opening a file
  const [pendingScrollLine, setPendingScrollLine] = useState<number | null>(null);

  // Clear pending scroll after it's consumed by FileViewer
  useEffect(() => {
    if (pendingScrollLine !== null) {
      const timer = setTimeout(() => setPendingScrollLine(null), 500);
      return () => clearTimeout(timer);
    }
  }, [pendingScrollLine]);

  const handleOpenFile = useCallback((filePath: string, fileName: string) => {
    if (isStexpFile(filePath) || isStexpFile(fileName)) {
      setInteractiveApp({ mode: "start", appType: "stexp", filePath, cwd: currentCwd, appId: null });
      return;
    }

    if (isPreviewFile(filePath) || isPreviewFile(fileName)) {
      const previewId = `preview:${filePath}`;
      setFilePreviewWindows((prev) => {
        const existing = prev.find((item) => item.id === previewId);
        const next = prev.filter((item) => item.id !== previewId);
        next.push(existing ? { ...existing, filePath, fileName } : { id: previewId, filePath, fileName });
        return next;
      });
      return;
    }

    const tabId = `file:${filePath}`;
    setFileTabs((prev) => {
      if (prev.find((t) => t.id === tabId)) return prev;
      return [...prev, { id: tabId, label: fileName, filePath }];
    });
    setActiveRightTabId(tabId);
    setRightPanelOpen(true);
  }, [currentCwd]);

  const handleFileViewerStateChange = useCallback((tabId: string, state: FileViewerState) => {
    setFileTabs((prev) => prev.map((tab) => {
      if (tab.id !== tabId) return tab;
      const current = tab.viewerState;
      if (
        current
        && current.scrollTop === state.scrollTop
        && current.previewMode === state.previewMode
        && current.viewMode === state.viewMode
        && current.wrapLines === state.wrapLines
      ) return tab;
      return { ...tab, viewerState: state };
    }));
  }, []);

  const handleOpenFileAtLine = useCallback((filePath: string, fileName: string, line?: number) => {
    if (line && line > 0) setPendingScrollLine(line);
    handleOpenFile(filePath, fileName);
  }, [handleOpenFile]);

  const handleExploreFile = useCallback((filePath: string, fileName: string) => {
    if (isH5adFile(filePath) || isH5adFile(fileName)) {
      setInteractiveApp({ mode: "start", appType: "h5adexp", filePath, cwd: currentCwd, appId: null });
    }
  }, [currentCwd]);

  const openToolsTab = useCallback(() => {
    setActiveRightTabId("tools");
    setRightPanelOpen(true);
    setAppsRefreshKey((key) => key + 1);
  }, []);

  const handleOpenInteractiveApp = useCallback((app: SerializedExternalApp) => {
    setInteractiveApp({ mode: "existing", appType: app.appType, filePath: app.filePath, cwd: app.cwd, appId: app.id });
    setAppsRefreshKey((key) => key + 1);
  }, []);

  const handleInteractiveAppChanged = useCallback((app: SerializedExternalApp) => {
    setAppsRefreshKey((key) => key + 1);
    setInteractiveApp((current) => {
      if (!current) return current;
      const matchesCurrent =
        current.appId === app.id ||
        (current.appType === app.appType && current.filePath === app.filePath && current.cwd === app.cwd);
      if (!matchesCurrent) return current;
      if (app.status === "stopped" || app.status === "error") return null;
      return { mode: "existing", appType: app.appType, filePath: app.filePath, cwd: app.cwd, appId: app.id };
    });
  }, []);

  const handleCloseFilePreview = useCallback((id: string) => {
    setFilePreviewWindows((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleFocusFilePreview = useCallback((id: string) => {
    setFilePreviewWindows((prev) => {
      const index = prev.findIndex((item) => item.id === id);
      if (index < 0 || index === prev.length - 1) return prev;
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.push(item);
      return next;
    });
  }, []);

  const handleCloseFileTab = useCallback((tabId: string) => {
    if (tabId === "files") return;
    setFileTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      return next;
    });
    setActiveRightTabId((cur) => {
      if (cur !== tabId) return cur;
      const remaining = fileTabs.filter((t) => t.id !== tabId);
      return remaining.length > 0 ? remaining[remaining.length - 1].id : "files";
    });
  }, [fileTabs]);

  // Show chat area if a session is selected, or if we have a cwd to start a new session in
  const effectiveNewSessionCwd = newSessionCwd ?? (selectedSession === null && activeCwd ? activeCwd : null);
  const showChat = selectedSession !== null || effectiveNewSessionCwd !== null;
  // While restoring initial session from URL, don't show the placeholder
  const showPlaceholder = initialSessionRestored && !showChat;

  const rightTabs: Tab[] = [
    { id: "files", label: "Files", closable: false, icon: "files" },
    { id: "tools", label: "Status", closable: false, icon: "tools" },
    ...fileTabs,
  ];
  const activeFileTab = fileTabs.find((t) => t.id === activeRightTabId) ?? null;
  const topBarSessionTitle = selectedSession ? getSessionTitle(selectedSession) : effectiveNewSessionCwd ? "New chat" : "No session";
  const topBarCwd = selectedSession?.cwd ?? effectiveNewSessionCwd ?? activeCwd ?? "";
  const topBarProjectName = topBarCwd ? topBarCwd.replace(/\/+$/, "").split(/[\\/]/).filter(Boolean).pop() || topBarCwd : "";
  const settingsCwd = currentCwd;
  const openSettings = useCallback((tab: SettingsTab = "projects") => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  }, []);

  const sidebarContent = (
    <>
      <SessionSidebar
        selectedSessionId={selectedSession?.id ?? null}
        onSelectSession={handleSelectSession}
        onNewSession={handleNewSession}
        initialSessionId={initialSessionId}
        onInitialRestoreDone={handleInitialRestoreDone}
        restoreSessionId={pendingRestoreSessionId}
        onRestoreSessionDone={() => setPendingRestoreSessionId(null)}
        refreshKey={refreshKey}
        onSessionDeleted={handleSessionDeleted}
        selectedCwd={selectedSession?.cwd ?? newSessionCwd ?? activeCwd ?? null}
        onCwdChange={handleCwdChange}
      />
      <div style={{ padding: "8px", flexShrink: 0 }}>
        <button
          type="button"
          onClick={() => openSettings("projects")}
          title="Settings"
          aria-label="Settings"
          style={{
            width: 34,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            height: 34,
            padding: 0,
            background: "none",
            border: "none",
            borderRadius: 9,
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: 12,
            transition: "background 0.12s, color 0.12s",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "none"; e.currentTarget.style.color = "var(--text-muted)"; }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
            <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.72l.15-.1a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
      </div>
    </>
  );

  return (
    <>
    <div style={{ display: "flex", height: "100dvh", overflow: "hidden", background: "var(--bg)" }}>
      {/* Mobile overlay backdrop */}
      <div
        className="sidebar-overlay-backdrop"
        onClick={() => setSidebarOpen(false)}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 199,
          background: "rgba(0,0,0,0.4)",
          opacity: sidebarOpen ? 1 : 0,
          pointerEvents: sidebarOpen ? "auto" : "none",
          transition: "opacity 0.25s ease",
        }}
      />

      {/* Left sidebar */}
      <div
        className={`sidebar-container${sidebarOpen ? " sidebar-open" : " sidebar-closed"}`}
        style={{
          background: "var(--bg-panel)",
          borderRight: "1px solid var(--border)",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
          zIndex: 200,
          width: sidebarResize.width,
          minWidth: sidebarResize.width,
          transition: sidebarOpen || sidebarResize.isResizing ? "none" : undefined,
        }}
      >
        {sidebarContent}
      </div>

      {/* Sidebar drag handle */}
      {sidebarOpen && (
        <ResizeHandle
          side="right"
          ariaLabel="Resize sidebar"
          onResizeStart={sidebarResize.beginResize}
          onResize={sidebarResize.resizeBy}
          onResizeEnd={sidebarResize.endResize}
        />
      )}

      {/* Center: chat */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0 }}>
        <AppToolbar
          topBarRef={topBarRef}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          showChat={showChat}
          isMobile={isMobile}
          selectedSession={selectedSession}
          editingTitle={editingTitle}
          titleDraft={titleDraft}
          titleInputRef={titleInputRef}
          onTitleDraftChange={setTitleDraft}
          onTitleKeyDown={handleTitleKeyDown}
          onSaveTitle={handleSaveTitle}
          onStartTitleEdit={handleStartTitleEdit}
          topBarSessionTitle={topBarSessionTitle}
          topBarProjectName={topBarProjectName}
          topBarCwd={topBarCwd}
          autoNameStatus={autoNameStatus}
          onAutoName={handleAutoName}
          updateStatus={updateStatus}
          updateCommand={versionStatus?.updateCommand ?? ""}
          sessionStats={sessionStats}
          contextUsage={contextUsage}
          generativeUI={settings.generativeUI}
          onGenerativeUIToggle={handleGenerativeUIToggle}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          rightPanelOpen={rightPanelOpen}
          onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
        />

        {/* Chat content */}
        <div style={{ flex: 1, overflow: "hidden", position: "relative" }}>
          {showChat ? (
            <ChatWindow
              key={sessionKey}
              session={selectedSession}
              newSessionCwd={effectiveNewSessionCwd}
              onAgentEnd={handleAgentEnd}
              onSessionCreated={handleSessionCreated}
              onSessionForked={handleSessionForked}
              modelsRefreshKey={modelsRefreshKey}
              chatInputRef={chatInputRef}
              onBranchDataChange={handleBranchDataChange}
              onSessionStatsChange={handleSessionStatsChange}
              onContextUsageChange={handleContextUsageChange}
              generativeUI={settings.generativeUI}
              forkSettings={{
                enabled: settings.forkEnabled,
                suggestTokens: settings.forkSuggestTokens,
                autoTokens: settings.forkAutoTokens,
                minMessages: settings.forkMinMessages,
              }}
              activeFilePath={activeFileTab?.filePath ?? null}
              onOpenFileAtLine={handleOpenFileAtLine}
            />
          ) : showPlaceholder ? (
            activeCwd ? (
              <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 15 }}>
                Select a session from the sidebar
              </div>
            ) : (
              <div className="empty-start-surface" style={{ position: "absolute", top: 12, left: 12, display: "flex", alignItems: "flex-start", gap: 8, userSelect: "none", pointerEvents: "none" }}>
                <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.7, flexShrink: 0 }}>
                  <line x1="20" y1="12" x2="4" y2="12" /><polyline points="10 6 4 12 10 18" />
                </svg>
                <div>
                  <div style={{ fontSize: 18, fontWeight: 600, color: "var(--text)", marginBottom: 8 }}>Get Started</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.8 }}>
                    <span style={{ color: "var(--text-dim)", marginRight: 6 }}>1.</span>Select a project directory from the sidebar<br />
                    <span style={{ color: "var(--text-dim)", marginRight: 6 }}>2.</span>Add models via the <strong style={{ color: "var(--text)" }}>Models</strong> button at the bottom
                  </div>
                </div>
              </div>
            )
          ) : null}
        </div>
      </div>

      {/* Right panel drag handle */}
      {rightPanelOpen && (
        <ResizeHandle
          side="left"
          ariaLabel="Resize right panel"
          onResizeStart={rightPanelResize.beginResize}
          onResize={rightPanelResize.resizeBy}
          onResizeEnd={rightPanelResize.endResize}
        />
      )}

      {/* Right panel: files + tools */}
      <div
        className={`right-panel-container${rightPanelOpen ? " right-panel-open" : " right-panel-closed"}`}
        style={{
          display: rightPanelOpen ? "flex" : "none",
          flexDirection: "column",
          borderLeft: "1px solid var(--border)",
          background: "var(--bg)",
          flexShrink: 0,
          width: rightPanelResize.width,
          minWidth: rightPanelResize.width,
          transition: rightPanelResize.isResizing ? "none" : undefined,
        }}
      >
        {/* Right panel tab bar */}
        <div style={{ display: "flex", alignItems: "center", flexShrink: 0, background: "var(--bg-panel)", borderBottom: "1px solid var(--border)", height: 36 }}>
          <button
            type="button"
            className="right-panel-back-button"
            onClick={() => setRightPanelOpen(false)}
            title="Back to chat"
            aria-label="Back to chat"
            style={{
              height: 36,
              padding: "0 10px",
              border: "none",
              borderRight: "1px solid var(--border)",
              background: "var(--bg-panel)",
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 12,
              alignItems: "center",
              gap: 6,
              flexShrink: 0,
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="19" y1="12" x2="5" y2="12" />
              <polyline points="12 19 5 12 12 5" />
            </svg>
            <span>Chat</span>
          </button>
          <div style={{ flex: 1, overflow: "hidden" }}>
            <TabBar
              tabs={rightTabs}
              activeTabId={activeRightTabId}
              onSelectTab={setActiveRightTabId}
              onCloseTab={handleCloseFileTab}
              onAskAI={(filePath) => {
                const prompt = `I'm looking at \`${filePath}\`. `;
                chatInputRef?.current?.insertIfEmpty(prompt);
              }}
            />
          </div>

        </div>

        {/* File content */}
        <div style={{ flex: 1, overflow: "hidden" }}>
          {activeRightTabId === "files" ? (
            <FileTreePanel
              cwd={activeCwd ?? selectedSession?.cwd ?? newSessionCwd ?? null}
              refreshKey={explorerRefreshKey}
              onOpenFile={handleOpenFile}
              onExploreFile={handleExploreFile}
              onAtMention={handleAtMention}
              watchEnabled={rightPanelOpen && activeRightTabId === "files"}
            />
          ) : activeRightTabId === "tools" ? (
            <ToolsPanel
              refreshKey={appsRefreshKey}
              visibleAppId={interactiveApp?.appId ?? null}
              cwd={activeCwd ?? selectedSession?.cwd ?? newSessionCwd ?? null}
              onOpenApp={handleOpenInteractiveApp}
              onAppChanged={handleInteractiveAppChanged}
              agentRuntimeExtra={(
                <BranchNavigator
                  tree={branchTree}
                  activeLeafId={branchActiveLeafId}
                  onLeafChange={handleBranchLeafChange}
                  hasSession={!!selectedSession}
                  embedded
                />
              )}
            />
          ) : activeFileTab?.filePath ? (
            activeFileTab.filePath.startsWith("__") ? (
              <GlobalFileEditor filePath={activeFileTab.filePath} />
            ) : (
              <FileViewerErrorBoundary filePath={activeFileTab.filePath}><FileViewer filePath={activeFileTab.filePath} cwd={activeCwd ?? undefined} onOpenFile={handleOpenFile} scrollToLine={pendingScrollLine} viewerState={activeFileTab.viewerState} onViewerStateChange={(state) => handleFileViewerStateChange(activeFileTab.id, state)} /></FileViewerErrorBoundary>
            )
          ) : (
            <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12 }}>
              No file open
            </div>
          )}
        </div>
      </div>
    </div>
    {settingsOpen && (
      <SettingsDialog
        cwd={settingsCwd}
        generativeUI={settings.generativeUI}
        initialTab={settingsInitialTab}
        onGenerativeUIToggle={handleGenerativeUIToggle}
        onModelsChanged={() => setModelsRefreshKey((k) => k + 1)}
        onProjectSelect={handleProjectSelect}
        onProjectsChanged={() => setRefreshKey((k) => k + 1)}
        onClose={() => {
          setSettingsOpen(false);
          setModelsRefreshKey((k) => k + 1);
        }}
      />
    )}
    <InteractiveAppModal
      appType={interactiveApp?.appType ?? "stexp"}
      filePath={interactiveApp?.filePath ?? null}
      cwd={interactiveApp?.cwd ?? null}
      appId={interactiveApp?.appId ?? null}
      sessionId={selectedSession?.id ?? null}
      onClose={() => setInteractiveApp(null)}
      onAppChanged={handleInteractiveAppChanged}
      onOpenTools={openToolsTab}
    />
    {filePreviewWindows.map((item, index) => (
      <FilePreviewWindow
        key={item.id}
        id={item.id}
        filePath={item.filePath}
        fileName={item.fileName}
        cwd={activeCwd ?? selectedSession?.cwd ?? newSessionCwd ?? undefined}
        active={index === filePreviewWindows.length - 1}
        stackIndex={index}
        zIndex={700 + index}
        onClose={handleCloseFilePreview}
        onFocus={handleFocusFilePreview}
        onOpenFile={handleOpenFile}
      />
    ))}
    </>
  );
}
