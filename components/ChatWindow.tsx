"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentMessage, SessionInfo, SessionTreeNode, ToolResultMessage } from "@/lib/types";
import { ChatInput, type ChatInputHandle, type AttachedImage, type AttachedDocument } from "./ChatInput";
import type { ComposerSkill } from "@/lib/composer-skills";
import { useMessageRefs } from "./ChatMinimap";
import { MessageList } from "./MessageList";
import { extractSubagentRuns, mergeSnapshotRuns, mergeSubagentRuns } from "@/lib/subagent-run";
import { summarizeSubagentSnapshot } from "@/lib/subagent-widget";
import { useAgentSession } from "@/hooks/useAgentSession";
import { useSubagentRuns, type SubagentDetailBundle, type SubagentRunsStatus } from "@/hooks/useSubagentRuns";
import {
  SubagentControlProvider,
  useSubagentControl,
  type SubagentControlHandle,
} from "@/hooks/useSubagentControl";
import { useDragDrop } from "@/hooks/useDragDrop";
import { APP_NAME } from "@/lib/brand";
import { derivePromptHistory } from "@/lib/composer-input-history";
import { ProjectTrustBanner } from "./ProjectTrustBanner";
import { SessionMediaProvider } from "./SessionMediaContext";
import { ExtensionDialog, ExtensionNotices, ExtensionStatusBar, ExtensionBelowEditorBar } from "./ExtensionUi";
import { TerminalOutput } from "@/components/TerminalOutput";
import {
  requestNotificationPermission,
  shouldShowBrowserNotification,
  showBrowserNotification,
} from "@/lib/browser-notifications";

function projectNameFromCwd(cwd: string | null | undefined): string | null {
  if (!cwd) return null;
  const trimmed = cwd.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

interface Props {
  session: SessionInfo | null;
  newSessionCwd: string | null;
  onAgentEnd?: () => void;
  onSessionCreated?: (session: SessionInfo) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => void;
  onSessionStatsChange?: (stats: { tokens: { input: number; output: number; cacheRead: number; cacheWrite: number } } | null) => void;
  onContextUsageChange?: (usage: { percent: number | null; contextWindow: number; tokens: number | null } | null) => void;
  forkSettings?: {
    enabled: boolean;
    suggestEnabled?: boolean;
    suggestTokens: number;
    autoTokens: number;
    minMessages: number;
  };
  activeFilePath?: string | null;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
  /** composer 里「去配置模型」按钮：打开「设置 › 模型」。 */
  onOpenModelsSettings?: () => void;
}

function messageTextForHistory(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: "text"; text: string } =>
      !!block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

function useIsMobile(breakpoint = 768) {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);
    const update = () => setIsMobile(media.matches);
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener(update);
    return () => media.removeListener(update);
  }, [breakpoint]);

  return isMobile;
}

const TYPEWRITER_PHRASES = [
  "annotate and analyze.",
  "vibe code bioinformatics.",
  "turn data into figures.",
  "inspect your project.",
  "build a reproducible report.",
  "run R/Python plots.",
  "summarize that paper.",
  "review the pipeline.",
  "compare markers.",
  "draft methods.",
  "find the next analysis step.",
];

interface VersionStatus {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  updateCommand: string;
}

function Typewriter({ phrases }: { phrases: string[] }) {
  const [phraseIdx, setPhraseIdx] = useState(() => Math.floor(Math.random() * phrases.length));
  const [text, setText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [caretOn, setCaretOn] = useState(true);

  useEffect(() => {
    const blink = setInterval(() => setCaretOn((v) => !v), 530);
    return () => clearInterval(blink);
  }, []);

  useEffect(() => {
    const current = phrases[phraseIdx];
    let timeout: ReturnType<typeof setTimeout>;
    if (!deleting && text === current) {
      timeout = setTimeout(() => setDeleting(true), 1800);
    } else if (deleting && text === "") {
      setDeleting(false);
      setPhraseIdx((i) => (i + 1) % phrases.length);
    } else {
      const next = deleting ? current.slice(0, text.length - 1) : current.slice(0, text.length + 1);
      timeout = setTimeout(() => setText(next), deleting ? 28 : 55);
    }
    return () => clearTimeout(timeout);
  }, [text, deleting, phraseIdx, phrases]);

  return (
    <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>
      {text}
      <span style={{ opacity: caretOn ? 1 : 0, color: "var(--accent)", marginLeft: 1 }}>▍</span>
    </span>
  );
}

function VersionBadge({ status }: { status: VersionStatus | null }) {
  const current = status?.current ?? process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";
  if (status?.updateAvailable) {
    const latest = status.latest ? `v${status.latest}` : "latest";
    return (
      <span
        title={`Current v${current}; latest ${latest}; run ${status.updateCommand}`}
        style={{
          display: "block",
          maxWidth: "100%",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          fontSize: 11,
          color: "var(--accent)",
        }}
      >
        Update: <code style={{ fontFamily: "var(--font-mono)", color: "var(--accent)" }}>{status.updateCommand}</code>
      </span>
    );
  }
  return (
    <span
      title={`AnnoVibe v${current}`}
      style={{ fontSize: 11, color: "var(--text-dim)", whiteSpace: "nowrap" }}
    >
      v{current}
    </span>
  );
}

export function ChatWindow({ session, newSessionCwd, onAgentEnd, onSessionCreated, onSessionForked, modelsRefreshKey, chatInputRef, onBranchDataChange, onSessionStatsChange, onContextUsageChange, forkSettings, activeFilePath, onOpenFileAtLine, onOpenModelsSettings }: Props) {
  // File context state (P2: active file as chat context)
  const [fileContextDismissed, setFileContextDismissed] = useState(false);
  const effectiveFilePath = activeFilePath && !fileContextDismissed ? activeFilePath : null;

  // Reset dismissal when file changes
  useEffect(() => {
    setFileContextDismissed(false);
  }, [activeFilePath]);

  const notificationWorkspace = session?.name?.trim()
    || (session?.cwd ? session.cwd.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() : "")
    || "";

  const handleAgentEndWithNotification = useCallback(() => {
    if (shouldShowBrowserNotification()) {
      showBrowserNotification({
        title: notificationWorkspace ? `${APP_NAME} · ${notificationWorkspace}` : APP_NAME,
        body: "Agent finished",
        tag: `agent-done-${session?.id ?? "new"}`,
      });
    }
    onAgentEnd?.();
  }, [notificationWorkspace, onAgentEnd, session?.id]);

  // 子 agent 控制面。这个 ref 必须在 `useAgentSession` 之前存在：那个 hook 通过
  // ref 读 `handleEvent`（零依赖 callback，不能把它放进依赖数组），而具体的
  // 控制面实例在下面才创建（它要 `subagentPanelOpen`）。
  const subagentControlRef = useRef<SubagentControlHandle | null>(null);

  const {
    data, loading, error, messages, entryIds, streamState,
    agentRunning, modelNames, modelList, modelThinkingLevels, modelThinkingLevelMaps, toolPreset, memoryTools, thinkingLevel, slashCommands,
    retryInfo, queuedMessages, contextUsage, forkingEntryId,
    isCompacting, compactError, compactInfo, displayModel: displayModelValue, sessionStats,
    agentPhase, agentError, agentErrorDetail, agentErrorHint,
    modelError, modelScopeWarnings, modelActionError, modelActionNotice,
    reloadModels, dismissModelActionError, setModelAsDefault, rememberThinkingLevel,
    extensionStatuses, extensionWidgets, extensionSubagentSnapshot, extensionDialog, extensionNotices,
    bashLive, bashRunning,
    respondToExtensionUi, dismissExtensionNotice,
    isNew,
    loadMoreMessages, hasMoreMessages, totalMessages, loadedMessagesCount,
    loadShadowedMessages,
    messagesEndRef, scrollContainerRef,
    lastUserMsgRef,
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handleAbortCompaction,
    handleToolPresetChange, handleMemoryToolsChange, handleThinkingLevelChange, handleClearQueue, handleBash,
    runStartedAt,
    forkToNewSession,
  } = useAgentSession({
    chatInputRef,
    session, newSessionCwd, onAgentEnd: handleAgentEndWithNotification, onSessionCreated, onSessionForked,
    modelsRefreshKey, onBranchDataChange,
    subagentControlRef,
  });

  useEffect(() => {
    if (!extensionDialog || !shouldShowBrowserNotification()) return;
    showBrowserNotification({
      title: `${APP_NAME} · action required`,
      body: extensionDialog.title || "An extension needs your input",
      tag: `extension-ui-${extensionDialog.id}`,
    });
  }, [extensionDialog]);

  const ensureNotificationPermission = useCallback(() => {
    void requestNotificationPermission();
  }, []);

  // Map compaction entry id → folded-away message count, so the render loop can
  // attach an "expand" affordance to compaction summary messages.
  const compactionShadowCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of data?.context.compactions ?? []) {
      map.set(c.entryId, c.shadowedCount);
    }
    return map;
  }, [data?.context.compactions]);

  // ── Periodic-fork guard ────────────────────────────────────────────────
  // Long sessions with unbounded history make every model call pay a slow
  // prefill (measured: 400KB history ≈ 7s to first token). When context grows
  // past the thresholds, suggest / auto-fork a fresh child session carrying a
  // summary handoff, so prefill stays fast.
  const [forkingFresh, setForkingFresh] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const autoForkTriggeredRef = useRef(false);

  const forkConfig = forkSettings ?? { enabled: false, suggestEnabled: true, suggestTokens: 180_000, autoTokens: 400_000, minMessages: 20 };

  useEffect(() => {
    setForkError(null);
    autoForkTriggeredRef.current = false;
  }, [session?.id]);

  const buildHandoff = useCallback((): string => {
    const cwd = data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? null;
    const visible = messages.filter((m) => m.role === "user" || m.role === "assistant");
    const userMsgs = visible.filter((m) => m.role === "user");
    const assistantMsgs = visible.filter((m) => m.role === "assistant");
    const firstUser = userMsgs[0];
    const lastUser = userMsgs[userMsgs.length - 1];
    const lastAssistant = assistantMsgs[assistantMsgs.length - 1];
    const truncate = (text: string, max: number) => {
      const t = text.replace(/\s+/g, " ").trim();
      return t.length > max ? `${t.slice(0, max)}…` : t;
    };
    const parts = [
      "以下是从父会话 fork 出的新会话。工作仍在原项目目录中进行，但本会话只携带精简摘要，完整历史不再重发（避免模型 prefill 变慢）。",
      cwd ? `工作目录: ${cwd}` : "",
      firstUser ? `最初目标: ${truncate(messageTextForHistory(firstUser), 500)}` : "",
      lastUser ? `最近一次请求: ${truncate(messageTextForHistory(lastUser), 500)}` : "",
      lastAssistant ? `最近回复要点: ${truncate(messageTextForHistory(lastAssistant), 900)}` : "",
      `父会话共 ${totalMessages || visible.length} 条消息。若需要更早的细节，请说明是哪个任务，我会让你查看父会话文件或重新提供。`,
    ];
    return parts.filter(Boolean).join("\n\n");
  }, [data?.info?.cwd, session?.cwd, newSessionCwd, messages, totalMessages]);

  const runForkFresh = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (agentRunning || forkingFresh) return { ok: false, error: "Session is busy" };
    setForkingFresh(true);
    setForkError(null);
    try {
      const res = await forkToNewSession(buildHandoff());
      if (!res.ok) setForkError(res.error ?? "Fork failed");
      return res;
    } finally {
      setForkingFresh(false);
    }
  }, [agentRunning, forkingFresh, forkToNewSession, buildHandoff]);

  const contextTokens = contextUsage?.tokens ?? null;
  // One filtered pass over `messages`, shared by the fork guard, the message loop,
  // the minimap refs and prompt history. `messages` keeps its identity across
  // streaming renders, so this no longer re-filters at ~25 renders/s.
  const visibleMessages = useMemo(
    () => messages.filter((m) => m.role === "user" || m.role === "assistant"),
    [messages],
  );
  const forkVisibleCount = visibleMessages.length;
  const showForkSuggestBanner = !isNew && !agentRunning && forkConfig.suggestEnabled !== false
    && contextTokens != null && contextTokens >= forkConfig.suggestTokens
    && forkVisibleCount >= forkConfig.minMessages;

  // Auto-fork once per session when context crosses the hard threshold while idle.
  useEffect(() => {
    if (!forkConfig.enabled || isNew || agentRunning) return;
    const tokens = contextUsage?.tokens;
    if (tokens == null || tokens < forkConfig.autoTokens) return;
    if (forkVisibleCount < forkConfig.minMessages) return;
    if (autoForkTriggeredRef.current) return;
    const sid = session?.id;
    if (!sid) return;
    try {
      if (localStorage.getItem(`annovibe.autoFork.dismiss.${sid}`)) return;
    } catch { /* storage unavailable */ }
    autoForkTriggeredRef.current = true;
    void (async () => {
      const res = await forkToNewSession(buildHandoff());
      if (res.ok) {
        try { localStorage.setItem(`annovibe.autoFork.dismiss.${sid}`, String(Date.now())); } catch { /* ignore */ }
      } else {
        autoForkTriggeredRef.current = false;
        setForkError(res.error ?? "Auto-fork failed");
      }
    })();
  }, [forkConfig.enabled, forkConfig.autoTokens, forkConfig.minMessages, isNew, agentRunning, contextUsage?.tokens, forkVisibleCount, session?.id, forkToNewSession, buildHandoff]);

  // Push session stats up to AppShell for the top bar.
  // Compare scalar fields to avoid loops from new object identity each render.
  const statsKey = sessionStats
    ? `${sessionStats.tokens.input}|${sessionStats.tokens.output}|${sessionStats.tokens.cacheRead}|${sessionStats.tokens.cacheWrite}`
    : null;
  const sessionStatsRef = useRef(sessionStats);
  sessionStatsRef.current = sessionStats;
  useEffect(() => {
    onSessionStatsChange?.(sessionStatsRef.current);
  }, [statsKey, onSessionStatsChange]);
  useEffect(() => () => { onSessionStatsChange?.(null); }, [onSessionStatsChange]);

  // Push context usage up to AppShell as well.
  // `systemPrompt` 也要进 key：上下文面板用它做字符数粗估，只改系统提示（tokens 不变）时
  // 不重新推送会让估算值一直停留在旧的一份。
  const ctxKey = contextUsage
    ? `${contextUsage.percent ?? "null"}|${contextUsage.contextWindow}|${contextUsage.tokens ?? "null"}|${contextUsage.systemPrompt?.length ?? 0}`
    : null;
  const contextUsageRef = useRef(contextUsage);
  contextUsageRef.current = contextUsage;
  useEffect(() => {
    onContextUsageChange?.(contextUsageRef.current);
  }, [ctxKey, onContextUsageChange]);
  useEffect(() => () => { onContextUsageChange?.(null); }, [onContextUsageChange]);

  const onDrop = useCallback((files: File[]) => {
    chatInputRef?.current?.addFiles(files);
  }, [chatInputRef]);

  const handleOpenImage = useCallback((src: string, _title?: string, gallery?: Array<{ src: string; title?: string }>) => {
    const idx = gallery?.findIndex((g) => g.src === src) ?? -1;
    setLightbox({ src, gallery, index: idx >= 0 ? idx : 0 });
  }, []);

  const { isDragOver, handleDragEnter, handleDragOver, handleDragLeave, handleDrop } = useDragDrop(onDrop);
  const [versionStatus, setVersionStatus] = useState<VersionStatus | null>(null);
  const [lightbox, setLightbox] = useState<{ src: string; gallery?: Array<{ src: string; title?: string }>; index?: number } | null>(null);

  useEffect(() => {
    if (!isNew) return;
    let cancelled = false;
    fetch("/api/version")
      .then((res) => res.ok ? res.json() : null)
      .then((data: VersionStatus | null) => {
        if (!cancelled && data?.updateAvailable) setVersionStatus(data);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isNew]);

  const messageRefs = useMessageRefs(visibleMessages.length);
  const toolResultsMap = useMemo(() => {
    const map = new Map<string, ToolResultMessage>();
    for (const msg of messages) {
      if (msg.role === "toolResult") {
        const result = msg as ToolResultMessage;
        map.set(result.toolCallId, result);
      }
    }
    return map;
  }, [messages]);

  const isEmptyNew = isNew && messages.length === 0 && !streamState.isStreaming && !agentRunning;
  const currentProjectCwd = data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? null;
  const currentProjectName = projectNameFromCwd(currentProjectCwd);

  const isMobile = useIsMobile();
  const [subagentPanelOpen, setSubagentPanelOpen] = useState(false);

  // 控制面：抽屉打开时探能力 + 读一次状态/成本，关闭时零请求。事件从 SSE 进来
  // （`useAgentSession` 的 `delegate-subagent` effect 调 `handleEvent`）。
  const subagentControl = useSubagentControl({
    sessionId: data?.sessionId ?? session?.id ?? null,
    open: subagentPanelOpen,
  });
  // 渲染期赋值：`useAgentSession` 已经在上方渲染，本帧之后的事件才走这条 ref
  // （与 `handleAgentEventRef.current = ...` 同一个模式）。
  subagentControlRef.current = subagentControl;
  // The async-status snapshot knows about a workflow's lanes while they run; the
  // transcript copy only learns about them when the tool returns.
  const transcriptSubagentRuns = useMemo(
    () => mergeSnapshotRuns(extractSubagentRuns(messages), extensionSubagentSnapshot),
    [messages, extensionSubagentSnapshot],
  );
  const subagentSummary = useMemo(
    () => summarizeSubagentSnapshot(extensionSubagentSnapshot),
    [extensionSubagentSnapshot],
  );
  const runningSubagentCount = useMemo(
    // `detached` is excluded on purpose: pi-subagents rewrites such a result as
    // `exitCode: -2` and the transcript never learns the outcome, so this row is
    // `running` only for lack of news. `mergeSubagentRuns()` adopts the artifact
    // meta's terminal status for it, and counting it here would keep the 3 s poll
    // alive for ever (measured: a row still polling five days after its meta
    // recorded `exitCode: 0`).
    () => transcriptSubagentRuns.filter((run) => run.status === "running" && run.detached !== true).length,
    [transcriptSubagentRuns],
  );

  // Disk-side facts for the drawer. `enabled` is "the drawer is open", so a
  // closed panel costs zero requests; `runningSubagentCount` drives the 3 s poll.
  // Nothing here creates rows — `mergeSubagentRuns()` only fills empty fields
  // (session size, usage, exit code) and touches `status` in exactly one case: a
  // **detached** row adopts the artifact meta's terminal status (that receipt is
  // the absence of an observation, not one — see `lib/subagent-run.ts`). Every
  // other row keeps the transcript's status.
  const subagentDisk = useSubagentRuns({
    sessionId: data?.sessionId ?? session?.id ?? null,
    enabled: subagentPanelOpen,
    runningCount: runningSubagentCount,
  });
  const subagentRuns = useMemo(
    () => mergeSubagentRuns(transcriptSubagentRuns, subagentDisk.diskRuns),
    [transcriptSubagentRuns, subagentDisk.diskRuns],
  );
  const activeSubagentCount = useMemo(
    () => subagentRuns.filter((run) => run.status === "running").length,
    [subagentRuns],
  );

  const {
    loading: subagentDiskLoading,
    error: subagentDiskError,
    refresh: refreshSubagentRuns,
    detail: subagentDetailRecords,
    detailView: subagentDetailViews,
    detailError: subagentDetailErrors,
    loadDetail: loadSubagentDetail,
    loadEarlier: loadSubagentEarlier,
    loadOutput: loadSubagentOutput,
    closeDetail: closeSubagentDetail,
  } = subagentDisk;
  const subagentStatus = useMemo<SubagentRunsStatus>(
    () => ({ loading: subagentDiskLoading, error: subagentDiskError, onRetry: refreshSubagentRuns }),
    [subagentDiskLoading, subagentDiskError, refreshSubagentRuns],
  );
  const subagentDetail = useMemo<SubagentDetailBundle>(
    () => ({
      detail: subagentDetailRecords,
      detailView: subagentDetailViews,
      detailError: subagentDetailErrors,
      onLoadDetail: loadSubagentDetail,
      onLoadEarlier: loadSubagentEarlier,
      onLoadOutput: loadSubagentOutput,
    }),
    [subagentDetailRecords, subagentDetailViews, subagentDetailErrors, loadSubagentDetail, loadSubagentEarlier, loadSubagentOutput],
  );
  const openSubagentDetail = useCallback((runId: string, childIndex: number) => {
    loadSubagentDetail(runId, childIndex);
  }, [loadSubagentDetail]);

  useEffect(() => {
    if (subagentRuns.length === 0 && subagentPanelOpen) {
      setSubagentPanelOpen(false);
    }
  }, [subagentRuns.length, subagentPanelOpen]);

  useEffect(() => {
    if (isMobile && subagentPanelOpen) {
      setSubagentPanelOpen(false);
    }
  }, [isMobile, subagentPanelOpen]);

  const availableThinkingLevels = displayModelValue
    ? (modelThinkingLevels[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const currentThinkingLevelMap = displayModelValue
    ? (modelThinkingLevelMaps[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const sessionHistoryKey = session?.id ?? newSessionCwd ?? "new-chat";
  const promptHistory = useMemo(
    () => derivePromptHistory(
      visibleMessages.map((m) => ({ role: m.role as string, text: messageTextForHistory(m) })),
    ),
    [visibleMessages],
  );

  // Wrap handleSend to inject file context
  const sendOriginal = handleSend;
  const handleSendWithFileContext = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[], skill?: ComposerSkill) => {
    ensureNotificationPermission();
    // Inject active file context if a file is open and not dismissed
    let finalMessage = message;
    if (effectiveFilePath && message.trim()) {
      finalMessage = `${message}\n\n[Current file: \`${effectiveFilePath}\`]`;
    }
    await sendOriginal(finalMessage, images, documents, skill);
  }, [sendOriginal, effectiveFilePath, ensureNotificationPermission]);



  const chatInputElement = (
    <div>
      <ExtensionNotices notices={extensionNotices} onDismiss={dismissExtensionNotice} />
      <ExtensionStatusBar
        statuses={extensionStatuses}
        widgets={extensionWidgets}
        subagent={subagentSummary}
        onOpenSubagents={subagentRuns.length > 0 ? () => setSubagentPanelOpen(true) : undefined}
      />
    <ChatInput
      ref={chatInputRef}
      onSend={handleSendWithFileContext}
      onAbort={handleAbort}
      onSteer={agentRunning && !bashRunning ? handleSteer : undefined}
      onFollowUp={agentRunning && !bashRunning ? handleFollowUp : undefined}
      onBash={(session?.id || data?.sessionId)
        ? (command, excludeFromContext) => {
            ensureNotificationPermission();
            void handleBash(command, excludeFromContext);
          }
        : undefined}
      bashRunning={bashRunning}
      isStreaming={agentRunning}
      model={displayModelValue}
      modelNames={modelNames}
      modelList={modelList}
      onModelChange={handleModelChange}
      onCompact={session || isNew ? handleCompact : undefined}
      onAbortCompaction={handleAbortCompaction}
      isCompacting={isCompacting}
      compactError={compactError}
      compactInfo={compactInfo}
      toolPreset={toolPreset}
      onToolPresetChange={session || isNew ? handleToolPresetChange : undefined}
      memoryTools={memoryTools}
      onMemoryToolsChange={session || isNew ? handleMemoryToolsChange : undefined}
      thinkingLevel={thinkingLevel}
      onThinkingLevelChange={session || isNew ? handleThinkingLevelChange : undefined}
      availableThinkingLevels={availableThinkingLevels}
      thinkingLevelMap={currentThinkingLevelMap}
      modelError={modelError}
      modelScopeWarnings={modelScopeWarnings}
      onReloadModels={reloadModels}
      modelActionError={modelActionError}
      modelActionNotice={modelActionNotice}
      // 两个持久化动作都写磁盘：未创建的会话（无 sid）里 hook 会报错，
      // 所以只在已有会话时把入口交给菜单（新建会话的工具栏仍然可选模型，只是不落盘）。
      onSetModelAsDefault={session ? setModelAsDefault : undefined}
      onRememberThinking={session ? rememberThinkingLevel : undefined}
      onOpenModelsSettings={onOpenModelsSettings}
      onDismissModelActionError={dismissModelActionError}
      retryInfo={retryInfo}
      cornerBadge={isEmptyNew ? <VersionBadge status={versionStatus} /> : undefined}
      promptHistory={promptHistory}
      sessionHistoryKey={sessionHistoryKey}
      draftKey={sessionHistoryKey}
      slashCommands={slashCommands}
      cwd={data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? undefined}
      activeFilePath={effectiveFilePath}
      onDismissFileContext={() => setFileContextDismissed(true)}
    />
    <ExtensionBelowEditorBar widgets={extensionWidgets} />
    </div>
  );

  // A widget is model-generated script that can run at load with no user gesture.
  // It may put text in the composer; sending stays the user's decision. Auto-send
  // here was a prompt-injection loop that spent money without a click.
  const handleWidgetSendMessage = useCallback((content: string) => {
    chatInputRef?.current?.insertText(content);
  }, [chatInputRef]);

  const handleApplyToFile = useCallback((code: string, language: string, targetFile?: string) => {
    if (agentRunning) return;
    const safeLang = language || "";
    const fence = code.includes("```") ? "````" : "```";
    const codeBlock = `${fence}${safeLang}\n${code}\n${fence}`;
    const fileRef = targetFile ? ` to \`${targetFile}\`` : " to the appropriate file";
    const message = `Please write the following code${fileRef} and then run it to show the result:\n\n${codeBlock}`;
    void handleSend(message);
  }, [agentRunning, handleSend]);

  const handleRunCode = useCallback((code: string, language: string) => {
    if (agentRunning) return;
    const safeLang = language || "";
    const fence = code.includes("```") ? "````" : "```";
    const codeBlock = `${fence}${safeLang}\n${code}\n${fence}`;
    const message = `Please run the following code and show the output:\n\n${codeBlock}`;
    void handleSend(message);
  }, [agentRunning, handleSend]);

  const handleAcceptDiff = useCallback((code: string, filePath: string | null) => {
    if (agentRunning) return;
    const fileRef = filePath ? ` to \`${filePath}\`` : "";
    const fence = code.includes("```") ? "````" : "```";
    const diffBlock = `${fence}diff\n${code}\n${fence}`;
    const message = `Please apply this diff${fileRef}:\n\n${diffBlock}`;
    void handleSend(message);
  }, [agentRunning, handleSend]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-text-muted">
        Loading session...
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center text-red-400">
        {error}
      </div>
    );
  }

  return (
    <SessionMediaProvider sessionId={data?.sessionId ?? session?.id ?? null}>
    <div
      className="relative flex h-full flex-col overflow-hidden"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex animate-[drop-zone-in_0.15s_ease_both] items-center justify-center bg-[rgba(37,99,235,0.06)] backdrop-blur-[1px]">
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {[0, 0.8, 1.6].map((delay) => (
              <div
                key={delay}
                className="absolute h-[720px] w-[720px] rounded-full border-[1.5px] border-solid border-[rgba(37,99,235,0.5)] animate-[drop-ripple_2.4s_ease-out_infinite_backwards]"
                style={{ transformOrigin: "center", animationDelay: `${delay}s` }}
              />
            ))}
          </div>
          <svg
            width="280" height="280" viewBox="0 0 140 140" fill="none" xmlns="http://www.w3.org/2000/svg"
            className="drop-shadow-[0_6px_18px_rgba(37,99,235,0.18)]"
          >
            <rect x="28" y="44" width="84" height="60" rx="8" fill="rgba(37,99,235,0.08)" stroke="rgba(37,99,235,0.50)" strokeWidth="1.8"/>
            <path d="M36 100 L54 72 L68 88 L80 74 L104 100Z" fill="rgba(37,99,235,0.16)" stroke="rgba(37,99,235,0.40)" strokeWidth="1.4" strokeLinejoin="round"/>
            <circle cx="96" cy="58" r="8" fill="rgba(37,99,235,0.22)" stroke="rgba(37,99,235,0.55)" strokeWidth="1.6"/>
            <g stroke="rgba(37,99,235,0.45)" strokeWidth="1.4" strokeLinecap="round">
              <line x1="96" y1="46" x2="96" y2="43"/>
              <line x1="96" y1="70" x2="96" y2="73"/>
              <line x1="84" y1="58" x2="81" y2="58"/>
              <line x1="108" y1="58" x2="111" y2="58"/>
              <line x1="87.5" y1="49.5" x2="85.4" y2="47.4"/>
              <line x1="104.5" y1="66.5" x2="106.6" y2="68.6"/>
              <line x1="104.5" y1="49.5" x2="106.6" y2="47.4"/>
              <line x1="87.5" y1="66.5" x2="85.4" y2="68.6"/>
            </g>
          </svg>
        </div>
      )}

      {isEmptyNew ? (
        <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8">
          <div className="w-full max-w-[820px]">
            <div
              className="mb-3"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                justifyContent: "flex-start",
                gap: 10,
                marginLeft: 16,
                marginRight: 16,
                fontFamily: "var(--font-mono)",
              }}
            >
              {currentProjectName && (
                <div
                  style={{
                    padding: isMobile ? "7px 9px" : "9px 12px",
                    border: "1px solid var(--border)",
                    borderRadius: isMobile ? 9 : 10,
                    background: "var(--bg-panel)",
                    minWidth: 0,
                    display: "flex",
                    alignItems: "flex-start",
                    gap: isMobile ? 8 : 10,
                    boxShadow: "none",
                  }}
                >
                  <div
                    aria-hidden
                    style={{
                      flex: "0 0 auto",
                      width: isMobile ? 18 : 20,
                      height: isMobile ? 18 : 20,
                      borderRadius: 6,
                      marginTop: 1,
                      background: "rgba(37,99,235,0.10)",
                      border: "1px solid rgba(37,99,235,0.20)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "var(--accent)",
                    }}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 7.5 12 4l9 3.5-9 3.5-9-3.5Z" />
                      <path d="M7 10v4.5c0 .8 2.2 2 5 2s5-1.2 5-2V10" />
                    </svg>
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 9, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 2 }}>Current Project</div>
                    <div style={{ fontSize: isMobile ? 12.5 : 14, color: "var(--text)", fontWeight: 700, lineHeight: 1.3, wordBreak: "break-word" }}>{currentProjectName}</div>
                    {currentProjectCwd && (
                      <div title={currentProjectCwd} style={{ fontSize: 10.5, color: "var(--text-dim)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{currentProjectCwd}</div>
                    )}
                  </div>
                </div>
              )}
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, minWidth: 0, flex: 1, lineHeight: 1.4 }}>
                <span style={{ fontSize: 23, color: "var(--text)", fontWeight: 750, letterSpacing: 0 }}>{APP_NAME}</span>
                <span style={{ fontSize: 14, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>
                  <Typewriter phrases={TYPEWRITER_PHRASES} />
                </span>
              </div>
            </div>
            <ProjectTrustBanner cwd={currentProjectCwd} />
            {chatInputElement}
          </div>
        </div>
      ) : (
      <>
      <SubagentControlProvider control={subagentControl}>
      <MessageList
        data={data}
        session={session}
        newSessionCwd={newSessionCwd}
        messages={messages}
        entryIds={entryIds}
        streamState={streamState}
        agentRunning={agentRunning}
        agentPhase={agentPhase}
        agentError={agentError}
        agentErrorHint={agentErrorHint}
        agentErrorDetail={agentErrorDetail}
        isNew={isNew}
        isMobile={isMobile}
        effectiveFilePath={effectiveFilePath}
        modelNames={modelNames}
        toolResultsMap={toolResultsMap}
        compactionShadowCounts={compactionShadowCounts}
        activeSubagentCount={activeSubagentCount}
        subagentRuns={subagentRuns}
        // The tree view needs the raw snapshot: `mergeSnapshotRuns()` flattens it
        // into leaf rows, so containers (workflow / step) survive only here.
        subagentSnapshot={extensionSubagentSnapshot}
        subagentPanelOpen={subagentPanelOpen}
        onToggleSubagentPanel={() => setSubagentPanelOpen((v) => !v)}
        subagentStatus={subagentStatus}
        subagentDetail={subagentDetail}
        onOpenSubagentDetail={openSubagentDetail}
        onCloseSubagentDetail={closeSubagentDetail}
        hasMoreMessages={hasMoreMessages}
        loadMoreMessages={loadMoreMessages}
        totalMessages={totalMessages}
        loadedMessagesCount={loadedMessagesCount}
        loadShadowedMessages={loadShadowedMessages}
        onFork={agentRunning || isNew ? undefined : handleFork}
        forkingEntryId={forkingEntryId}
        onNavigate={agentRunning ? undefined : handleNavigate}
        onEditContent={(content: string) => chatInputRef?.current?.insertIfEmpty(content)}
        onSendMessage={handleWidgetSendMessage}
        onOpenImage={handleOpenImage}
        onApplyToFile={handleApplyToFile}
        onRunCode={handleRunCode}
        onOpenFileAtLine={onOpenFileAtLine}
        onAcceptDiff={handleAcceptDiff}
        showForkSuggestBanner={showForkSuggestBanner}
        forkingFresh={forkingFresh}
        forkError={forkError}
        onForkFresh={() => void runForkFresh()}
        runStartedAt={runStartedAt}
        queuedMessages={queuedMessages}
        onClearQueue={handleClearQueue}
        scrollContainerRef={scrollContainerRef}
        messagesEndRef={messagesEndRef}
        messageRefs={messageRefs}
        lastUserMsgRef={lastUserMsgRef as React.RefObject<HTMLDivElement | null>}
      />
      </SubagentControlProvider>
      <div className="relative">
        {bashLive && (
          <div className="mx-auto w-full max-w-[820px] px-4 pb-2">
            <div style={{ border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden", background: "var(--bg-panel)" }}>
              <div style={{ padding: "6px 10px", borderBottom: "1px solid var(--border)", fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--text)" }}>
                <span style={{ color: "var(--accent)" }}>$</span> {bashLive.command}
              </div>
              <TerminalOutput
                text={bashLive.output || "Running…"}
                maxHeight={260}
                collapsible
                background="var(--bg)"
                textColor="var(--text-muted)"
              />
            </div>
          </div>
        )}
        {chatInputElement}
      </div>
      </>
      )}

      {extensionDialog && (
        <ExtensionDialog request={extensionDialog} onRespond={respondToExtensionUi} />
      )}

      {lightbox && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            background: "rgba(0,0,0,0.85)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "zoom-out",
          }}
          onClick={() => setLightbox(null)}
        >
          {lightbox.gallery && lightbox.gallery.length > 1 && (
            <>
              <button
                style={{
                  position: "absolute",
                  left: 16,
                  top: "50%",
                  transform: "translateY(-50%)",
                  background: "rgba(255,255,255,0.15)",
                  border: "none",
                  borderRadius: 8,
                  color: "#fff",
                  fontSize: 28,
                  width: 44,
                  height: 44,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  zIndex: 101,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  const newIdx = ((lightbox.index ?? 0) - 1 + lightbox.gallery!.length) % lightbox.gallery!.length;
                  setLightbox({ ...lightbox, src: lightbox.gallery![newIdx].src, index: newIdx });
                }}
              >←</button>
              <button
                style={{
                  position: "absolute",
                  right: 16,
                  top: "50%",
                  transform: "translateY(-50%)",
                  background: "rgba(255,255,255,0.15)",
                  border: "none",
                  borderRadius: 8,
                  color: "#fff",
                  fontSize: 28,
                  width: 44,
                  height: 44,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  zIndex: 101,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  const newIdx = ((lightbox.index ?? 0) + 1) % lightbox.gallery!.length;
                  setLightbox({ ...lightbox, src: lightbox.gallery![newIdx].src, index: newIdx });
                }}
              >→</button>
            </>
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightbox.src}
            alt=""
            style={{
              maxWidth: "95vw",
              maxHeight: "95vh",
              objectFit: "contain",
              borderRadius: 8,
              boxShadow: "0 8px 40px rgba(0,0,0,0.5)",
            }}
          />
          <div
            style={{
              position: "absolute",
              bottom: 16,
              left: "50%",
              transform: "translateX(-50%)",
              background: "rgba(0,0,0,0.5)",
              color: "rgba(255,255,255,0.7)",
              borderRadius: 6,
              padding: "4px 12px",
              fontSize: 12,
            }}
          >
            {lightbox.gallery && lightbox.gallery.length > 1
              ? `${(lightbox.index ?? 0) + 1} / ${lightbox.gallery.length}`
              : "Click anywhere to close"}
          </div>
        </div>
      )}
    </div>
    </SessionMediaProvider>
  );
}
