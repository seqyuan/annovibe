"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentMessage, SessionInfo, SessionTreeNode, ToolResultMessage } from "@/lib/types";
import { MessageView } from "./MessageView";
import { ChatInput, type ChatInputHandle, type AttachedImage, type AttachedDocument } from "./ChatInput";
import { ChatMinimap, useMessageRefs } from "./ChatMinimap";
import { SubagentPanel, extractSubagentRuns } from "./SubagentPanel";
import { WorkbenchStatusBar } from "./WorkbenchStatusBar";
import { useAgentSession, type AgentPhase } from "@/hooks/useAgentSession";
import { useAudio } from "@/hooks/useAudio";
import { useDragDrop } from "@/hooks/useDragDrop";
import { APP_NAME } from "@/lib/brand";
import { StreamingStatusBar } from "./StreamingStatusBar";
import { derivePromptHistory } from "@/lib/composer-input-history";
import { SessionMetaPanel, type TaskItem } from "./SessionMetaPanel";
import { sendAgentCommand } from "@/lib/agent-client";
import { mergePresetAndMemoryTools } from "@/lib/tool-presets";
import type { PlanModeSnapshot } from "@/lib/plan-mode";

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
  onSessionStatsChange?: (stats: { tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }; cost?: number } | null) => void;
  onContextUsageChange?: (usage: { percent: number | null; contextWindow: number; tokens: number | null } | null) => void;
  onToolPresetActive?: (isWorkbench: boolean) => void;
  generativeUI?: boolean;
  forkSettings?: {
    enabled: boolean;
    suggestTokens: number;
    autoTokens: number;
    minMessages: number;
  };
  activeFilePath?: string | null;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
}

function planSnapshotToTaskItems(snapshot: PlanModeSnapshot): TaskItem[] {
  const firstIncomplete = snapshot.todos.findIndex((todo) => !todo.completed);
  return snapshot.todos.map((todo, index) => ({
    id: `plan-${todo.step || index + 1}`,
    step: todo.text,
    status: todo.completed
      ? "completed"
      : index === firstIncomplete
        ? "inProgress"
        : "pending",
  }));
}

function advancePlanTasks(tasks: TaskItem[]): TaskItem[] {
  const nextIndex = tasks.findIndex((task) => task.status !== "completed");
  if (nextIndex < 0) return tasks;
  return tasks.map((task, index) => {
    if (index === nextIndex) return { ...task, status: "completed" };
    if (index === nextIndex + 1 && task.status === "pending") return { ...task, status: "inProgress" };
    return task;
  });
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

function phaseLabel(phase: AgentPhase): string {
  if (phase?.kind === "running_tools") {
    const names = phase.tools.map((t) => t.name);
    if (names.length === 0) return "Running tool...";
    if (names.length === 1) return `Running ${names[0]}...`;
    if (names.length <= 3) return `Running ${names.join(", ")}...`;
    return `Running ${names.slice(0, 2).join(", ")} (+${names.length - 2})...`;
  }
  if (phase?.kind === "waiting_model") return "Waiting for model...";
  return "Thinking...";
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

export function ChatWindow({ session, newSessionCwd, onAgentEnd, onSessionCreated, onSessionForked, modelsRefreshKey, chatInputRef, onBranchDataChange, onSessionStatsChange, onContextUsageChange, onToolPresetActive, generativeUI, forkSettings, activeFilePath, onOpenFileAtLine }: Props) {
  // Streaming status tracking
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);

  // Plan mode state
  const [planMode, setPlanMode] = useState(false);
  const [planTasks, setPlanTasks] = useState<TaskItem[]>([]);
  const [planText, setPlanText] = useState("");
  const [planExecuting, setPlanExecuting] = useState(false);
  const planTurnHadToolRef = useRef(false);

  // File context state (P2: active file as chat context)
  const [fileContextDismissed, setFileContextDismissed] = useState(false);
  const effectiveFilePath = activeFilePath && !fileContextDismissed ? activeFilePath : null;

  // Reset dismissal when file changes
  useEffect(() => {
    setFileContextDismissed(false);
  }, [activeFilePath]);

  const handlePlanModeState = useCallback((snapshot: PlanModeSnapshot) => {
    setPlanMode(snapshot.enabled);
    setPlanExecuting(snapshot.executing);
    const tasks = planSnapshotToTaskItems(snapshot);
    if (snapshot.enabled || snapshot.executing || tasks.length > 0) {
      setPlanTasks(tasks);
    } else {
      setPlanTasks([]);
    }
  }, []);

  const {
    data, loading, error, messages, entryIds, streamState,
    agentRunning, modelNames, modelList, modelThinkingLevels, modelThinkingLevelMaps, toolPreset, memoryTools, thinkingLevel,
    retryInfo, contextUsage, forkingEntryId,
    isCompacting, compactError, compactInfo, displayModel: displayModelValue, sessionStats,
    agentPhase, agentError,
    isNew,
    loadMoreMessages, hasMoreMessages, totalMessages, loadedMessagesCount,
    loadShadowedMessages,
    messagesEndRef, scrollContainerRef,
    lastUserMsgRef,
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handleAbortCompaction,
    handleToolPresetChange, handleMemoryToolsChange, handleThinkingLevelChange, handleAgentEventRef,
    forkToNewSession,
  } = useAgentSession({
    session, newSessionCwd, planMode, onAgentEnd, onSessionCreated, onSessionForked,
    modelsRefreshKey, onBranchDataChange, onPlanModeState: handlePlanModeState,
  });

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
  const [forkBannerDismissed, setForkBannerDismissed] = useState(false);
  const [forkingFresh, setForkingFresh] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const autoForkTriggeredRef = useRef(false);

  const forkConfig = forkSettings ?? { enabled: true, suggestTokens: 180_000, autoTokens: 400_000, minMessages: 20 };

  useEffect(() => {
    setForkBannerDismissed(false);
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
  const forkVisibleCount = messages.filter((m) => m.role === "user" || m.role === "assistant").length;
  const showForkSuggestBanner = !isNew && !agentRunning && forkConfig.enabled
    && contextTokens != null && contextTokens >= forkConfig.suggestTokens
    && forkVisibleCount >= forkConfig.minMessages
    && !forkBannerDismissed;
  const contextPercent = contextUsage?.percent != null ? Math.round(contextUsage.percent) : null;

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

  const { soundEnabled, onSoundToggle, playDoneSound } = useAudio();
  const playDoneSoundRef = useRef(playDoneSound);
  playDoneSoundRef.current = playDoneSound;
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  // Set startedAt when agent starts or reconnects to running agent
  useEffect(() => {
    if (agentRunning && !runStartedAt) {
      setRunStartedAt(Date.now());
    }
    if (!agentRunning) {
      setRunStartedAt(null);
    }
  }, [agentRunning, runStartedAt]);
  const origHandler = handleAgentEventRef.current;
  useEffect(() => {
    handleAgentEventRef.current = (event) => {
      if (event.type === "agent_start") {
        setRunStartedAt(Date.now());
        planTurnHadToolRef.current = false;
      }
      if (event.type === "tool_execution_end" && planExecuting) {
        planTurnHadToolRef.current = true;
        setPlanTasks(advancePlanTasks);
      }
      if (event.type === "agent_end" && event.willRetry !== true) {
        setRunStartedAt(null);
        if (planExecuting && !planTurnHadToolRef.current) {
          setPlanTasks(advancePlanTasks);
        }
      }
      if (event.type === "agent_end" && event.willRetry !== true && soundEnabledRef.current) {
        playDoneSoundRef.current();
      }
      origHandler?.(event);
    };
  }, [origHandler, handleAgentEventRef, planExecuting]);

  // Push session stats up to AppShell for the top bar.
  // Compare scalar fields to avoid loops from new object identity each render.
  const statsKey = sessionStats
    ? `${sessionStats.tokens.input}|${sessionStats.tokens.output}|${sessionStats.tokens.cacheRead}|${sessionStats.tokens.cacheWrite}|${sessionStats.cost ?? 0}`
    : null;
  const sessionStatsRef = useRef(sessionStats);
  sessionStatsRef.current = sessionStats;
  useEffect(() => {
    onSessionStatsChange?.(sessionStatsRef.current);
  }, [statsKey, onSessionStatsChange]);
  useEffect(() => () => { onSessionStatsChange?.(null); }, [onSessionStatsChange]);

  // Notify AppShell when workbench tool preset is active / deactivated
  useEffect(() => {
    onToolPresetActive?.(toolPreset === "workbench");
    return () => { onToolPresetActive?.(false); };
  }, [toolPreset, onToolPresetActive]);

  // Push context usage up to AppShell as well.
  const ctxKey = contextUsage
    ? `${contextUsage.percent ?? "null"}|${contextUsage.contextWindow}|${contextUsage.tokens ?? "null"}`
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

  const visibleMessages = messages.filter((m) => m.role === "user" || m.role === "assistant");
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
  const [workbenchStatusDismissed, setWorkbenchStatusDismissed] = useState(false);
  const subagentRuns = extractSubagentRuns(messages);
  const activeSubagentCount = subagentRuns.filter((run) => run.status === "running").length;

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

  useEffect(() => {
    setWorkbenchStatusDismissed(false);
  }, [session?.id]);

  const handleResumeWorkbench = useCallback(() => {
    if (!session?.id || agentRunning) return;
    void (async () => {
      await handleToolPresetChange("workbench");
      const meta = data?.sessionMeta;
      if (meta?.initialSourcePath && meta.initialKernel) {
        const message = [
          "Resume this Workbench session.",
          `Reload only the initial data file \`${meta.initialSourcePath}\` using the ${meta.initialKernel.toUpperCase()} runtime.`,
          "Do not rerun previous analyses or load extra files unless I ask.",
          "Use the chat history only as context for what to do next.",
        ].join(" ");
        await handleSend(message);
      }
    })();
  }, [agentRunning, data?.sessionMeta, handleSend, handleToolPresetChange, session?.id]);

  const availableThinkingLevels = displayModelValue
    ? (modelThinkingLevels[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const currentThinkingLevelMap = displayModelValue
    ? (modelThinkingLevelMaps[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const currentSessionKind = data?.sessionMeta?.sessionKind ?? null;

  const sessionHistoryKey = session?.id ?? newSessionCwd ?? "new-chat";
  const promptHistory = useMemo(
    () => derivePromptHistory(
      visibleMessages.map((m) => ({ role: m.role as string, text: messageTextForHistory(m) })),
    ),
    [visibleMessages],
  );

  const handlePlanModeClick = useCallback(() => {
    const next = !planMode;
    setPlanMode(next);
    const sid = session?.id;
    if (sid) {
      const toolNames = next
        ? ["read", "bash", "grep", "find", "ls"]
        : mergePresetAndMemoryTools(toolPreset, memoryTools);
      sendAgentCommand(sid, { type: "set_tools", toolNames, planMode: next }).catch(() => {});
    }
    if (next) setPlanExecuting(false);
  }, [memoryTools, planMode, session?.id, toolPreset]);

  // Wrap handleSend to intercept /plan commands and inject file context
  const sendOriginal = handleSend;
  const handleSendWithGoal = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => {
    if (message.trim() === "/plan" || message.trim().startsWith("/plan ")) {
      handlePlanModeClick();
      return;
    }
    // Inject active file context if a file is open and not dismissed
    let finalMessage = message;
    if (effectiveFilePath && message.trim()) {
      finalMessage = `${message}\n\n[Current file: \`${effectiveFilePath}\`]`;
    }
    await sendOriginal(finalMessage, images, documents);
  }, [handlePlanModeClick, sendOriginal, effectiveFilePath]);



  const chatInputElement = (
    <ChatInput
      ref={chatInputRef}
      onSend={handleSendWithGoal}
      onAbort={handleAbort}
      onSteer={agentRunning ? handleSteer : undefined}
      onFollowUp={agentRunning ? handleFollowUp : undefined}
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
      sessionKind={currentSessionKind}
      onToolPresetChange={session || isNew ? handleToolPresetChange : undefined}
      memoryTools={memoryTools}
      onMemoryToolsChange={session || isNew ? handleMemoryToolsChange : undefined}
      thinkingLevel={thinkingLevel}
      onThinkingLevelChange={session || isNew ? handleThinkingLevelChange : undefined}
      availableThinkingLevels={availableThinkingLevels}
      thinkingLevelMap={currentThinkingLevelMap}
      retryInfo={retryInfo}
      soundEnabled={soundEnabled}
      onSoundToggle={onSoundToggle}
      cornerBadge={isEmptyNew ? <VersionBadge status={versionStatus} /> : undefined}
      promptHistory={promptHistory}
      sessionHistoryKey={sessionHistoryKey}
      planMode={planMode}
      onPlanModeChange={() => handlePlanModeClick()}
      activeFilePath={effectiveFilePath}
      onDismissFileContext={() => setFileContextDismissed(true)}
    />
  );

  // Plan task extraction from messages
  useEffect(() => {
    if (!planMode) { if (!planExecuting) setPlanTasks([]); return; }
    const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
    if (!lastAssistant || !Array.isArray(lastAssistant.content)) { setPlanTasks([]); setPlanText(""); return; }
    const text = lastAssistant.content
      .filter((b): b is { type: "text"; text: string } => (b as { type?: string }).type === "text")
      .map((b) => (b as { text: string }).text)
      .join("\n");
    if (!text) { setPlanTasks([]); setPlanText(""); return; }
    const items: TaskItem[] = [];
    const pattern = /^\s*(\d+)[.)]\s+\*{0,2}([^*\n]+)/gm;
    for (const m of text.matchAll(pattern)) {
      const cleaned = m[2].trim().replace(/\*{1,2}$/, "").trim().replace(/\s+/g, " ");
      if (cleaned.length > 3) {
        items.push({ id: `task-${items.length}`, step: cleaned.slice(0, 80), status: "pending" as const });
      }
    }
    setPlanText(text);
    setPlanTasks(items);
  }, [messages, planExecuting, planMode]);

  const handleContinuePlanning = useCallback(() => {
    if (agentRunning || planTasks.length === 0) return;
    void handleSend("请继续完善这个计划，补充遗漏的风险、步骤和验证方式。保持编号列表格式。");
  }, [agentRunning, handleSend, planTasks.length]);

  const handleEditPlan = useCallback(() => {
    if (agentRunning || planTasks.length === 0) return;
    const editablePlan = planText || planTasks.map((task, index) => `${index + 1}. ${task.step}`).join("\n");
    chatInputRef?.current?.insertText(`请按以下修改后的计划继续规划：\n\n${editablePlan}`);
  }, [agentRunning, chatInputRef, planTasks, planText]);

  const handleExecutePlan = useCallback(() => {
    const sid = session?.id;
    if (!sid || agentRunning || planTasks.length === 0) return;
    void (async () => {
      const saveRes = await fetch(`/api/sessions/${encodeURIComponent(sid)}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planText, tasks: planTasks }),
      });
      if (!saveRes.ok) throw new Error(`Failed to save plan: HTTP ${saveRes.status}`);
      const toolNames = mergePresetAndMemoryTools(toolPreset, memoryTools);
      await sendAgentCommand(sid, { type: "set_tools", toolNames, planMode: false });
      setPlanMode(false);
      setPlanExecuting(true);
      setPlanTasks((prev) => prev.map((task, index) => ({ ...task, status: index === 0 ? "inProgress" : "pending" })));
      await handleSend(`Execute the approved plan from .annovibe-plan.md. Start with: ${planTasks[0].step}`, undefined, undefined, toolNames);
    })().catch(() => {});
  }, [agentRunning, handleSend, memoryTools, planTasks, planText, session?.id, toolPreset]);

  useEffect(() => {
    if (planExecuting && planTasks.length > 0 && planTasks.every((task) => task.status === "completed")) {
      setPlanExecuting(false);
    }
  }, [planExecuting, planTasks]);

  const handleWidgetSendMessage = useCallback((content: string) => {
    if (agentRunning) {
      chatInputRef?.current?.insertText(content);
    } else {
      void handleSend(content);
    }
  }, [agentRunning, chatInputRef, handleSend]);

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

      {!workbenchStatusDismissed && (
        <WorkbenchStatusBar
          sessionKind={currentSessionKind}
          toolPreset={toolPreset}
          initialSourcePath={data?.sessionMeta?.initialSourcePath ?? null}
          initialKernel={data?.sessionMeta?.initialKernel ?? null}
          isNew={isNew}
          isStreaming={agentRunning}
          onResume={handleResumeWorkbench}
          onDismiss={() => setWorkbenchStatusDismissed(true)}
        />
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
                    background: "linear-gradient(180deg, var(--bg-panel), rgba(127,127,127,0.03))",
                    minWidth: 0,
                    display: "flex",
                    alignItems: "flex-start",
                    gap: isMobile ? 8 : 10,
                    boxShadow: isMobile ? "0 2px 10px rgba(0,0,0,0.04)" : "none",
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
            {chatInputElement}
          </div>
        </div>
      ) : (
      <>
      <div className="relative flex flex-1 overflow-hidden">
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto pt-4 [scrollbar-width:none]">
          <div
            className="mx-auto max-w-[820px] px-4"
            style={isMobile ? { paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 128px)" } : undefined}
          >

            <SessionMetaPanel
              goal={data?.sessionMeta?.goal ?? null}
              planTasks={planTasks}
              isRunning={agentRunning}
              onExecutePlan={planMode && planTasks.length > 0 ? handleExecutePlan : undefined}
              onContinuePlanning={planMode && planTasks.length > 0 ? handleContinuePlanning : undefined}
              onEditPlan={planMode && planTasks.length > 0 ? handleEditPlan : undefined}
            />

            {(() => {
              let lastUserIdx = -1;
              for (let i = messages.length - 1; i >= 0; i--) {
                if (messages[i].role === "user") { lastUserIdx = i; break; }
              }
              let refIdx = 0;
              return (
                <>
                  {hasMoreMessages && messages.length > 0 && (
                    <div style={{ textAlign: "center", padding: "8px 0 4px" }}>
                      <button
                        onClick={() => loadMoreMessages()}
                        style={{
                          padding: "6px 16px",
                          fontSize: 11,
                          color: "var(--accent)",
                          background: "var(--bg-panel)",
                          border: "1px solid var(--border)",
                          borderRadius: 6,
                          cursor: "pointer",
                          transition: "background 0.12s",
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-panel)"; }}
                      >
                        Load {totalMessages - loadedMessagesCount} earlier message{totalMessages - loadedMessagesCount === 1 ? "" : "s"}
                      </button>
                    </div>
                  )}
                  {messages.map((msg, idx) => {
                const prevAssistantEntryId =
                  msg.role === "user" && idx > 0 && messages[idx - 1].role === "assistant"
                    ? entryIds[idx - 1]
                    : undefined;
                const isVisible = msg.role === "user" || msg.role === "assistant";
                const currentRefIdx = isVisible ? refIdx++ : -1;
                let showTimestamp = false;
                if (msg.role === "assistant") {
                  showTimestamp = true;
                  for (let j = idx + 1; j < messages.length; j++) {
                    const r = messages[j].role;
                    if (r === "user") break;
                    if (r === "assistant") { showTimestamp = false; break; }
                  }
                  // Hide on the currently-streaming tail (the streaming bubble owns the live timestamp)
                  if (showTimestamp && streamState.isStreaming && idx === messages.length - 1) {
                    showTimestamp = false;
                  }
                }
                const view = (
                  <MessageView
                    key={idx}
                    message={msg}
                    toolResults={toolResultsMap}
                    modelNames={modelNames}
                    entryId={entryIds[idx]}
                    compactionShadowCount={compactionShadowCounts.get(entryIds[idx] ?? "")}
                    onLoadShadowed={loadShadowedMessages}
                    onFork={agentRunning || isNew || (idx === 0 && msg.role === "user") ? undefined : handleFork}
                    forking={forkingEntryId === entryIds[idx]}
                    onNavigate={agentRunning ? undefined : handleNavigate}
                    prevAssistantEntryId={agentRunning ? undefined : prevAssistantEntryId}
                    onEditContent={(content) => chatInputRef?.current?.insertIfEmpty(content)}
                    onSendMessage={handleWidgetSendMessage}
                    showTimestamp={showTimestamp}
                    prevTimestamp={idx > 0 ? (messages[idx - 1] as AgentMessage & { timestamp?: number }).timestamp : undefined}
                    renderVisualCodeBlocks={!!generativeUI}
                    cwd={data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? undefined}
                    onOpenImage={handleOpenImage}
                    activeFilePath={effectiveFilePath}
                    agentRunning={agentRunning}
                    onApplyToFile={handleApplyToFile}
                    onRunCode={handleRunCode}
                    onOpenFileAtLine={onOpenFileAtLine}
                    onAcceptDiff={handleAcceptDiff}
                  />
                );
                if (!isVisible) return view;
                return (
                  <div key={idx} ref={(el) => {
                    messageRefs.current[currentRefIdx] = el;
                    if (idx === lastUserIdx) { (lastUserMsgRef as { current: HTMLDivElement | null }).current = el; }
                  }} style={{ contentVisibility: "auto", containIntrinsicSize: "auto 100px" }}>
                    {view}
                  </div>
                );
              })}
            </>
          );
            })()}

            {agentRunning && (
              <StreamingStatusBar
                agentPhase={agentPhase}
                startedAt={runStartedAt}
              />
            )}

            {streamState.isStreaming && streamState.streamingMessage && (
              <MessageView message={streamState.streamingMessage as AgentMessage} isStreaming toolResults={toolResultsMap} modelNames={modelNames} onSendMessage={handleWidgetSendMessage} renderVisualCodeBlocks={!!generativeUI} cwd={data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? undefined} activeFilePath={effectiveFilePath} agentRunning={agentRunning} onApplyToFile={handleApplyToFile} onRunCode={handleRunCode} onOpenFileAtLine={onOpenFileAtLine} onAcceptDiff={handleAcceptDiff} />
            )}

            {agentRunning && !streamState.streamingMessage && (
              <div className="py-2 text-[13px] text-text-muted">
                <span className="animate-[pulse_1.5s_infinite]">{phaseLabel(agentPhase)}</span>
              </div>
            )}

            {data?.info?.cwd && data.info.cwdExists === false && (
              <div className="my-3 rounded-[7px] border border-[rgba(248,113,113,0.35)] bg-[rgba(248,113,113,0.07)] px-3 py-2 text-[12px] leading-relaxed text-red-400">
                Project directory no longer exists: <code className="font-mono">{data.info.cwd}</code>
              </div>
            )}

            {agentError && (
              <div className="my-3 rounded-[7px] border border-[rgba(248,113,113,0.35)] bg-[rgba(248,113,113,0.07)] px-3 py-2 text-[12px] leading-relaxed text-red-400">
                {agentError}
              </div>
            )}

            {agentRunning && (
              <div style={{ height: scrollContainerRef.current ? scrollContainerRef.current.clientHeight : "80vh" }} />
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>
        {!isMobile && (
          <ChatMinimap
            messages={messages}
            streamingMessage={streamState.streamingMessage}
            scrollContainer={scrollContainerRef}
            messageRefs={messageRefs}
          />
        )}
        {subagentRuns.length > 0 && (
          <button
            onClick={() => setSubagentPanelOpen((v) => !v)}
            title={subagentPanelOpen ? "Hide subagent runs" : "Show subagent runs"}
            style={{
              position: "absolute",
              right: isMobile ? 8 : (subagentPanelOpen ? 260 : 40),
              top: 8,
              minWidth: 28,
              height: 28,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: activeSubagentCount > 0 || subagentRuns.length > 1 ? "0 8px" : 0,
              background: subagentPanelOpen ? "var(--bg-selected)" : "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              color: subagentPanelOpen ? "var(--accent)" : "var(--text-dim)",
              cursor: "pointer",
              zIndex: 30,
              fontSize: 12,
              transition: "right 0.2s ease, background 0.12s",
            }}
            onMouseEnter={(e) => { if (!subagentPanelOpen) e.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(e) => { if (!subagentPanelOpen) e.currentTarget.style.color = "var(--text-dim)"; }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
            {(activeSubagentCount > 0 || subagentRuns.length > 1) && (
              <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, fontWeight: 700, color: activeSubagentCount > 0 ? "var(--accent)" : "var(--text-dim)" }}>
                {activeSubagentCount > 0 && <span>{activeSubagentCount} active</span>}
                <span>{subagentRuns.length}</span>
              </span>
            )}
          </button>
        )}
        {subagentPanelOpen && subagentRuns.length > 0 && (
          <div
            style={{
              position: "absolute",
              right: isMobile ? 8 : 48,
              top: 4,
              bottom: 4,
              width: isMobile ? "calc(100vw - 16px)" : 250,
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              boxShadow: "-2px 0 12px rgba(0,0,0,0.08)",
              zIndex: 25,
              overflow: "hidden",
            }}
          >
            <div style={{
              padding: "6px 12px",
              fontSize: 11,
              fontWeight: 600,
              color: "var(--text-dim)",
              borderBottom: "1px solid var(--border)",
              background: "var(--bg-panel)",
              textTransform: "uppercase",
              letterSpacing: "0.05em",
            }}>
              Subagents
            </div>
            <SubagentPanel runs={subagentRuns} />
          </div>
        )}
      </div>

      <div className="relative">
        {(showForkSuggestBanner || forkError) && (
          <div style={{
            margin: "0 12px 8px",
            borderRadius: 9,
            border: "1px solid var(--border)",
            background: "var(--bg-panel)",
            padding: "9px 12px",
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <circle cx="12" cy="12" r="10" />
              <path d="M12 8v4" /><path d="M12 16h.01" />
            </svg>
            {forkError ? (
              <span style={{ flex: 1, fontSize: 12.5, color: "#f87171", lineHeight: 1.5 }}>{forkError}</span>
            ) : (
              <>
                <span style={{ flex: 1, fontSize: 12.5, color: "var(--text)", lineHeight: 1.5 }}>
                  上下文已使用 {contextTokens?.toLocaleString() ?? "?"} tokens{contextPercent != null ? `（${contextPercent}%）` : ""}。
                  建议 fork 新会话，避免每次提问都等待模型 prefill 变慢。
                </span>
                <button
                  onClick={() => void runForkFresh()}
                  disabled={forkingFresh}
                  style={{
                    background: "var(--accent)",
                    color: "#fff",
                    border: "none",
                    borderRadius: 6,
                    padding: "5px 12px",
                    fontSize: 12.5,
                    fontWeight: 500,
                    cursor: forkingFresh ? "wait" : "pointer",
                    opacity: forkingFresh ? 0.6 : 1,
                  }}
                >
                  {forkingFresh ? "Forking…" : "Fork 新会话"}
                </button>
                <button
                  onClick={() => setForkBannerDismissed(true)}
                  style={{
                    background: "transparent",
                    color: "var(--text-dim)",
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    padding: "5px 10px",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  稍后
                </button>
              </>
            )}
          </div>
        )}
        {chatInputElement}
      </div>
      </>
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
  );
}
