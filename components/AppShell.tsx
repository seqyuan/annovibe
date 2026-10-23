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
import { WorkbenchTab } from "./WorkbenchTab";
import { BranchNavigator } from "./BranchNavigator";
import { SettingsDialog, type SettingsTab } from "./SettingsDialog";
import { WorkbenchLauncherModal } from "./WorkbenchLauncherModal";
import { WorkbenchRuntimePopover, type WorkbenchRuntimeKernel } from "./WorkbenchRuntimePopover";
import { useTheme } from "@/hooks/useTheme";
import { useResizable } from "@/hooks/useResizable";
import type { SessionInfo, SessionTreeNode } from "@/lib/types";
import type { ExternalAppType, SerializedExternalApp } from "@/lib/external-app-types";
import { getToolNamesForPreset } from "@/lib/tool-presets";
import { buildAskAboutArtifactPrompt, buildEditArtifactPrompt } from "@/lib/workbench-prompts";
import type { WorkbenchArtifactRecord } from "@/lib/workbench-artifacts";
import type { ChatInputHandle } from "./ChatInput";

interface AppSettings {
  generativeUI: boolean;
  plotIdleTimeoutMs: number;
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

type PlotKernelLanguage = "python" | "r";

interface PlotKernelProcess {
  pid: number;
  ppid: number;
  rssBytes: number;
  language: PlotKernelLanguage;
  command: string;
  cwd: string | null;
  sessionId: string | null;
  lastActivity: string | null;
  source: "process";
}

interface PlotKernelStatus {
  totalBytes: number;
  currentSessionBytes: number;
  kernels: PlotKernelProcess[];
  projects: Record<string, number>;
  generatedAt: string;
  precision: "process";
  error?: string;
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

const DEFAULT_PLOT_IDLE_TIMEOUT_MS = 48 * 60 * 60 * 1000;
const PREVIEW_FILE_EXTS = new Set(["pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"]);

function formatPlotBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0G";
  const gib = bytes / 1024 / 1024 / 1024;
  return `${gib.toFixed(1)}G`;
}

function formatIdleTimeout(ms: number): string {
  if (ms <= 0) return "never";
  const hours = ms / 60 / 60 / 1000;
  if (hours >= 24 && Number.isInteger(hours / 24)) return `${hours / 24}d`;
  if (Number.isInteger(hours)) return `${hours}h`;
  return `${Math.round(ms / 60 / 1000)}m`;
}

function isPlotKernelStatus(value: PlotKernelStatus | { error?: string }): value is PlotKernelStatus {
  return "totalBytes" in value && "kernels" in value;
}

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

function buildWorkbenchLaunchPrompt(input: {
  kernel: PlotKernelLanguage;
  kernelId?: string | null;
  kernelDisplayName?: string | null;
  sourcePath: string;
  notes: string;
  isDescribeMode?: boolean;
}): string {
  const lines = [
    "Workbench session start.",
    "",
    `Kernel: ${input.kernel === "r" ? "R" : "Python"}`,
  ];

  if (input.kernelId) {
    lines.push(`Kernel ID: ${input.kernelId}${input.kernelDisplayName ? ` (${input.kernelDisplayName})` : ""}`);
  }

  if (input.sourcePath) {
    lines.push(`Primary source: ${input.sourcePath}`);
  } else {
    lines.push("Primary source: none selected");
  }

  if (input.notes) {
    lines.push("Notes:");
    lines.push(input.notes);
  }

  const kernelInstruction = input.kernelId
    ? `When calling \`kernel_plot_run\` or \`kernel_plot_render\`, pass kernelId: ${JSON.stringify(input.kernelId)}.`
    : "Use the current project/default Workbench kernel for tool calls.";

  const runtimeInstructions = [
    "CRITICAL — runtime mode:",
    "- ALWAYS pass `runtime: \"kernel-lite\"` to every `kernel_plot_run` call. This keeps loaded data, imported packages (library/import), and variables in warm memory across turns. If you use `runtime: \"worker\"` (one-shot), all loaded state is lost between calls and the analysis restarts from scratch on the next turn.",
    "- Only use `runtime: \"worker\"` for quick one-shot scripts where memory persistence is not needed.",
    "- `kernel_plot_render` is always one-shot and does not share memory — use `kernel_plot_run` with `kernel-lite` for iterative work.",
  ];

  const sourceInstruction = input.sourcePath
    ? `Initialize this workbench for analysis. Prefer the warm runtime tools (\`kernel_plot_run\`, \`kernel_plot_render\`, \`kernel_plot_artifacts\`, \`kernel_plot_stop\`) for loading data, inspecting object structure, and generating figures or tables. Use \`kernel_plot_render\` for quick iterative plots that appear inline. Use \`kernel_plot_run\` + \`runtime: "kernel-lite"\` when working with data already in warm memory or when saving final artifacts — this keeps loaded data persistent. First, verify the provided input path, load or inspect only that explicit source plus any files mentioned in Notes, and prepare the session for iterative analysis. Keep the first response concise and operational.`
    : `Quick-start this workbench without loading data. Prefer the warm runtime tools (\`kernel_plot_run\`, \`kernel_plot_render\`, \`kernel_plot_artifacts\`, \`kernel_plot_stop\`) when the user later asks for analysis, plots, or saved artifacts. Do not search the project for \`.rds\`, \`.qs\`, \`.h5ad\`, or other dataset files unless the user explicitly asks. For now, only confirm the selected kernel/runtime is ready and ask what data or task to use next. Keep the first response concise and operational.`;

  lines.push(
    "",
    kernelInstruction,
    "",
    ...runtimeInstructions,
    ...(input.isDescribeMode ? ["", "DESCRIBE MODE — the user is a domain expert, not necessarily a coder:", "- The user will describe what they want in high-level terms (e.g. \"compare gene expression between clusters\", \"make a circos plot\").", "- Proactively suggest analysis approaches and explain your reasoning in plain language before writing code.", "- After each result, summarize what was found in domain terms and suggest logical next steps.", "- When the user mentions a figure type (heatmap, volcano, UMAP, circos, dotplot, etc.), pick the appropriate library and parameters without asking for low-level details.", "- If you need a parameter the user didn't specify (e.g. which genes to plot), ask clearly and concisely.", "- Always confirm what the output means for the user's research question."] : []),
    "",
    sourceInstruction,
  );

  return lines.join("\n");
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
  const [settings, setSettings] = useState<AppSettings>({ generativeUI: true, plotIdleTimeoutMs: DEFAULT_PLOT_IDLE_TIMEOUT_MS, forkEnabled: true, forkSuggestTokens: 180_000, forkAutoTokens: 400_000, forkMinMessages: 20 });
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // Resizable panels
  const sidebarResize = useResizable({ initialWidth: 260, minWidth: 180, maxWidth: 500, storageKey: "--pi-sidebar-width" });
  const rightPanelResize = useResizable({ initialWidth: 500, minWidth: 300, maxWidth: 1200, storageKey: "--pi-right-panel-width", direction: "left" });
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  const workbenchRuntimeButtonRef = useRef<HTMLButtonElement>(null);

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
          plotIdleTimeoutMs: typeof data?.settings?.plotIdleTimeoutMs === "number" ? data.settings.plotIdleTimeoutMs : cur.plotIdleTimeoutMs,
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
          ...(typeof data.settings?.plotIdleTimeoutMs === "number" ? { plotIdleTimeoutMs: data.settings.plotIdleTimeoutMs } : {}),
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

  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchRuntimeOpen, setWorkbenchRuntimeOpen] = useState(false);
  const [workbenchLauncherCwd, setWorkbenchLauncherCwd] = useState<string | null>(null);
  const [workbenchBusy, setWorkbenchBusy] = useState(false);
  const [toolPresetIsWorkbench, setToolPresetIsWorkbench] = useState(false);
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
    setWorkbenchOpen(false);
    setWorkbenchLauncherCwd(null);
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
    setWorkbenchOpen(false);
    setWorkbenchLauncherCwd(null);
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
    setWorkbenchOpen(false);
    setWorkbenchLauncherCwd(null);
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
    setWorkbenchOpen(false);
    setWorkbenchLauncherCwd(null);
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
      setWorkbenchOpen(false);
      setWorkbenchLauncherCwd(null);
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

  const handleOpenWorkbenchLauncher = useCallback((cwd: string) => {
    setWorkbenchLauncherCwd(cwd);
    setWorkbenchOpen(true);
  }, []);

  const closeWorkbenchLauncher = useCallback(() => {
    setWorkbenchOpen(false);
    setWorkbenchLauncherCwd(null);
  }, []);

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
    ...(selectedSession?.sessionKind === "workbench"
      ? [{ id: "workbench", label: "Workbench", closable: false, icon: "report" as const }]
      : []),
    ...fileTabs,
  ];
  const activeFileTab = fileTabs.find((t) => t.id === activeRightTabId) ?? null;
  const topBarSessionTitle = selectedSession ? getSessionTitle(selectedSession) : effectiveNewSessionCwd ? "New chat" : "No session";
  const topBarCwd = selectedSession?.cwd ?? effectiveNewSessionCwd ?? activeCwd ?? "";
  const topBarProjectName = topBarCwd ? topBarCwd.replace(/\/+$/, "").split(/[\\/]/).filter(Boolean).pop() || topBarCwd : "";
  const settingsCwd = currentCwd;
  const selectedSessionId = selectedSession?.id ?? null;
  const workbenchCwd = workbenchLauncherCwd ?? settingsCwd;
  const openSettings = useCallback((tab: SettingsTab = "projects") => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  }, []);

  const [plotStatus, setPlotStatus] = useState<PlotKernelStatus | null>(null);
  const [plotStatusError, setPlotStatusError] = useState<string | null>(null);
  const [plotBusy, setPlotBusy] = useState<"all" | number | null>(null);
  const plotRequestKey = `${selectedSessionId ?? ""}|${settingsCwd ?? ""}`;
  const plotTotalBytes = plotStatus?.totalBytes ?? 0;
  const plotCurrentSessionBytes = plotStatus?.currentSessionBytes ?? 0;

  const loadPlotStatus = useCallback(async () => {
    const params = new URLSearchParams();
    if (settingsCwd) params.set("cwd", settingsCwd);
    if (selectedSessionId) params.set("sessionId", selectedSessionId);
    try {
      const res = await fetch(`/api/plot-kernels/status${params.toString() ? `?${params}` : ""}`);
      const data = await res.json() as PlotKernelStatus | { error?: string };
      if (!res.ok || !isPlotKernelStatus(data)) throw new Error(data.error ?? `HTTP ${res.status}`);
      setPlotStatus(data);
      setPlotStatusError(null);
    } catch (error) {
      setPlotStatusError(error instanceof Error ? error.message : String(error));
    }
  }, [selectedSessionId, settingsCwd]);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      await loadPlotStatus();
      if (!cancelled) {
        timer = window.setTimeout(tick, workbenchOpen || workbenchRuntimeOpen ? 3000 : 8000);
      }
    };
    let timer = window.setTimeout(tick, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loadPlotStatus, plotRequestKey, workbenchOpen, workbenchRuntimeOpen]);

  const handlePlotStop = useCallback(async () => {
    if (!selectedSessionId || plotBusy) return;
    setPlotBusy("all");
    setPlotStatusError(null);
    try {
      const res = await fetch("/api/plot-kernels/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: selectedSessionId }),
      });
      const data = await res.json() as { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      window.setTimeout(() => { void loadPlotStatus(); }, 600);
    } catch (error) {
      setPlotStatusError(error instanceof Error ? error.message : String(error));
    } finally {
      setPlotBusy(null);
    }
  }, [loadPlotStatus, plotBusy, selectedSessionId]);

  const handlePlotKernelsRelease = useCallback(async (kernels: WorkbenchRuntimeKernel[]) => {
    if (plotBusy || kernels.length === 0) return;
    setPlotBusy(kernels[0].pid);
    setPlotStatusError(null);
    try {
      for (const kernel of kernels) {
        const res = await fetch("/api/plot-kernels/stop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pid: kernel.pid,
            cwd: kernel.cwd,
            sessionId: kernel.sessionId,
            language: kernel.language,
          }),
        });
        const data = await res.json() as { error?: string };
        if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      window.setTimeout(() => { void loadPlotStatus(); }, 600);
    } catch (error) {
      setPlotStatusError(error instanceof Error ? error.message : String(error));
    } finally {
      setPlotBusy(null);
    }
  }, [loadPlotStatus, plotBusy]);

  const handleWorkbenchRuntimeButtonClick = useCallback(() => {
    setWorkbenchRuntimeOpen((open) => !open);
    void loadPlotStatus();
  }, [loadPlotStatus]);

  const handleOpenStatusFromWorkbenchRuntime = useCallback(() => {
    setWorkbenchRuntimeOpen(false);
    openToolsTab();
  }, [openToolsTab]);

  const handleOpenRuntimeSettings = useCallback(() => {
    setWorkbenchRuntimeOpen(false);
    setWorkbenchOpen(false);
    setWorkbenchLauncherCwd(null);
    openSettings("workbench-runtime");
  }, [openSettings]);

  const handleLaunchWorkbench = useCallback(async (input: {
    kernel: PlotKernelLanguage;
    kernelId: string | null;
    kernelDisplayName: string | null;
    sourcePath: string;
    notes: string;
    isDescribeMode: boolean;
  }) => {
    if (!workbenchCwd || workbenchBusy) return;
    setWorkbenchBusy(true);
    setPlotStatusError(null);

    const now = new Date().toISOString();
    const sessionName = `Workbench · ${input.kernel === "r" ? "R" : "Python"}`;
    const message = buildWorkbenchLaunchPrompt(input);

    try {
      if (input.kernelId) {
        const selectRes = await fetch("/api/plot-kernels", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "select", cwd: workbenchCwd, language: input.kernel, kernelId: input.kernelId }),
        });
        const selectData = await selectRes.json().catch(() => ({})) as { error?: string };
        if (!selectRes.ok || selectData.error) {
          throw new Error(selectData.error ?? `HTTP ${selectRes.status}`);
        }
      }

      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: workbenchCwd,
          type: "prompt",
          message,
          toolNames: getToolNamesForPreset("workbench"),
          sessionName,
          workbenchMeta: { sourcePath: input.sourcePath, kernel: input.kernel, kernelId: input.kernelId, kernelDisplayName: input.kernelDisplayName },
        }),
      });
      const data = await res.json().catch(() => ({})) as { sessionId?: string; error?: string };
      if (!res.ok || data.error || !data.sessionId) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }

      closeWorkbenchLauncher();
      setNewSessionCwd(null);
      setActiveCwd(workbenchCwd);
      setSelectedSession({
        id: data.sessionId,
        path: "",
        cwd: workbenchCwd,
        name: sessionName,
        created: now,
        modified: now,
        messageCount: 1,
        firstMessage: message,
        sessionKind: "workbench",
        createdBy: "launcher",
        sessionMeta: {
          sessionKind: "workbench",
          lastToolNames: getToolNamesForPreset("workbench"),
          createdBy: "launcher",
          createdAt: now,
          initialSourcePath: input.sourcePath || undefined,
          initialKernel: input.kernel,
        },
      });
      setActiveRightTabId("workbench");
      setRightPanelOpen(true);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setSessionKey((k) => k + 1);
      setRefreshKey((k) => k + 1);
      router.replace(`?session=${encodeURIComponent(data.sessionId)}`, { scroll: false });
      window.setTimeout(() => { void loadPlotStatus(); }, 600);
    } catch (error) {
      setPlotStatusError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorkbenchBusy(false);
    }
  }, [closeWorkbenchLauncher, loadPlotStatus, router, workbenchBusy, workbenchCwd]);

  const sidebarContent = (
    <>
      <SessionSidebar
        selectedSessionId={selectedSession?.id ?? null}
        onSelectSession={handleSelectSession}
        onNewSession={handleNewSession}
        onNewWorkbench={handleOpenWorkbenchLauncher}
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
        {/* Top bar */}
        <div
          ref={topBarRef}
          className="app-topbar"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexShrink: 0,
            borderBottom: "1px solid var(--border)",
            height: 48,
            padding: "0 8px",
            background: "var(--bg)",
          }}
        >
          <button
            className="topbar-sidebar-toggle"
            onClick={() => setSidebarOpen((v) => !v)}
            title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 32, height: 32, padding: 0,
              background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7,
              color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
          >
            {sidebarOpen ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            )}
          </button>

          <div className="topbar-title-area" style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
            <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 6 }}>
              {editingTitle && selectedSession ? (
                <input
                  ref={titleInputRef}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={handleTitleKeyDown}
                  onBlur={() => void handleSaveTitle()}
                  style={{
                    width: "min(360px, 34vw)",
                    height: 28,
                    boxSizing: "border-box",
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    background: "var(--bg-panel)",
                    color: "var(--text)",
                    padding: "0 8px",
                    fontSize: 13,
                    fontWeight: 500,
                    outline: "none",
                  }}
                />
              ) : (
                <>
                  <div
                    className="topbar-session-title"
                    title={topBarSessionTitle}
                    style={{
                      minWidth: 0,
                      maxWidth: "min(420px, 36vw)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      color: showChat ? "var(--text)" : "var(--text-muted)",
                      fontSize: 14,
                      fontWeight: 600,
                      lineHeight: 1.2,
                    }}
                  >
                    {topBarSessionTitle}
                  </div>
                  {selectedSession && (
                    <button
                      type="button"
                      className="topbar-rename-button"
                      onClick={handleStartTitleEdit}
                      title="Rename session"
                      style={{
                        width: 22,
                        height: 22,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 0,
                        border: "none",
                        borderRadius: 5,
                        background: "transparent",
                        color: "var(--text-dim)",
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "transparent"; }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                  )}
                </>
              )}
            </div>
            {topBarProjectName && (
              <>
                <span className="topbar-project-crumb" style={{ color: "var(--text-dim)", fontSize: 12, flexShrink: 0 }}>/</span>
                <span
                  className="topbar-project-crumb"
                  title={topBarCwd || topBarProjectName}
                  style={{
                    minWidth: 0,
                    maxWidth: "min(280px, 24vw)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    color: "var(--text-muted)",
                    fontSize: 12,
                    lineHeight: 1.2,
                  }}
                >
                  {topBarProjectName}
                </span>
              </>
            )}
          </div>

          {showChat && !isMobile && (
            <div className="topbar-chat-tools" style={{ display: "flex", alignItems: "center", gap: 6, height: 28, flexShrink: 0 }}>
              {selectedSession && (
                <a
                  className="topbar-export-button"
                  href={`/api/sessions/${encodeURIComponent(selectedSession.id)}/export`}
                  download
                  title="Export session as HTML"
                  aria-label="Export session as HTML"
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 28, height: 28,
                    color: "var(--text-muted)",
                    background: "var(--bg-panel)",
                    border: "1px solid var(--border)",
                    borderRadius: 7,
                    textDecoration: "none",
                    flexShrink: 0,
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                </a>
              )}
              {(() => {
                const hasMessages = Boolean(selectedSession && selectedSession.messageCount > 0);
                const naming = autoNameStatus.kind === "naming";
                const success = autoNameStatus.kind === "success";
                const error = autoNameStatus.kind === "error";
                const disabled = !selectedSession || !hasMessages || naming;
                const label = naming ? "Naming…" : success ? "Title updated" : error ? "Title failed" : "Auto title";
                const title = !selectedSession
                  ? "No session selected"
                  : !hasMessages
                    ? "No messages yet"
                    : error
                      ? (autoNameStatus.message ?? "Title generation failed")
                      : naming
                        ? "Generating a title from the conversation…"
                        : "Generate a title with the current model";

                return (
                  <button
                    type="button"
                    className="topbar-auto-title-button"
                    onClick={() => { void handleAutoName(); }}
                    disabled={disabled}
                    title={title}
                    aria-label={label}
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                      height: 28, padding: "0 9px",
                      background: success ? "rgba(34,197,94,0.10)" : error ? "rgba(239,68,68,0.10)" : "var(--bg-panel)",
                      border: `1px solid ${success ? "rgba(34,197,94,0.45)" : error ? "rgba(239,68,68,0.45)" : "var(--border)"}`,
                      borderRadius: 7,
                      cursor: disabled ? "not-allowed" : "pointer",
                      color: success ? "rgba(34,197,94,0.95)" : error ? "#dc2626" : disabled ? "var(--text-dim)" : "var(--text-muted)",
                      fontSize: 11,
                      whiteSpace: "nowrap",
                      transition: "color 0.1s, background 0.1s",
                      opacity: disabled && !naming ? 0.55 : 1,
                    }}
                    onMouseEnter={(e) => {
                      if (disabled) return;
                      e.currentTarget.style.color = "var(--text)";
                      e.currentTarget.style.background = "var(--bg-hover)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = success ? "rgba(34,197,94,0.95)" : error ? "#dc2626" : "var(--text-muted)";
                      e.currentTarget.style.background = success ? "rgba(34,197,94,0.10)" : error ? "rgba(239,68,68,0.10)" : "var(--bg-panel)";
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                      <path d="M12 3v2" />
                      <path d="M12 19v2" />
                      <path d="M3 12h2" />
                      <path d="M19 12h2" />
                      <path d="m5.6 5.6 1.4 1.4" />
                      <path d="m17 17 1.4 1.4" />
                      <path d="m5.6 18.4 1.4-1.4" />
                      <path d="m17 7 1.4-1.4" />
                    </svg>
                    <span className="topbar-auto-title-label">{label}</span>
                  </button>
                );
              })()}
              <button
                type="button"
                className="topbar-plot-button"
                ref={workbenchRuntimeButtonRef}
                onClick={handleWorkbenchRuntimeButtonClick}
                title={plotTotalBytes > 0 ? `Open Workbench runtime · ${formatPlotBytes(plotTotalBytes)}${plotCurrentSessionBytes > 0 ? ` (this session: ${formatPlotBytes(plotCurrentSessionBytes)})` : ""}` : "Open Workbench runtime status"}
                aria-label={plotTotalBytes > 0 ? `Open Workbench runtime · ${formatPlotBytes(plotTotalBytes)}${plotCurrentSessionBytes > 0 ? ` (this session: ${formatPlotBytes(plotCurrentSessionBytes)})` : ""}` : "Open Workbench runtime status"}
                style={{
                  display: "flex", alignItems: "center", gap: 6,
                  height: 28, padding: "0 9px",
                  background: workbenchRuntimeOpen ? "var(--bg-selected)" : (plotTotalBytes > 0 || toolPresetIsWorkbench) ? "rgba(37,99,235,0.08)" : "var(--bg-panel)",
                  border: `1px solid ${workbenchRuntimeOpen || plotTotalBytes > 0 || toolPresetIsWorkbench ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
                  borderRadius: 7,
                  cursor: "pointer",
                  color: (plotTotalBytes > 0 || toolPresetIsWorkbench) ? "var(--accent)" : "var(--text-muted)",
                  fontSize: 11,
                  whiteSpace: "nowrap",
                  transition: "color 0.1s, background 0.1s",
                  fontVariantNumeric: "tabular-nums",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.color = (plotTotalBytes > 0 || toolPresetIsWorkbench) ? "var(--accent)" : "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = (plotTotalBytes > 0 || toolPresetIsWorkbench) ? "var(--accent)" : "var(--text-muted)";
                  e.currentTarget.style.background = workbenchRuntimeOpen ? "var(--bg-selected)" : (plotTotalBytes > 0 || toolPresetIsWorkbench) ? "rgba(37,99,235,0.08)" : "var(--bg-panel)";
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <path d="M4 19V5" />
                  <path d="M4 19h16" />
                  <path d="m7 16 3-5 4 3 4-7" />
                </svg>
                <span className="topbar-plot-label">Workbench</span>
                {plotTotalBytes > 0 && (
                  <span className="topbar-plot-memory">
                    {plotCurrentSessionBytes > 0 && plotCurrentSessionBytes !== plotTotalBytes
                      ? `${formatPlotBytes(plotCurrentSessionBytes)} / ${formatPlotBytes(plotTotalBytes)}`
                      : formatPlotBytes(plotTotalBytes)}
                  </span>
                )}
              </button>
            </div>
          )}
          {updateStatus && (
            <button
              type="button"
              className="topbar-update-button"
              title={updateStatus.title}
              onClick={() => navigator.clipboard?.writeText(versionStatus?.updateCommand ?? "").catch(() => {})}
              style={{
                height: 28,
                padding: "0 9px",
                borderRadius: 7,
                border: "1px solid rgba(34,197,94,0.35)",
                background: "rgba(34,197,94,0.10)",
                color: "rgba(34,197,94,0.95)",
                cursor: "pointer",
                fontSize: 11,
                fontWeight: 650,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {updateStatus.label}
            </button>
          )}
          {/* Mobile: show Workbench button separately since topbar chat tools are hidden */}
          {showChat && isMobile && (
            <button
              type="button"
              className="topbar-plot-button"
              ref={workbenchRuntimeButtonRef}
              onClick={handleWorkbenchRuntimeButtonClick}
              title={plotTotalBytes > 0 ? `Open Workbench runtime · ${formatPlotBytes(plotTotalBytes)}${plotCurrentSessionBytes > 0 ? ` (this session: ${formatPlotBytes(plotCurrentSessionBytes)})` : ""}` : "Open Workbench runtime status"}
              aria-label={plotTotalBytes > 0 ? `Open Workbench runtime · ${formatPlotBytes(plotTotalBytes)}${plotCurrentSessionBytes > 0 ? ` (this session: ${formatPlotBytes(plotCurrentSessionBytes)})` : ""}` : "Open Workbench runtime status"}
              style={{
                display: "flex", alignItems: "center", gap: 4,
                height: 28, padding: "0 7px", flexShrink: 0,
                background: workbenchRuntimeOpen ? "var(--bg-selected)" : (plotTotalBytes > 0 || toolPresetIsWorkbench) ? "rgba(37,99,235,0.08)" : "var(--bg-panel)",
                border: `1px solid ${workbenchRuntimeOpen || plotTotalBytes > 0 || toolPresetIsWorkbench ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
                borderRadius: 7,
                cursor: "pointer",
                color: (plotTotalBytes > 0 || toolPresetIsWorkbench) ? "var(--accent)" : "var(--text-muted)",
                fontSize: 11,
                whiteSpace: "nowrap",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                <path d="M4 19V5" />
                <path d="M4 19h16" />
                <path d="m7 16 3-5 4 3 4-7" />
              </svg>
              <span className="topbar-plot-label">WB</span>
              {plotTotalBytes > 0 && (
                <span className="topbar-plot-memory">
                  {plotCurrentSessionBytes > 0 && plotCurrentSessionBytes !== plotTotalBytes
                    ? `${formatPlotBytes(plotCurrentSessionBytes)} / ${formatPlotBytes(plotTotalBytes)}`
                    : formatPlotBytes(plotTotalBytes)}
                </span>
              )}
            </button>
          )}
          {/* Session stats — right-aligned in top bar */}
          {showChat && (sessionStats || contextUsage) && (() => {
            const t = sessionStats?.tokens;
            const fmt = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(0)}k` : String(n);

            let ctxColor = "var(--text-muted)";
            let ctxStr: string | null = null;
            if (contextUsage?.contextWindow) {
              const pct = contextUsage.percent;
              if (pct !== null && pct > 90) ctxColor = "#ef4444";
              else if (pct !== null && pct > 70) ctxColor = "rgba(234,179,8,0.95)";
              ctxStr = pct !== null ? `${pct.toFixed(0)}% / ${fmt(contextUsage.contextWindow)}` : `? / ${fmt(contextUsage.contextWindow)}`;
            }

            const tooltipParts: string[] = [];
            if (t) {
              tooltipParts.push(`in: ${t.input.toLocaleString()}`);
              tooltipParts.push(`out: ${t.output.toLocaleString()}`);
              tooltipParts.push(`cache read: ${t.cacheRead.toLocaleString()}`);
              tooltipParts.push(`cache write: ${t.cacheWrite.toLocaleString()}`);
            }
            if (contextUsage?.contextWindow) {
              const pct = contextUsage.percent;
              tooltipParts.push(`context: ${pct !== null ? pct.toFixed(1) + "%" : "unknown"} of ${contextUsage.contextWindow.toLocaleString()} tokens`);
            }
            const tooltip = tooltipParts.join("  |  ");

            return (
              <div
                className="topbar-session-stats"
                title={tooltip}
                style={{
                  display: "flex", alignItems: "center", gap: 10,
                  padding: "0 8px",
                  height: 28,
                  border: "1px solid var(--border)",
                  borderRadius: 7,
                  background: "var(--bg-panel)",
                  fontSize: 11, color: "var(--text-muted)",
                  whiteSpace: "nowrap", cursor: "default",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {t && t.input > 0 && (
                  <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="5" y1="8.5" x2="5" y2="1.5" /><polyline points="2 4 5 1.5 8 4" />
                    </svg>
                    {fmt(t.input)}
                  </span>
                )}
                {t && t.output > 0 && (
                  <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="5" y1="1.5" x2="5" y2="8.5" /><polyline points="2 6 5 8.5 8 6" />
                    </svg>
                    {fmt(t.output)}
                  </span>
                )}
                {t && t.cacheRead > 0 && (
                  <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M8.5 5a3.5 3.5 0 1 1-1-2.45" /><polyline points="6.5 1.5 8.5 2.5 7.5 4.5" />
                    </svg>
                    {fmt(t.cacheRead)}
                  </span>
                )}
                {ctxStr && (
                  <span style={{ display: "flex", alignItems: "center", gap: 4, color: ctxColor }}>
                    <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M1 9 L1 5 Q1 1 5 1 Q9 1 9 5 L9 9" /><line x1="1" y1="9" x2="9" y2="9" />
                    </svg>
                    {ctxStr}
                  </span>
                )}
              </div>
            );
          })()}
          <button
            type="button"
            className="topbar-icon-button topbar-generate-ui-toggle"
            onClick={handleGenerativeUIToggle}
            title={`生成式 UI: ${settings.generativeUI ? "on" : "off"}`}
            aria-label={`生成式 UI: ${settings.generativeUI ? "on" : "off"}`}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 32, height: 28, padding: 0,
              background: settings.generativeUI ? "var(--bg-selected)" : "var(--bg-panel)",
              border: `1px solid ${settings.generativeUI ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
              borderRadius: 7,
              color: settings.generativeUI ? "var(--accent)" : "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
              transition: "color 0.12s, background 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = settings.generativeUI ? "var(--accent)" : "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = settings.generativeUI ? "var(--accent)" : "var(--text-muted)";
              e.currentTarget.style.background = settings.generativeUI ? "var(--bg-selected)" : "var(--bg-panel)";
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
              <path d="M16 17h5" />
              <path d="M18.5 14.5v5" />
            </svg>
          </button>
          <button
            className="topbar-icon-button topbar-theme-toggle"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              toggleTheme({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
            }}
            title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            aria-pressed={isDark}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 32, height: 28, padding: 0,
              background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7,
              color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
          >
            {isDark ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
          <button
            className="topbar-icon-button topbar-right-panel-toggle"
            onClick={() => setRightPanelOpen((v) => !v)}
            title={rightPanelOpen ? "Hide right panel" : "Show right panel"}
            aria-label={rightPanelOpen ? "Hide right panel" : "Show right panel"}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 32, height: 28, padding: 0,
              background: rightPanelOpen ? "var(--bg-selected)" : "var(--bg-panel)",
              border: `1px solid ${rightPanelOpen ? "rgba(37,99,235,0.45)" : "var(--border)"}`,
              borderRadius: 7,
              color: rightPanelOpen ? "var(--accent)" : "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
              transition: "color 0.12s, background 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = rightPanelOpen ? "var(--accent)" : "var(--text)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = rightPanelOpen ? "var(--accent)" : "var(--text-muted)";
              e.currentTarget.style.background = rightPanelOpen ? "var(--bg-selected)" : "var(--bg-panel)";
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
            </svg>
          </button>
        </div>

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
              onToolPresetActive={setToolPresetIsWorkbench}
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
          ) : activeRightTabId === "workbench" && selectedSession ? (
            <WorkbenchTab
              sessionId={selectedSession.id}
              cwd={selectedSession.cwd}
              onAskAboutCell={(code, cellIndex) => {
                const snippet = code.length > 400 ? code.slice(0, 400) + "..." : code;
                chatInputRef?.current?.insertText(`Explain the code in workbench cell #${cellIndex}:\n\`\`\`\n${snippet}\n\`\`\`\n`);
              }}
              onAskAboutArtifact={(artifact: WorkbenchArtifactRecord) => {
                chatInputRef?.current?.insertText(buildAskAboutArtifactPrompt(artifact));
              }}
              onEditArtifact={(artifact: WorkbenchArtifactRecord) => {
                chatInputRef?.current?.insertText(buildEditArtifactPrompt(artifact));
              }}
              onOpenArtifact={(filePath) => {
                const fileName = filePath.split(/[\\/]/).pop() || filePath;
                handleOpenFile(filePath, fileName);
              }}
            />
          ) : activeFileTab?.filePath ? (
            activeFileTab.filePath.startsWith("__") ? (
              <GlobalFileEditor filePath={activeFileTab.filePath} />
            ) : (
              <FileViewerErrorBoundary filePath={activeFileTab.filePath}><FileViewer filePath={activeFileTab.filePath} cwd={activeCwd ?? undefined} onOpenFile={handleOpenFile} scrollToLine={pendingScrollLine} workbenchSessionId={selectedSession?.sessionKind === "workbench" ? selectedSession.id : null} onAskAboutArtifact={(artifact) => chatInputRef?.current?.insertText(buildAskAboutArtifactPrompt(artifact))} onEditArtifact={(artifact) => chatInputRef?.current?.insertText(buildEditArtifactPrompt(artifact))} viewerState={activeFileTab.viewerState} onViewerStateChange={(state) => handleFileViewerStateChange(activeFileTab.id, state)} /></FileViewerErrorBoundary>
            )
          ) : (
            <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12 }}>
              No file open
            </div>
          )}
        </div>
      </div>
    </div>
    <WorkbenchRuntimePopover
      open={workbenchRuntimeOpen}
      anchorRef={workbenchRuntimeButtonRef}
      status={plotStatus}
      error={plotStatusError}
      currentSessionId={selectedSessionId}
      currentCwd={settingsCwd}
      idleTimeoutLabel={formatIdleTimeout(settings.plotIdleTimeoutMs)}
      busyPid={typeof plotBusy === "number" ? plotBusy : null}
      onClose={() => setWorkbenchRuntimeOpen(false)}
      onRefresh={() => { void loadPlotStatus(); }}
      onReleaseKernels={(kernels) => { void handlePlotKernelsRelease(kernels); }}
      onOpenSettings={handleOpenRuntimeSettings}
      onOpenStatus={handleOpenStatusFromWorkbenchRuntime}
    />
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
    {workbenchOpen && (
      <WorkbenchLauncherModal
        cwd={workbenchCwd}
        runtime={{
          totalBytes: plotTotalBytes,
          currentSessionBytes: plotCurrentSessionBytes,
          idleTimeoutLabel: formatIdleTimeout(settings.plotIdleTimeoutMs),
        }}
        runtimeError={plotStatusError}
        busy={workbenchBusy}
        onClose={closeWorkbenchLauncher}
        onLaunch={(input) => handleLaunchWorkbench(input)}
        onReleaseCurrentRuntime={selectedSession?.id && selectedSession.cwd === workbenchCwd ? (() => { void handlePlotStop(); }) : undefined}
        onOpenSettings={handleOpenRuntimeSettings}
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
