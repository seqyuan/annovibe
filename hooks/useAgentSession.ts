"use client";

import { useState, useCallback, useRef, useEffect, useMemo, useReducer } from "react";
import type {
  AgentMessage,
  CompactionShadowMeta,
  ExtensionStatusItem,
  ExtensionWidgetItem,
  SessionInfo,
  SessionTreeNode,
  SessionUsageWire,
  SlashCommandInfo,
} from "@/lib/types";
import {
  agentPhaseFromRuntimeState,
  type AgentPhase,
  type AgentRuntimeState,
} from "@/lib/agent-runtime-phase";
import { normalizeToolCalls } from "@/lib/normalize";
import { stripPromptSkillPrefix, type ComposerSkill } from "@/lib/composer-skills";
import { classifyProviderError } from "@/lib/provider-error";
import {
  INITIAL_STREAMING_STATE,
  streamReducer,
  type ClientAssistantMessageEvent,
  type StreamAction,
} from "@/lib/streaming-message";
import {
  coalesceDeltaEvents,
  flushBeforeAgentEvent,
  flushBeforeStreamAction,
  planDeltaFlush,
} from "@/lib/stream-delta-batcher";
import { getToolExecutionProgress } from "@/lib/tool-execution-progress";
import { reuseMessageIdentity } from "@/lib/message-identity";
import {
  applyCompletionOverlay,
  completionOverlayKey,
  type CompletionOverlayEntry,
} from "@/lib/completion-overlay";
import { AgentCommandError, sendAgentCommand } from "@/lib/agent-client";
import { COMPOSER_THINKING_LEVELS, type ComposerThinkingLevel } from "@/lib/thinking-levels";
import { useExtensionUi } from "@/hooks/useExtensionUi";
import { useBashLive } from "@/hooks/useBashLive";
import { useAgentStream } from "@/hooks/useAgentStream";
import {
  INITIAL_AGENT_EVENT_STATE,
  normalizeQueuedMessages,
  reduceAgentEvent,
  threadAgentEventState,
  type AgentEvent,
  type AgentEventState,
  type QueuedMessages,
  type RetryInfo,
} from "@/lib/agent-event-model";
import {
  drainHeldSubmissions,
  enqueueHeldSubmission,
  heldSubmissionsDraftText,
  shouldHoldCompactionSend,
  type HeldSubmission,
} from "@/lib/compact-held-send";
import { getDraft, setDraft } from "@/lib/draft-store";
import { describeCompactionOutcome } from "@/lib/compaction-outcome";
import { nextRunStartedAt } from "@/lib/run-timer";
import { isSubagentControlEvent, type SubagentControlEventSink } from "@/lib/subagent-control";
import { uploadChatImages, imageContentFromUpload } from "@/lib/image-upload-client";
import { subscribeRunningSessionIds } from "@/lib/running-session-feed";
import {
  applyAgentEvent,
  markStreamReconnect,
  registerStreamErrorCallback,
  clearStreamSnapshot,
  getStreamSnapshot,
} from "@/lib/stream-session-manager";
import {
  getCachedSession,
  setCachedSession,
  prependCachedMessages,
  invalidateCachedSession,
} from "@/lib/session-message-cache";
import { adoptSessionLeaf, decideBranchLeafPinRestore, decideLeafReload, decideSessionLoadMerge, sessionFetchPath } from "@/lib/session-load-url";
import { appendUnseenPageEntries, dropOptimisticUserEntry, fileEntryCount, prependOlderPageEntries, realEntryId, withCompletedAssistantEntry, withOptimisticUserEntry } from "@/lib/session-window";
import {
  getMemoryToolSelectionFromEntries,
  getPresetFromToolEntries,
  MEMORY_TOOL_NAMES,
  mergePresetAndMemoryTools,
  type MemoryToolName,
  type ToolEntry,
  type ToolPreset,
} from "@/lib/tool-presets";
// 能力工具的门禁：`automation_create` 只在 runner 开着时存在（同一个开关，§2.2）。
//
// 注意它的实际效力在**服务端注册**那一侧：`process.env` 在浏览器里是空的（Next 只内联
// `NEXT_PUBLIC_*`），所以这里算出来的几乎总是 `true`。`setActiveToolsByName()` 对未注册的名字
// 是“忽略”，于是多传一个名字无害；反过来（门禁在这里为 false、服务端已注册）才是有害的方向，
// 而那种情况不会发生。
import { automationToolsEnabled } from "@/lib/automation-tool-gate";
import { parsePromptSectionChars, type PromptSectionChars } from "@/lib/prompt-sections";
import { parseContextBudget } from "@/lib/context-budget";

export interface SessionData {
  sessionId: string;
  filePath: string;
  info?: SessionInfo | null;
  sessionMeta?: SessionInfo["sessionMeta"];
  tree: SessionTreeNode[];
  leafId: string | null;
  context: {
    messages: AgentMessage[];
    entryIds: string[];
    thinkingLevel: string;
    model: { provider: string; modelId: string } | null;
    compactions?: CompactionShadowMeta[];
  };
  /** 全量 entry 用量（含摘要），单调不减、不随分页窗口变化。老服务端缺失。 */
  sessionUsage?: SessionUsageWire;
}

import type { ModelEntry } from "@/lib/models-types";

/**
 * 模型条目形状只有一处定义（`lib/models-types.ts`）。
 * `ModelListItem` 是历史名字，保留给存量调用点；新代码直接用 `ModelEntry`。
 */
export type { ModelEntry };
export type ModelListItem = ModelEntry;

export type { AgentPhase } from "@/lib/agent-runtime-phase";

export type { QueuedMessages } from "@/lib/agent-event-model";

interface PendingLocalMessage {
  localId: string;
  sessionId: string;
  leafId: string | null;
  message: AgentMessage;
  createdAt: number;
  kind: "prompt" | "steer" | "follow_up";
  confirmKey: string | null;
  confirmCountAtCreate: number;
}

/** Maximum age before a pending message is discarded as unconfirmed. */
const PENDING_MAX_AGE_MS = 120_000;
const EVENT_STREAM_CONNECT_TIMEOUT_MS = 10_000;
const AGENT_STATE_RECONCILE_MS = 15_000;
const SESSION_LOAD_TIMEOUT_MS = 30_000;
/** How long a live text stream may stay silent before we reload from the file. */
const STREAM_STALL_THRESHOLD_MS = 25_000;
/** Persisted-session convergence retries after a run reports idle. */
const COMPLETION_SYNC_RETRY_DELAYS_MS = [500, 1_500, 3_000] as const;
/**
 * How long Load earlier keeps scroll-to-bottom suppressed after the request
 * settles. The prepend render happens after that, and passive-effect ordering
 * relative to the fetch resolution is not guaranteed.
 */
const SUPPRESS_SCROLL_CLEAR_MS = 500;

/** 「已设为默认模型」一类成功提示的存活时间。 */
const MODEL_ACTION_NOTICE_MS = 2_000;

function sessionLoadAbortReason(message: string, name: "AbortError" | "TimeoutError"): DOMException {
  return new DOMException(message, name);
}

function isExpectedSessionLoadAbort(error: unknown): boolean {
  if (error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return true;
  }
  return error instanceof Error && /aborted without reason|AbortError|Session load (?:timed out|superseded)/i.test(error.message);
}

/** Generate a locally-unique ID. Falls back when crypto.randomUUID is not available (HTTP). */
function generateLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback for non-secure contexts (HTTP) — sufficient for in-session uniqueness
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}-${Math.random().toString(36).slice(2, 11)}`;
}

function buildUserContentConfirmKey(text: string, imageCount: number): string | null {
  if (!text.trim() && imageCount === 0) return null;
  return `text:${text}|images:${imageCount}`;
}

function getUserContentConfirmKey(content: unknown): string | null {
  if (typeof content === "string") {
    return buildUserContentConfirmKey(content, 0);
  }
  if (!Array.isArray(content)) return null;
  const text = content
    .filter((block): block is { type: "text"; text: string } =>
      !!block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string",
    )
    .map((block) => block.text)
    .join("\n");
  const imageCount = content.filter((block) =>
    !!block && typeof block === "object" && (block as { type?: unknown }).type === "image",
  ).length;
  return buildUserContentConfirmKey(text, imageCount);
}

function getUserConfirmKey(message: AgentMessage): string | null {
  if (message.role !== "user") return null;
  return getUserContentConfirmKey((message as { content?: unknown }).content);
}

function buildUserConfirmCounts(messages: AgentMessage[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const message of messages) {
    const key = getUserConfirmKey(message);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function pendingBelongsToContext(pending: PendingLocalMessage, sessionId: string, entryIds: string[]): boolean {
  if (pending.sessionId !== sessionId) return false;
  if (!pending.leafId) return true;
  return entryIds.includes(pending.leafId);
}

function messagesMatch(left: AgentMessage, right: AgentMessage): boolean {
  const leftTimestamp = (left as { timestamp?: unknown }).timestamp;
  const rightTimestamp = (right as { timestamp?: unknown }).timestamp;
  if (typeof leftTimestamp !== "number" || typeof rightTimestamp !== "number" || leftTimestamp !== rightTimestamp) {
    return false;
  }
  if (left.role !== right.role) return false;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

export interface UseAgentSessionOptions {
  session: SessionInfo | null;
  newSessionCwd: string | null;
  onAgentEnd?: () => void;
  onSessionCreated?: (session: SessionInfo) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  /**
   * 子 agent 控制面（`hooks/useSubagentControl.ts`）。通过 **ref** 传而不是函数：
   * `handleAgentEvent` 是零依赖 `useCallback`，任何进依赖数组的回调都会把它重建成
   * 新函数（AGENTS 的 identity-stable 条），而那条重建链还会连带重跑会话 effect。
   * `null` / 未接线时控制面事件直接丢掉（不影响流式）。
   */
  subagentControlRef?: React.RefObject<SubagentControlEventSink | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => void;
  setNewSessionModel?: (model: { provider: string; modelId: string } | null) => void;
  setToolPreset?: (preset: ToolPreset) => void;
  setMemoryTools?: (tools: MemoryToolName[]) => void;
  /**
   * 标题变化的通知（`session_info_changed`：本页改名、另一个标签页改名、自动命名）。
   * `null` = 标题被清掉。
   *
   * 存进 ref 再调用，**不进**依赖数组：`handleAgentEvent` 是零依赖 `useCallback`，
   * 调用方几乎必然传一个内联箭头，列进依赖就会每帧重建并连带重跑会话 effect
   * （AGENTS「Hook callbacks must be identity-stable」）。
   */
  onSessionRenamed?: (name: string | null) => void;
}

export type ThinkingLevelOption = ComposerThinkingLevel;

function isThinkingLevelOption(value: string): value is ThinkingLevelOption {
  return (COMPOSER_THINKING_LEVELS as readonly string[]).includes(value);
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  insertIfEmpty: (content: string) => void;
  setText?: (text: string) => void;
  addImages: (files: File[]) => void;
  addBase64Images?: (images: Array<{ data: string; mimeType: string; compressed?: boolean }>) => void;
  addFiles: (files: File[]) => void;
  /** Prompt recovery: hand the skill chip back to the composer. */
  restoreSkill?: (skill: ComposerSkill) => void;
}

export interface AttachedImage {
  data: string;
  mimeType: string;
  previewUrl: string;
  /** UI-only「已压缩」标记（见 `lib/image-downscale.ts`）；不进发给 `/api/agent` 的 image block。 */
  compressed?: boolean;
}

export interface AttachedDocument {
  data: ArrayBuffer;
  fileName: string;
  mimeType: string;
  size: number;
  extractedText?: string;
  extractionError?: string;
  truncated?: boolean;
}

export function useAgentSession(opts: UseAgentSessionOptions) {
  const {
    session, newSessionCwd, onAgentEnd, onSessionCreated, onSessionForked,
    modelsRefreshKey, onBranchDataChange, chatInputRef, subagentControlRef,
  } = opts;

  const isNew = session === null && newSessionCwd !== null;

  const onSessionRenamedRef = useRef(opts.onSessionRenamed);
  onSessionRenamedRef.current = opts.onSessionRenamed;

  const [data, setData] = useState<SessionData | null>(null);
  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<string | null>(null);
  const [activeLeafId, setActiveLeafId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [entryIds, setEntryIds] = useState<string[]>([]);
  const [totalMessages, setTotalMessages] = useState(0);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadedMessagesCount, setLoadedMessagesCount] = useState(0);
  const [streamState, dispatch] = useReducer(streamReducer, INITIAL_STREAMING_STATE);

  // --- Streaming delta coalescing -----------------------------------------
  // Dispatching one reducer action per SSE delta means ~100 renders/second on a
  // fast model, and each render re-renders the whole history. Deltas are queued
  // for at most DELTA_FLUSH_MS and dispatched as one action.
  // I1/I2 (lib/stream-delta-batcher.ts): the queue is *always* drained before a
  // non-delta event or stream action is applied, so a reload / clear-stream can
  // never run on top of a half-applied batch.
  const pendingDeltasRef = useRef<ClientAssistantMessageEvent[]>([]);
  const deltaFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dropPendingDeltas = useCallback(() => {
    pendingDeltasRef.current = [];
    if (deltaFlushTimerRef.current !== null) {
      clearTimeout(deltaFlushTimerRef.current);
      deltaFlushTimerRef.current = null;
    }
  }, []);

  const flushPendingDeltas = useCallback(() => {
    if (deltaFlushTimerRef.current !== null) {
      clearTimeout(deltaFlushTimerRef.current);
      deltaFlushTimerRef.current = null;
    }
    const pending = pendingDeltasRef.current;
    if (pending.length === 0) return;
    pendingDeltasRef.current = [];
    dispatch({ type: "deltas", events: coalesceDeltaEvents(pending) });
  }, []);

  const enqueueDelta = useCallback((event: ClientAssistantMessageEvent) => {
    pendingDeltasRef.current.push(event);
    const plan = planDeltaFlush({
      pendingCount: pendingDeltasRef.current.length,
      timerArmed: deltaFlushTimerRef.current !== null,
    });
    if (plan.flushNow) {
      flushPendingDeltas();
      return;
    }
    if (plan.armTimer) {
      deltaFlushTimerRef.current = setTimeout(() => {
        deltaFlushTimerRef.current = null;
        flushPendingDeltas();
      }, plan.delayMs);
    }
  }, [flushPendingDeltas]);

  const dispatchStream = useCallback((action: StreamAction) => {
    if (flushBeforeStreamAction(action.type)) flushPendingDeltas();
    dispatch(action);
  }, [flushPendingDeltas]);

  // ChatWindow is keyed by session: on unmount the reducer dies with it and the
  // process-wide stream snapshot already holds every delta, so dropping the
  // queued batch is safe here (and only here).
  useEffect(() => () => dropPendingDeltas(), [dropPendingDeltas]);

  // A hidden tab clamps timers; flush before the first frame the user sees.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") flushPendingDeltas();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [flushPendingDeltas]);
  const [agentRunning, setAgentRunning] = useState(false);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  const [modelList, setModelList] = useState<ModelListItem[]>([]);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [modelThinkingLevelMaps, setModelThinkingLevelMaps] = useState<Record<string, Record<string, string | null>>>({});
  // 模型目录的相关状态单独放：目录失败 / scope 告警 / 切模型失败都不应混进 agentError。
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelScopeWarnings, setModelScopeWarnings] = useState<string[]>([]);
  const [modelActionError, setModelActionError] = useState<string | null>(null);
  // 成功提示（与 modelActionError 对称）：2s 自动消失，不占用 agentError。
  // 存 `{ text, id }` 而不是裸字符串：连续两次「已设为默认模型」时 text 不变，
  // 若以 text 为 effect 依赖，第二次不会重置计时导致提示提前消失（见下方 effect）。
  const [modelActionNoticeState, setModelActionNoticeState] = useState<{ text: string; id: number } | null>(null);
  const modelActionNoticeIdRef = useRef(0);
  const [modelsReloadKey, setModelsReloadKey] = useState(0);
  // 一次性的「下次加载要跳过服务端 60s 缓存」标记（reloadModels 置位、加载 effect 消费后清零）。
  // 用 ref 而不是 state：它只在同一次提交的 effect 里读写，不该单独触发渲染。
  const pendingModelsRefreshRef = useRef(false);
  const [newSessionModel, setNewSessionModelState] = useState<{ provider: string; modelId: string } | null>(null);
  const [toolPreset, setToolPreset] = useState<ToolPreset>("full");
  const [memoryTools, setMemoryTools] = useState<MemoryToolName[]>([...MEMORY_TOOL_NAMES]);
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevelOption>("auto");
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>(null);
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null } | null>(null);
  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [promptSections, setPromptSections] = useState<PromptSectionChars | null>(null);
  const [contextBudget, setContextBudget] = useState<number | null>(null);
  const [modelContextWindow, setModelContextWindow] = useState<number | null>(null);
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);
  const [currentModelOverride, setCurrentModelOverride] = useState<{ provider: string; modelId: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [isCompacting, setIsCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactInfo, setCompactInfo] = useState<string | null>(null);
  // P2a：摘要重试可见（仅 isCompacting 时显示，branchSummary 重试共用事件类型）。
  const [compactRetry, setCompactRetry] = useState<RetryInfo | null>(null);
  // P1：服务端报来的独立手动压缩标志只存 ref（供发送路径同步读），不需要 re-render。
  // P1：独立手动压缩期间被持有的提交（多条排队，绝不覆盖）。
  const [heldSubmissions, setHeldSubmissions] = useState<HeldSubmission[]>([]);
  // P2b：服务端全量 entry 用量（含摘要）。null = 老服务端 / 尚未加载，退回窗口求和。
  const [sessionUsage, setSessionUsage] = useState<SessionUsageWire | null>(null);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(null);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessages>({ steering: [], followUp: [] });
  const [agentError, setAgentError] = useState<string | null>(null);
  // The raw provider payload + remedy live beside the friendly message: the
  // classifier (lib/provider-error.ts) decides the copy, the detail only ever
  // reaches the UI behind a collapsed affordance.
  const [agentErrorDetail, setAgentErrorDetail] = useState<string | null>(null);
  const [agentErrorHint, setAgentErrorHint] = useState<string | null>(null);

  const sessionIdRef = useRef<string | null>(session?.id ?? null);

  // P1 持有状态。refs 供发送路径同步读（state 在两次快速发送之间可能还没更新）。
  const manualCompactInFlightRef = useRef(false);
  const standaloneCompactionRef = useRef(false);
  const heldSubmissionsRef = useRef<HeldSubmission[]>([]);
  // flush 需要 handleSend（定义在后），reconcile / catch 通过 ref 调用，保持身份稳定。
  const flushHeldRef = useRef<() => void>(() => {});

  // SSE lifecycle (connect/replay/reconnect) lives in its own hook; the event
  // sink and reconnect callback are read through refs declared below.
  const agentStream = useAgentStream({
    sessionIdRef,
    onEvent: (event) => handleAgentEventRef.current?.(event),
    onReconnect: (sid) => reconcileAgentStateRef.current?.(sid, "sse_reconnected"),
  });
  const { disconnect: disconnectStream, isActive: isStreamActive } = agentStream;
  const sseReaderRef = agentStream.readerRef;

  // Extension statuses/widgets/dialogs/notices live in their own hook: see
  // hooks/useExtensionUi.ts.
  const {
    statuses: extensionStatuses,
    widgets: extensionWidgets,
    subagentSnapshot: extensionSubagentSnapshot,
    dialog: extensionDialog,
    notices: extensionNotices,
    applyFromState: applyExtensionState,
    handleEvent: handleExtensionEvent,
    respond: respondToExtensionUi,
    dismissNotice: dismissExtensionNotice,
  } = useExtensionUi({
    chatInputRef,
    sessionIdRef,
    onError: setAgentError,
  });

  const agentRunningRef = useRef(false);
  // Synchronous re-entrancy guard for the admission window only: from the top of
  // handleSend until the running state takes over. Cleared on every exit.
  const sendAdmissionRef = useRef(false);
  // Live shell output (`!cmd` / `!!cmd`) lives in its own hook: buffer + 60 ms
  // flush + teardown, with agent-running bookkeeping delegated back here.
  const {
    live: bashLive,
    running: bashRunning,
    isRunning: isBashRunning,
    begin: beginBash,
    finish: finishBash,
    handleEvent: handleBashEvent,
  } = useBashLive({
    onRunningChange: (running, command) => {
      agentRunningRef.current = running;
      setAgentRunning(running);
      setAgentPhase(running
        ? { kind: "running_tools", tools: [{ id: "bash", name: "bash", args: command }] }
        : null);
    },
  });
  const handleAgentEventRef = useRef<((event: AgentEvent) => void) | null>(null);
  const reconcileAgentStateRef = useRef<((sid: string, reason?: string) => void) | null>(null);
  const streamErrorUnregisterRef = useRef<(() => void) | null>(null);
  const initialScrollDoneRef = useRef(false);
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingLocalMessagesRef = useRef<Map<string, PendingLocalMessage>>(new Map());
  const persistedUserConfirmCountsRef = useRef<Map<string, number>>(new Map());
  const liveCompletedEntryIdsRef = useRef<Map<string, Map<string, number>>>(new Map());
  // Complete assistant messages delivered via SSE `message_end`, keyed by
  // `completionOverlayKey`. Lets a file reload prefer the complete SSE version
  // over a momentarily-partial file copy during the grace window.
  const recentCompletedRef = useRef<Map<string, CompletionOverlayEntry>>(new Map());
  const activeLeafIdRef = useRef<string | null>(null);
  /** 用户点选的、还不是“发送成功之后的文件尖”的叶子。null 表示跟随文件尖。 */
  const branchLeafPinRef = useRef<string | null>(null);
  const entryIdsRef = useRef<string[]>([]);
  // Mirrors `messages` so keep-append / Load earlier can compute the next
  // window synchronously. React 19 may defer setState updaters when the fiber
  // already has a pending lane — never read updater side effects afterward.
  const messagesRef = useRef<AgentMessage[]>([]);
  // Tracks session ids created by this component's handleSend — prevents
  // the mount effect from reloading a session we're already streaming.
  const selfCreatedSessionIdRef = useRef<string | null>(null);
  // Monotonically increasing run id — guards against stale SSE events
  // and reconciliation responses from a previous run after a new one started.
  const promptRunIdRef = useRef(0);
  // Suppress scroll-to-bottom while older pages are being prepended.
  const suppressScrollRef = useRef(false);
  // Sole source of truth for the next Load-earlier offset and for replace
  // fetches that must cover the already-loaded window. Kept in sync on
  // replace / prepend / append / loadContext / acceptCompletedMessage.
  const windowMessageCountRef = useRef(0);
  const loadedEarlierRef = useRef(false);
  const remoteRunningObservedRef = useRef(false);
  const lastForcedIdleSyncAtRef = useRef(0);
  const completionSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionLoadRef = useRef<{ sid: string; controller: AbortController } | null>(null);
  // Monotonic request id for `loadContext`. A fast branch switch can resolve
  // out of order; only the newest request may write messages/entryIds.
  const contextLoadSeqRef = useRef(0);
  // Timestamp of the last stream-progress event (message/tool/agent transitions).
  // Heartbeats are excluded so a live-but-silent stream can be detected.
  const lastStreamActivityAtRef = useRef(0);
  // Mirrors streamState.isStreaming so the interval watchdog can read it without
  // re-subscribing to every reducer change.
  const streamIsStreamingRef = useRef(false);

  // Keep activeLeafIdRef in sync so callbacks always read the latest leafId
  useEffect(() => {
    activeLeafIdRef.current = activeLeafId;
  }, [activeLeafId]);

  useEffect(() => {
    streamIsStreamingRef.current = streamState.isStreaming;
  }, [streamState.isStreaming]);

  // The completion overlay is scoped to one active session; drop stale entries
  // when the session changes so it never grows unbounded across sessions.
  useEffect(() => {
    recentCompletedRef.current.clear();
  }, [session?.id]);

  const setNewSessionModel = opts.setNewSessionModel ?? setNewSessionModelState;
  const setToolPresetState = opts.setToolPreset ?? setToolPreset;
  const setMemoryToolsState = opts.setMemoryTools ?? setMemoryTools;

  const currentModel = currentModelOverride ?? data?.context.model ?? pendingModel ?? null;
  const displayModel = isNew ? newSessionModel : currentModel;

  const getPromptToolNames = useCallback(() => (
    mergePresetAndMemoryTools(toolPreset, memoryTools, { automation: automationToolsEnabled() })
  ), [memoryTools, toolPreset]);

  const buildDocumentAppendix = useCallback((documents?: AttachedDocument[]) => {
    if (!documents?.length) return "";
    return documents.map((doc, index) => {
      const header = `Attachment ${index + 1}: ${doc.fileName} (${doc.mimeType || "application/octet-stream"}, ${doc.size} bytes)`;
      if (doc.extractedText) {
        const note = doc.truncated ? "\n[The extracted text was truncated before sending.]" : "";
        return `${header}\n${note}\n${doc.extractedText}`.trim();
      }
      return `${header}\n[Text extraction unavailable: ${doc.extractionError ?? "unsupported file type"}]`;
    }).join("\n\n---\n\n");
  }, []);

  /** Warm up the AgentSession so the SSE route doesn't block on startRpcSession. */
  const prepareAgentSession = useCallback(async (sid: string) => {
    const res = await fetch(`/api/agent/${encodeURIComponent(sid)}/prepare`, { method: "POST" });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(body.error ?? `Failed to prepare session (HTTP ${res.status})`);
    }
  }, []);

  const sessionStats = useMemo(() => {
    // P2b：优先服务端全量 entry 用量（含摘要、含窗口外历史），单调不减、不随分页变化。
    if (sessionUsage) {
      const tokens = {
        input: sessionUsage.input,
        output: sessionUsage.output,
        cacheRead: sessionUsage.cacheRead,
        cacheWrite: sessionUsage.cacheWrite,
      };
      const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
      return total > 0 ? { tokens, summary: sessionUsage.summary ?? null } : null;
    }
    // 老服务端回退：仅 assistant 窗口求和（已知少算摘要 / 窗口外历史）。
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const msg of messages) {
      if (msg.role !== "assistant") continue;
      const u = (msg as import("@/lib/types").AssistantMessage).usage;
      if (!u) continue;
      tokens.input += u.input ?? 0;
      tokens.output += u.output ?? 0;
      tokens.cacheRead += u.cacheRead ?? 0;
      tokens.cacheWrite += u.cacheWrite ?? 0;
    }
    const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    return total > 0 ? { tokens, summary: null } : null;
  }, [messages, sessionUsage]);

  const loadSession = useCallback(async (
    sid: string,
    showLoading = false,
    includeState = false,
    bypassCache = false,
    opts?: { replace?: boolean },
  ) => {
    let ownedLoadController: AbortController | null = null;
    const replace = opts?.replace === true;
    try {
      if (showLoading) setLoading(true);
      const { requestLeafId } = decideLeafReload(branchLeafPinRef.current);

      // Fast path: restore from in-memory cache for non-state loads.
      // This gives instant display when switching back to a recently-viewed session.
      // A pinned leaf only accepts that leaf. Following the file tip only accepts
      // a snapshot explicitly marked followsFileTip; a missing flag is a miss.
      if (!includeState && !replace && !agentRunningRef.current && !bypassCache) {
        const cached = getCachedSession(sid);
        const cacheOk = !!cached && (requestLeafId
          ? cached.leafId === requestLeafId
          : cached.followsFileTip === true);
        if (cached && cacheOk) {
          setTotalMessages(cached.totalMessages);
          setHasMoreMessages(cached.hasMore);
          setLoadedMessagesCount(cached.loadedMessagesCount);
          windowMessageCountRef.current = cached.loadedMessagesCount;
          loadedEarlierRef.current = cached.loadedEarlier === true;
          messagesRef.current = cached.messages;
          setMessages(cached.messages);
          entryIdsRef.current = cached.entryIds;
          setEntryIds(cached.entryIds);
          activeLeafIdRef.current = cached.leafId;
          setActiveLeafId(cached.leafId);
          setSessionUsage(cached.sessionUsage ?? null);
          if (showLoading) setLoading(false);
          return null;
        }
      }

      const cachedForMount = includeState ? getCachedSession(sid) : null;
      const mountWindow = cachedForMount?.loadedMessagesCount
        ?? (windowMessageCountRef.current > 0 ? windowMessageCountRef.current : 50);
      if (includeState && cachedForMount) {
        // Remount paint: show the expanded window while includeState fetches.
        messagesRef.current = cachedForMount.messages;
        setMessages(cachedForMount.messages);
        entryIdsRef.current = cachedForMount.entryIds;
        setEntryIds(cachedForMount.entryIds);
        setLoadedMessagesCount(cachedForMount.loadedMessagesCount);
        windowMessageCountRef.current = cachedForMount.loadedMessagesCount;
        setTotalMessages(cachedForMount.totalMessages);
        setHasMoreMessages(cachedForMount.hasMore);
        loadedEarlierRef.current = cachedForMount.loadedEarlier === true;
      }
      const url = includeState
        ? sessionFetchPath(sid, "mount", mountWindow, requestLeafId)
        : replace
          ? sessionFetchPath(sid, "replace", windowMessageCountRef.current, requestLeafId)
          : sessionFetchPath(sid, "page", 0, requestLeafId);
      // Guard against server hang: abort after 30s so the loading spinner
      // doesn't stay on screen forever when the server is under heavy I/O.
      const activeLoad = sessionLoadRef.current;
      if (activeLoad?.sid === sid && !showLoading) return null;
      activeLoad?.controller.abort(sessionLoadAbortReason("Session load superseded", "AbortError"));

      const controller = new AbortController();
      ownedLoadController = controller;
      sessionLoadRef.current = { sid, controller };
      const timeout = setTimeout(() => {
        controller.abort(sessionLoadAbortReason("Session load timed out after 30 seconds", "TimeoutError"));
      }, SESSION_LOAD_TIMEOUT_MS);
      const res = await fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timeout));
      if (sessionIdRef.current && sessionIdRef.current !== sid) return null;
      if (res.status === 404) {
        if (showLoading) {
          setData(null);
          activeLeafIdRef.current = null;
          setActiveLeafId(null);
          messagesRef.current = [];
          setMessages([]);
          setError(null);
        }
        return null;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json() as SessionData & {
        agentState?: {
          running: boolean;
          state?: AgentRuntimeState & {
            isCompacting?: boolean;
            standaloneCompaction?: boolean;
            contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
            systemPrompt?: string;
            systemPromptSections?: unknown;
            contextBudget?: unknown;
            modelContextWindow?: unknown;
            thinkingLevel?: string;
            queuedMessages?: { steering?: string[]; followUp?: string[] } | null;
            extensionStatuses?: ExtensionStatusItem[];
            extensionWidgets?: ExtensionWidgetItem[];
            isBashRunning?: boolean;
          };
        };
        totalMessages?: number;
        hasMore?: boolean;
      };
      const adopted = adoptSessionLeaf({
        pinnedLeafId: branchLeafPinRef.current,
        responseLeafId: d.leafId,
      });
      branchLeafPinRef.current = adopted.nextPin;
      if (!adopted.replaceMessages) {
        const kept = getCachedSession(sid);
        if (kept) {
          setCachedSession(sid, {
            ...kept,
            branchLeafPin: adopted.nextPin,
            followsFileTip: false,
          });
        }
        return d.agentState ?? null;
      }
      setData(d);
      setSessionUsage(d.sessionUsage ?? null);
      activeLeafIdRef.current = adopted.leafId;
      setActiveLeafId(adopted.leafId);
      // Merge pending local messages that haven't been confirmed in the file yet.
      const fileMessages = d.context.messages;
      const fileConfirmCounts = buildUserConfirmCounts(fileMessages);
      const consumedConfirmCounts = new Map<string, number>();
      const now = Date.now();
      for (const [localId, pending] of pendingLocalMessagesRef.current) {
        if (pending.sessionId !== sid) continue;
        if (now - pending.createdAt > PENDING_MAX_AGE_MS) {
          pendingLocalMessagesRef.current.delete(localId);
          continue;
        }
        if (pending.confirmKey) {
          const persistedCount = fileConfirmCounts.get(pending.confirmKey) ?? 0;
          const consumedCount = consumedConfirmCounts.get(pending.confirmKey) ?? 0;
          if (persistedCount - consumedCount > pending.confirmCountAtCreate) {
            pendingLocalMessagesRef.current.delete(localId);
            consumedConfirmCounts.set(pending.confirmKey, consumedCount + 1);
          }
        }
      }
      persistedUserConfirmCountsRef.current = fileConfirmCounts;
      // The session file is the durable baseline. The separate streamingMessage
      // state continues to render the in-flight assistant response on top of it.
      const fileEntryIds = d.context.entryIds ?? [];
      const pendingForDisplay = [...pendingLocalMessagesRef.current.values()]
        .filter((p) => pendingBelongsToContext(p, sid, fileEntryIds))
        .map((p) => p.message);
      const finalMessages = pendingForDisplay.length > 0 ? [...fileMessages, ...pendingForDisplay] : fileMessages;
      const finalEntryIds = fileEntryIds;
      // Completion overlay: prefer a just-SSE-delivered complete assistant
      // message over a momentarily-partial file copy during the grace window.
      const baselineMessages = applyCompletionOverlay(finalMessages, recentCompletedRef.current, Date.now());

      // A message_end event can render a persisted response before a concurrent
      // session read observes that entry. Never replace an already-visible live
      // response with a file baseline that does not contain its entry yet.
      const liveEntries = liveCompletedEntryIdsRef.current.get(sid);
      if (liveEntries) {
        for (const [entryId, observedAt] of liveEntries) {
          if (now - observedAt > PENDING_MAX_AGE_MS) liveEntries.delete(entryId);
        }
        if (liveEntries.size === 0) liveCompletedEntryIdsRef.current.delete(sid);
      }
      const activeLiveEntries = liveEntries?.size ? liveEntries : null;
      const fileEntryIdSet = activeLiveEntries ? new Set(fileEntryIds) : null;
      const missingLiveEntry = !!activeLiveEntries && !!fileEntryIdSet
        && [...activeLiveEntries.keys()].some((entryId) => !fileEntryIdSet.has(entryId));
      if (activeLiveEntries && fileEntryIdSet && !missingLiveEntry) {
        liveCompletedEntryIdsRef.current.delete(sid);
      }

      const mergeMode = decideSessionLoadMerge({
        replace,
        includeState,
        loadedEarlier: loadedEarlierRef.current,
        missingLiveEntry,
      });

      if (mergeMode === "keep-append") {
        // Idle poll / missing-live: keep the expanded window, append unseen
        // newest entryIds from this page. Never shrink back to 50.
        // The page is offset=0 (newest N); its `hasMore` is not "older than the
        // client window". Derive hasMore from window vs total instead.
        const total = d.totalMessages ?? d.context.messages.length;
        setTotalMessages(total);
        const next = appendUnseenPageEntries(
          messagesRef.current,
          entryIdsRef.current,
          baselineMessages,
          finalEntryIds,
        );
        // File entries only — pending composer bubbles are not in the session
        // file, so they must not inflate the next Load-earlier offset.
        const windowCount = fileEntryCount(next.entryIds);
        const clientHasMore = windowCount < total;
        setHasMoreMessages(clientHasMore);
        if (next.appended === 0) {
          // Write from the refs rather than requiring a live cache entry: the
          // forced idle sync invalidates the cache before polling, so a
          // conditional write here would drop an expanded Load-earlier window.
          setCachedSession(sid, {
            sessionId: sid,
            leafId: adopted.leafId,
            branchLeafPin: adopted.nextPin,
            followsFileTip: requestLeafId === null,
            messages: messagesRef.current,
            entryIds: entryIdsRef.current,
            totalMessages: total,
            hasMore: clientHasMore,
            loadedMessagesCount: fileEntryCount(entryIdsRef.current),
            loadedEarlier: loadedEarlierRef.current,
            sessionUsage: d.sessionUsage ?? null,
          });
        } else {
          messagesRef.current = next.messages;
          entryIdsRef.current = next.entryIds;
          windowMessageCountRef.current = windowCount;
          setMessages(next.messages);
          setEntryIds(next.entryIds);
          setLoadedMessagesCount(windowCount);
          setCachedSession(sid, {
            sessionId: sid,
            leafId: adopted.leafId,
            branchLeafPin: adopted.nextPin,
            followsFileTip: requestLeafId === null,
            messages: next.messages,
            entryIds: next.entryIds,
            totalMessages: total,
            hasMore: clientHasMore,
            loadedMessagesCount: windowCount,
            loadedEarlier: loadedEarlierRef.current,
            sessionUsage: d.sessionUsage ?? null,
          });
        }
      } else {
        setTotalMessages(d.totalMessages ?? d.context.messages.length);
        setHasMoreMessages(d.hasMore ?? false);
        // File entry count only — pending bubbles are not in the session file
        // and must not inflate the Load-earlier offset.
        const windowCount = finalEntryIds.length;
        setLoadedMessagesCount(windowCount);
        windowMessageCountRef.current = windowCount;
        const previousEntryIds = entryIdsRef.current;
        const reused = reuseMessageIdentity(
          messagesRef.current,
          previousEntryIds,
          baselineMessages,
          finalEntryIds,
        );
        messagesRef.current = reused;
        entryIdsRef.current = finalEntryIds;
        setMessages(reused);
        setEntryIds(finalEntryIds);
        if (replace && !d.hasMore) {
          // Caught up to the full leaf — no older pages remain.
          loadedEarlierRef.current = false;
        }
        setCachedSession(sid, {
          sessionId: sid,
          leafId: adopted.leafId,
          branchLeafPin: adopted.nextPin,
          followsFileTip: requestLeafId === null,
          messages: reused,
          entryIds: finalEntryIds,
          totalMessages: d.totalMessages ?? d.context.messages.length,
          hasMore: d.hasMore ?? false,
          loadedMessagesCount: windowCount,
          loadedEarlier: loadedEarlierRef.current,
          sessionUsage: d.sessionUsage ?? null,
        });
      }
      setCurrentModelOverride((selected) => {
        if (!selected) return null;
        const loaded = d.context.model;
        return loaded?.provider === selected.provider && loaded.modelId === selected.modelId
          ? null
          : selected;
      });
      setError(null);
      // If no live agent state, fall back to thinking level from session file
      if (!d.agentState?.state?.thinkingLevel && d.context.thinkingLevel && d.context.thinkingLevel !== "off") {
        setThinkingLevel(d.context.thinkingLevel as ThinkingLevelOption);
      }
      return d.agentState ?? null;
    } catch (e) {
      // Session switches, superseded polls, and timeouts are recoverable. A later
      // state reconciliation will retry without replacing the whole chat with an error.
      if (isExpectedSessionLoadAbort(e)) return null;
      setError(String(e));
      return null;
    } finally {
      if (ownedLoadController && sessionLoadRef.current?.controller === ownedLoadController) {
        sessionLoadRef.current = null;
      }
      if (showLoading) setLoading(false);
    }
  }, []);

  const loadMoreLockRef = useRef(false);
  /**
   * Load earlier suppresses scroll-to-bottom until its prepend render lands.
   * The scroll effect only reads the flag; clearing happens on this timer so a
   * concurrent message_end / run-finished render cannot consume it early.
   */
  const scheduleSuppressScrollClear = useCallback(() => {
    setTimeout(() => {
      suppressScrollRef.current = false;
    }, SUPPRESS_SCROLL_CLEAR_MS);
  }, []);
  const loadMoreMessages = useCallback(async () => {
    if (loadMoreLockRef.current) return;
    loadMoreLockRef.current = true;
    const sid = sessionIdRef.current;
    if (!sid) { loadMoreLockRef.current = false; return; }
    const offset = windowMessageCountRef.current;
    suppressScrollRef.current = true;
    try {
      const { requestLeafId } = decideLeafReload(branchLeafPinRef.current);
      const res = await fetch(sessionFetchPath(sid, "page", offset, requestLeafId));
      if (!res.ok) return;
      const d = await res.json() as {
        context: { messages: AgentMessage[]; entryIds: string[] };
        totalMessages?: number;
        hasMore?: boolean;
        leafId?: string | null;
      };
      const adopted = adoptSessionLeaf({
        pinnedLeafId: branchLeafPinRef.current,
        responseLeafId: d.leafId ?? null,
      });
      if (!adopted.replaceMessages) return;
      const olderMessages = d.context.messages;
      const olderEntryIds = d.context.entryIds ?? [];
      const next = prependOlderPageEntries(
        messagesRef.current,
        entryIdsRef.current,
        olderMessages,
        olderEntryIds,
      );
      // File entries only — pending bubbles are not in the file, and this count
      // is the next Load-earlier offset.
      const windowCount = fileEntryCount(next.entryIds);
      messagesRef.current = next.messages;
      entryIdsRef.current = next.entryIds;
      windowMessageCountRef.current = windowCount;
      setMessages(next.messages);
      setEntryIds(next.entryIds);
      setLoadedMessagesCount(windowCount);
      if (next.appended > 0) loadedEarlierRef.current = true;
      prependCachedMessages(sid, olderMessages, olderEntryIds, d.hasMore ?? false, windowCount);
      setHasMoreMessages(d.hasMore ?? false);
      if (d.totalMessages != null) setTotalMessages(d.totalMessages);
    } catch {
      // silently retry on next scroll
    } finally {
      loadMoreLockRef.current = false;
      scheduleSuppressScrollClear();
    }
  }, [scheduleSuppressScrollClear]);

  const loadShadowedMessages = useCallback(async (compactionEntryId: string): Promise<AgentMessage[]> => {
    const sid = sessionIdRef.current;
    if (!sid) return [];
    const leafId = activeLeafIdRef.current;
    const query = leafId ? `?leafId=${encodeURIComponent(leafId)}` : "";
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/shadowed${query}`);
      if (!res.ok) return [];
      const d = await res.json() as { groups?: Array<{ compactionEntryId: string; messages: AgentMessage[] }> };
      const group = d.groups?.find((g) => g.compactionEntryId === compactionEntryId);
      return group?.messages ?? [];
    } catch {
      return [];
    }
  }, []);

  const loadContext = useCallback(async (sid: string, leafId: string | null) => {
    const seq = ++contextLoadSeqRef.current;
    try {
      const url = leafId
        ? `/api/sessions/${encodeURIComponent(sid)}/context?leafId=${encodeURIComponent(leafId)}&deferThinking=1&deferMedia=1`
        : `/api/sessions/${encodeURIComponent(sid)}/context?deferThinking=1&deferMedia=1`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json() as { context: { messages: AgentMessage[]; entryIds: string[] } };
      // A newer branch/leaf switch superseded this request; its result would
      // paint branch A on top of branch B.
      if (contextLoadSeqRef.current !== seq || sessionIdRef.current !== sid) return;
      const fileMessages = d.context.messages;
      const fileEntryIds = d.context.entryIds ?? [];
      const fileConfirmCounts = buildUserConfirmCounts(fileMessages);
      const consumedConfirmCounts = new Map<string, number>();
      const now = Date.now();
      for (const [localId, pending] of pendingLocalMessagesRef.current) {
        if (pending.sessionId !== sid) continue;
        if (now - pending.createdAt > PENDING_MAX_AGE_MS) {
          pendingLocalMessagesRef.current.delete(localId);
          continue;
        }
        if (pending.confirmKey) {
          const persistedCount = fileConfirmCounts.get(pending.confirmKey) ?? 0;
          const consumedCount = consumedConfirmCounts.get(pending.confirmKey) ?? 0;
          if (persistedCount - consumedCount > pending.confirmCountAtCreate) {
            pendingLocalMessagesRef.current.delete(localId);
            consumedConfirmCounts.set(pending.confirmKey, consumedCount + 1);
          }
        }
      }
      persistedUserConfirmCountsRef.current = fileConfirmCounts;
      const pendingForDisplay = [...pendingLocalMessagesRef.current.values()]
        .filter((p) => pendingBelongsToContext(p, sid, fileEntryIds))
        .map((p) => p.message);
      const previousEntryIds = entryIdsRef.current;
      const nextMessages = pendingForDisplay.length > 0 ? [...fileMessages, ...pendingForDisplay] : fileMessages;
      // Pending bubbles have no entryId: they reuse by position when the lengths
      // match, otherwise they are kept as-is (only 1–2 of them).
      const reused = reuseMessageIdentity(messagesRef.current, previousEntryIds, nextMessages, fileEntryIds);
      if (contextLoadSeqRef.current !== seq || sessionIdRef.current !== sid) return;
      messagesRef.current = reused;
      entryIdsRef.current = fileEntryIds;
      setMessages(reused);
      setEntryIds(fileEntryIds);
      // /context is always the full leaf path — reset the 50-row window state
      // so a subsequent Load earlier cannot prepend into an already-complete list.
      // Window/offset counts file entries only (pending bubbles are not in the file).
      const pin = realEntryId(leafId);
      const len = fileEntryIds.length;
      setTotalMessages(len);
      setLoadedMessagesCount(len);
      setHasMoreMessages(false);
      windowMessageCountRef.current = len;
      loadedEarlierRef.current = false;
      setCachedSession(sid, {
        sessionId: sid,
        leafId: pin,
        branchLeafPin: pin,
        followsFileTip: pin === null,
        messages: reused,
        entryIds: fileEntryIds,
        totalMessages: len,
        hasMore: false,
        loadedMessagesCount: len,
        loadedEarlier: false,
        sessionUsage: getCachedSession(sid)?.sessionUsage ?? null,
      });
    } catch (e) {
      console.error("Failed to load context:", e);
    }
  }, []);

  const loadTools = useCallback(async (sid: string) => {
    try {
      const tools = await sendAgentCommand<ToolEntry[]>(sid, { type: "get_tools" });
      // 迟到的响应不能落到另一个会话的 UI 上（与 §35 SkillsConfig 同一个失效响应类）：
      // A→B 切换时 A 的 get_tools 可能比 B 的晚回来，而 `toolPreset` 直接进入下一次
      // prompt 的 toolNames（getPromptToolNames → mergePresetAndMemoryTools），装错的
      // 不是一个下拉框，是**权限集合**。这里与 `reconcileAgentState` 用同一个归属判据。
      if (!tools || sessionIdRef.current !== sid) return;
      setToolPresetState(getPresetFromToolEntries(tools));
      setMemoryToolsState(getMemoryToolSelectionFromEntries(tools));
    } catch (e) {
      console.error("Failed to load tools:", e);
    }
  }, [setMemoryToolsState, setToolPresetState]);

  const loadSlashCommands = useCallback(async (sid: string) => {
    try {
      const result = await sendAgentCommand<{ commands?: SlashCommandInfo[] }>(sid, { type: "get_commands" });
      if (sessionIdRef.current !== sid) return;
      setSlashCommands(Array.isArray(result?.commands) ? result.commands : []);
    } catch {
      // Older/limited sessions may not expose commands; the built-in menu
      // remains usable. A stale failure must not empty the current menu either.
      if (sessionIdRef.current !== sid) return;
      setSlashCommands([]);
    }
  }, []);

  const connectEvents = agentStream.connect;

  const reconcileAgentState = useCallback(async (sid: string, reason = "manual") => {
    void reason;
    if (!sid || sessionIdRef.current !== sid) return;
    const runId = promptRunIdRef.current;
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`);
      const d = await res.json().catch(() => ({})) as {
        running?: boolean;
        state?: AgentRuntimeState & {
          contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
          systemPrompt?: string;
          systemPromptSections?: unknown;
          contextBudget?: unknown;
          modelContextWindow?: unknown;
          isCompacting?: boolean;
          standaloneCompaction?: boolean;
          thinkingLevel?: string;
          queuedMessages?: { steering?: string[]; followUp?: string[] } | null;
          extensionStatuses?: ExtensionStatusItem[];
          extensionWidgets?: ExtensionWidgetItem[];
          isBashRunning?: boolean;
        };
      };
      if (sessionIdRef.current !== sid) return;
      // A slow response can straddle a run boundary — everything in it is stale.
      if (promptRunIdRef.current !== runId) return;

      if (d.state?.standaloneCompaction !== undefined) {
        standaloneCompactionRef.current = d.state.standaloneCompaction;
      }

      if (d.running) {
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase(agentPhaseFromRuntimeState(d.state));
        if (!isStreamActive()) {
          markStreamReconnect(sid);
          connectEvents(sid, { replay: true });
        }
      } else {
        agentRunningRef.current = false;
        disconnectStream();
        clearStreamSnapshot(sid);
        setAgentRunning(false);
        setAgentPhase(null);
        setRetryInfo(null);
        dispatchStream({ type: "end" });
        invalidateCachedSession(sid);
        await loadSession(sid, false, false, true, { replace: true });
        // 别的 tab / 设备发起的压缩落定：running=false 是 flush 触发点（本 tab 没有 POST）。
        standaloneCompactionRef.current = false;
        flushHeldRef.current();
      }

      if (d.state?.contextUsage !== undefined) setContextUsage(d.state.contextUsage ?? null);
      if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
      if (d.state?.systemPromptSections !== undefined) setPromptSections(parsePromptSectionChars(d.state.systemPromptSections));
      if (d.state?.isCompacting !== undefined) setIsCompacting(d.state.isCompacting);
      if (d.state?.thinkingLevel !== undefined) setThinkingLevel((d.state.thinkingLevel as ThinkingLevelOption) ?? "auto");
      if (d.state?.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(d.state.queuedMessages));
      applyExtensionState(d.state);
      if (d.state?.isBashRunning) beginBash("");
    } catch {
      // Keep local state; a later focus/interval/event reconnect will retry.
    }
  }, [connectEvents, loadSession, applyExtensionState, beginBash, disconnectStream, isStreamActive, dispatchStream]);

  useEffect(() => {
    reconcileAgentStateRef.current = reconcileAgentState;
  }, [reconcileAgentState]);

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [agentRunning]);

  // The reducer reads the latest state through this mirror; keeping it in one
  // ref avoids five separate refs and keeps the dispatcher identity-stable.
  const eventStateRef = useRef<AgentEventState>(INITIAL_AGENT_EVENT_STATE);
  eventStateRef.current = {
    runtime: agentRunning ? "running" : "idle",
    phase: agentPhase,
    retry: retryInfo,
    isCompacting,
    compactError,
    compactRetry,
    error: agentError,
    errorDetail: agentErrorDetail,
    errorHint: agentErrorHint,
    queued: queuedMessages,
  };

  /** Apply a reducer patch to the individual state slices. */
  const applyAgentEventPatch = useCallback((patch: Partial<AgentEventState>) => {
    eventStateRef.current = threadAgentEventState(eventStateRef.current, patch);
    if (patch.runtime !== undefined) {
      const running = patch.runtime === "running";
      agentRunningRef.current = running;
      setAgentRunning(running);
    }
    if (patch.phase !== undefined) setAgentPhase(patch.phase);
    if (patch.retry !== undefined) setRetryInfo(patch.retry);
    if (patch.isCompacting !== undefined) setIsCompacting(patch.isCompacting);
    if (patch.compactError !== undefined) setCompactError(patch.compactError);
    if (patch.compactRetry !== undefined) setCompactRetry(patch.compactRetry);
    if (patch.error !== undefined) setAgentError(patch.error);
    if (patch.errorDetail !== undefined) setAgentErrorDetail(patch.errorDetail);
    if (patch.errorHint !== undefined) setAgentErrorHint(patch.errorHint);
    if (patch.queued !== undefined) setQueuedMessages(patch.queued);
  }, []);

  /** `agent_end` final: re-read the session a few times until it settles. */
  const runCompletionSync = useCallback((sid: string) => {
    if (completionSyncTimerRef.current) clearTimeout(completionSyncTimerRef.current);
    const completedRunId = promptRunIdRef.current;
    let retryIndex = 0;
    const syncCompletedSession = async (): Promise<void> => {
      if (sessionIdRef.current !== sid || agentRunningRef.current
          || promptRunIdRef.current !== completedRunId) return;
      invalidateCachedSession(sid);
      await loadSession(sid, false, false, true, { replace: true });
      const delay = COMPLETION_SYNC_RETRY_DELAYS_MS[retryIndex++];
      if (delay === undefined || sessionIdRef.current !== sid
          || agentRunningRef.current || promptRunIdRef.current !== completedRunId) return;
      completionSyncTimerRef.current = setTimeout(() => {
        completionSyncTimerRef.current = null;
        void syncCompletedSession();
      }, delay);
    };
    void syncCompletedSession();
  }, [loadSession]);

  /** Refresh context usage / system prompt / compaction flag after a run. */
  const refreshRuntimeState = useCallback((sid: string) => {
    fetch(`/api/agent/${encodeURIComponent(sid)}`)
      .then((r) => r.json())
      .then((d: { running?: boolean; state?: { contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null; systemPrompt?: string; systemPromptSections?: unknown; contextBudget?: unknown; modelContextWindow?: unknown; isCompacting?: boolean; standaloneCompaction?: boolean } }) => {
        if (d.state?.contextUsage !== undefined) setContextUsage(d.state.contextUsage ?? null);
        if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
        if (d.state?.systemPromptSections !== undefined) setPromptSections(parsePromptSectionChars(d.state.systemPromptSections));
        if (d.state?.isCompacting !== undefined) setIsCompacting(d.state.isCompacting);
        if (d.state?.standaloneCompaction !== undefined) {
          standaloneCompactionRef.current = d.state.standaloneCompaction;
        }
      })
      .catch(() => {});
  }, []);

  /** Drop optimistic messages that never got confirmed by the server. */
  const dropPendingLocalMessages = useCallback((sid: string) => {
    for (const [localId, pending] of pendingLocalMessagesRef.current) {
      if (pending.sessionId === sid && pending.kind === "prompt") {
        pendingLocalMessagesRef.current.delete(localId);
      }
    }
  }, []);

  /**
   * `message_end` is authoritative. Append it idempotently — dropping the event
   * loses the completed message (the "half reply" bug), while duplicates are
   * filtered by entry id and by content identity.
   */
  const acceptCompletedMessage = useCallback((sid: string | null, completed: AgentMessage, entryId: string | null) => {
    // Defense in depth: only assistant messages may be appended without an entry id
    // (legacy raw snapshots). Appending any other id-less row (custom, toolResult)
    // would shift `entryIds[]` away from `messages[]` and mis-target Fork/Continue.
    if (!entryId && completed.role !== "assistant") return;
    if (completed.role === "assistant" && completed.stopReason === "error" && completed.errorMessage?.trim()) {
      const info = classifyProviderError(completed.errorMessage);
      setAgentError(info.message);
      setAgentErrorDetail(info.detail ?? null);
      setAgentErrorHint(info.actionHint ?? null);
    }
    const normalized = normalizeToolCalls(completed);
    const overlayKey = completionOverlayKey(normalized);
    if (overlayKey) {
      recentCompletedRef.current.set(overlayKey, { observedAt: Date.now(), message: normalized });
    }
    if (entryId && entryIdsRef.current.includes(entryId)) return;
    if (sid && entryId) {
      const liveEntries = liveCompletedEntryIdsRef.current.get(sid) ?? new Map<string, number>();
      liveEntries.set(entryId, Date.now());
      liveCompletedEntryIdsRef.current.set(sid, liveEntries);
    }
    if (!messagesRef.current.some((message) => messagesMatch(message, normalized))) {
      const assistantId = entryId && !entryIdsRef.current.includes(entryId) ? entryId : null;
      const next = withCompletedAssistantEntry(
        messagesRef.current,
        entryIdsRef.current,
        normalized,
        assistantId,
      );
      messagesRef.current = next.messages;
      entryIdsRef.current = next.entryIds;
      setMessages(next.messages);
      setEntryIds(next.entryIds);
      const fileCount = fileEntryCount(next.entryIds);
      windowMessageCountRef.current = fileCount;
      setLoadedMessagesCount(fileCount);
    } else if (entryId && !entryIdsRef.current.includes(entryId)) {
      const nextIds = [...entryIdsRef.current, entryId];
      entryIdsRef.current = nextIds;
      const fileCount = fileEntryCount(nextIds);
      windowMessageCountRef.current = fileCount;
      setEntryIds(nextIds);
      setLoadedMessagesCount(fileCount);
    }
  }, []);

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    setRunStartedAt((current) => nextRunStartedAt(
      current,
      { type: event.type, willRetry: event.willRetry },
      Date.now(),
    ));
    const sid = sessionIdRef.current;
    // I1: any non-`message_update` event must be applied on a drained queue.
    if (flushBeforeAgentEvent(event.type)) flushPendingDeltas();
    if (sid) applyAgentEvent(sid, event);
    // 控制面事件（`subagent_activity` / `subagent_child_status`）**不**刷新流式活动
    // 时钟：`jobs-changed` 在子 agent 输出期可达 ~1 次/秒，让它续命就等于关掉 25 s
    // 的流式 stall 自愈（一条真卡死的流会永远等不到兜底重载）。
    if (event.type !== "heartbeat" && !isSubagentControlEvent(event.type)) {
      lastStreamActivityAtRef.current = Date.now();
    }

    const result = reduceAgentEvent(eventStateRef.current, event, {
      sessionId: sid,
      toolProgress: (partialResult) => getToolExecutionProgress(partialResult) ?? undefined,
    });
    applyAgentEventPatch(result.patch);

    switch (result.streamAction?.type) {
      case "start":
        dispatchStream({ type: "start" });
        break;
      case "end":
        dispatchStream({ type: "end" });
        break;
      case "reset":
        dispatchStream({ type: "reset" });
        break;
      case "delta":
        enqueueDelta(result.streamAction.event as ClientAssistantMessageEvent);
        break;
      case "snapshot":
        dispatchStream({ type: "snapshot", message: normalizeToolCalls(result.streamAction.message) });
        break;
    }

    for (const effect of result.effects) {
      switch (effect.type) {
        case "completion-sync":
          runCompletionSync(effect.sessionId);
          break;
        case "refresh-runtime":
          refreshRuntimeState(effect.sessionId);
          break;
        case "reload":
          invalidateCachedSession(effect.sessionId);
          void loadSession(effect.sessionId, false, false, true, { replace: true });
          break;
        case "clear-stream":
          disconnectStream();
          clearStreamSnapshot(effect.sessionId);
          dropPendingLocalMessages(effect.sessionId);
          break;
        case "reconcile":
          void reconcileAgentState(effect.sessionId, effect.reason);
          break;
        case "delegate-extension":
          handleExtensionEvent(effect.event);
          break;
        case "delegate-bash":
          handleBashEvent(effect.event);
          break;
        case "delegate-subagent":
          // 控制面事件只交给面板的 hook：不改运行态、不重载、不碰流式缓冲。
          subagentControlRef?.current?.handleEvent(effect.event);
          break;
        case "session-renamed":
          // 只通知，不重载：`session_info` 不投影出消息（`contextProducingIds()` 按
          // 「产生 ≥1 条消息」过滤），所以 `entryIds` 不会漂、文件也不需要重读。
          // 顶栏与侧栏那一行由 AppShell 更新。
          onSessionRenamedRef.current?.(effect.name);
          break;
        case "completed-message":
          acceptCompletedMessage(effect.sessionId, effect.message, effect.entryId);
          break;
      }
    }

    const runFinished = result.effects.some((effect) => effect.type === "completion-sync" || effect.type === "clear-stream");
    if (runFinished) onAgentEnd?.();
  }, [
    loadSession,
    onAgentEnd,
    reconcileAgentState,
    handleExtensionEvent,
    handleBashEvent,
    disconnectStream,
    applyAgentEventPatch,
    runCompletionSync,
    refreshRuntimeState,
    acceptCompletedMessage,
    dropPendingLocalMessages,
    flushPendingDeltas,
    enqueueDelta,
    dispatchStream,
    // 稳定的 ref 对象（从 props 进来的同一个实例）：列出来只是为了让
    // exhaustive-deps 干净，不会造成重建。
    subagentControlRef,
  ]);
  handleAgentEventRef.current = handleAgentEvent;

  // P1：独立手动压缩期间把提交持有在客户端（零 fetch）。判据只读两个 ref，不读
  // agentRunning（它在手动压缩时会被 feed 翻成 true）。run 内自动压缩两个标志都 false。
  const holdCompactionSubmission = useCallback((
    text: string,
    images?: AttachedImage[],
    documents?: AttachedDocument[],
    skill?: ComposerSkill,
  ): boolean => {
    if (!shouldHoldCompactionSend({
      manualCompactInFlight: manualCompactInFlightRef.current,
      standaloneCompaction: standaloneCompactionRef.current,
    })) return false;
    const submission: HeldSubmission = { id: generateLocalId(), text, images, documents, skill };
    heldSubmissionsRef.current = enqueueHeldSubmission(heldSubmissionsRef.current, submission);
    setHeldSubmissions(heldSubmissionsRef.current);
    return true;
  }, []);

  const handleSend = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[], skill?: ComposerSkill, overrideToolNames?: string[]) => {
    if (!message.trim() && !images?.length && !documents?.length) return;
    // 持有必须在 agentRunning 守卫之前：稳态下 agentRunning 已被 feed 翻成 true。
    if (holdCompactionSubmission(message, images, documents, skill)) return;
    // Refs, not state: `agentRunning` is still false on the second of two rapid
    // calls, and the image upload below awaits before the running state is set —
    // two sends could both pass and create two sessions.
    if (agentRunningRef.current || sendAdmissionRef.current) return;
    sendAdmissionRef.current = true;

    promptRunIdRef.current += 1;

    const docRefs = buildDocumentAppendix(documents);
    const fullMessage = message.trim()
      ? (docRefs ? `${message}\n\nAttached document text:\n\n${docRefs}` : message)
      : (docRefs ? `Attached document text:\n\n${docRefs}` : "");

    // Upload images to project .annovibe-uploads/ so they can be served
    // via /api/files/ for full-resolution viewing in messages.
    let uploadedImages: Awaited<ReturnType<typeof uploadChatImages>> = [];
    const projectCwd = isNew ? newSessionCwd : (session?.cwd ?? data?.info?.cwd);
    if (images?.length && projectCwd) {
      try {
        uploadedImages = await uploadChatImages(projectCwd, images);
      } catch (e) {
        sendAdmissionRef.current = false;
        setAgentError(e instanceof Error ? e.message : String(e));
        return;
      }
    }

    const imageBlocks = uploadedImages.length
      ? uploadedImages.map((up) => imageContentFromUpload(up))
      : images?.map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType, data: img.data } }));
    const userMsg: AgentMessage = {
      role: "user",
      content: imageBlocks?.length
        ? [...(fullMessage.trim() ? [{ type: "text" as const, text: fullMessage }] : []), ...(imageBlocks as NonNullable<typeof imageBlocks>)]
        : fullMessage,
      timestamp: Date.now(),
    };
    const localId = generateLocalId();
    const sid = isNew ? null : session?.id ?? null;
    if (sid) invalidateCachedSession(sid);
    const currentLeafId = realEntryId(activeLeafIdRef.current);
    const confirmKey = getUserContentConfirmKey(userMsg.content);
    pendingLocalMessagesRef.current.set(localId, {
      localId,
      sessionId: sid ?? "__new__",
      leafId: currentLeafId,
      message: userMsg,
      createdAt: Date.now(),
      kind: "prompt",
      confirmKey,
      confirmCountAtCreate: isNew ? 0 : (confirmKey ? (persistedUserConfirmCountsRef.current.get(confirmKey) ?? 0) : 0),
    });
    const aligned = withOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
    messagesRef.current = aligned.messages;
    entryIdsRef.current = aligned.entryIds;
    setMessages(aligned.messages);
    setEntryIds(aligned.entryIds);
    setAgentError(null);
    sendAdmissionRef.current = false;
    agentRunningRef.current = true;
    setAgentRunning(true);
    setAgentPhase({ kind: "waiting_model" });
    dispatchStream({ type: "start" });
    pendingScrollToUserRef.current = true;

    const currentModelInput = modelList.find(
      (m) => m.provider === currentModel?.provider && m.id === currentModel?.modelId,
    )?.input;
    const modelSupportsImages = !currentModelInput || currentModelInput.length === 0 || currentModelInput.includes("image");
    const piImages = modelSupportsImages
      ? images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }))
      : undefined;

    try {
      if (isNew && newSessionCwd) {
        const selectedModel = newSessionModel;
        if (selectedModel) setPendingModel(selectedModel);
        const toolNames = overrideToolNames ?? getPromptToolNames();
        const res = await fetch("/api/agent/new", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cwd: newSessionCwd,
            type: "prompt",
            message: fullMessage,
            toolNames,
            deferPrompt: true,
            ...(piImages?.length ? { images: piImages } : {}),
            ...(selectedModel ? { provider: selectedModel.provider, modelId: selectedModel.modelId } : {}),
            ...(thinkingLevel !== "auto" ? { thinkingLevel } : {}),
          }),
        });
        const result = await res.json().catch(() => ({})) as { sessionId?: string; error?: string };
        if (!res.ok || result.error || !result.sessionId) {
          throw new Error(result.error ?? `HTTP ${res.status}`);
        }
        const realId = result.sessionId;
        sessionIdRef.current = realId;
        // Update pending message with the real session id
        const pendingMsg = pendingLocalMessagesRef.current.get(localId);
        if (pendingMsg) {
          pendingMsg.sessionId = realId;
        }
        streamErrorUnregisterRef.current?.();
        streamErrorUnregisterRef.current = registerStreamErrorCallback(realId, () => {
          if (sessionIdRef.current === realId) {
            setAgentRunning(false);
            setAgentPhase(null);
          }
        });
        selfCreatedSessionIdRef.current = realId;
        await connectEvents(realId, {
          requireConnected: true,
          timeoutMs: EVENT_STREAM_CONNECT_TIMEOUT_MS,
        });
        await sendAgentCommand(realId, {
          type: "prompt",
          message: fullMessage,
          toolNames,
          ...(piImages?.length ? { images: piImages } : {}),
        });
        onSessionCreated?.({
          id: realId,
          path: "",
          cwd: newSessionCwd,
          name: undefined,
          created: new Date().toISOString(),
          modified: new Date().toISOString(),
          messageCount: 1,
          firstMessage: message,
          // A session the user started here is top-level by construction.
          origin: "root",
        });
      } else if (session) {
        const toolNames = overrideToolNames ?? getPromptToolNames();
        // Warm up the session before SSE so the events route doesn't
        // block on startRpcSession.
        await prepareAgentSession(session.id);
        streamErrorUnregisterRef.current?.();
        streamErrorUnregisterRef.current = registerStreamErrorCallback(session.id, () => {
          if (sessionIdRef.current === session.id) {
            setAgentRunning(false);
            setAgentPhase(null);
          }
        });
        await connectEvents(session.id, {
          requireConnected: true,
          timeoutMs: EVENT_STREAM_CONNECT_TIMEOUT_MS,
        });
        await sendAgentCommand(session.id, {
          type: "prompt",
          message: fullMessage,
          toolNames,
          leafId: currentLeafId,
          ...(currentModel ? { provider: currentModel.provider, modelId: currentModel.modelId } : {}),
          ...(thinkingLevel !== "auto" ? { thinkingLevel } : {}),
          ...(piImages?.length ? { images: piImages } : {}),
        });
        branchLeafPinRef.current = null;
        invalidateCachedSession(session.id);
      }
    } catch (e) {
      const failedSid = sessionIdRef.current;
      pendingLocalMessagesRef.current.delete(localId);
      const rolled = dropOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
      messagesRef.current = rolled.messages;
      entryIdsRef.current = rolled.entryIds;
      setMessages(rolled.messages);
      setEntryIds(rolled.entryIds);
      if (e instanceof AgentCommandError && (e.status === 409 || e.code === "SESSION_BUSY")) {
        // 独立手动压缩的 409（竞态窗口里客户端还没拿到 standaloneCompaction）：转入持有，
        // 不是「另一个 tab」。flush 挂 reconcile running=false（本 tab 没有那个 compact POST）。
        if (e.reason === "compacting") {
          standaloneCompactionRef.current = true;
          holdCompactionSubmission(message, images, documents, skill);
          agentRunningRef.current = false;
          setAgentRunning(false);
          setAgentPhase(null);
          dispatchStream({ type: "end" });
          if (failedSid) void reconcileAgentStateRef.current?.(failedSid, "prompt_compacting");
          return;
        }
        setAgentError("This session is already running in another tab. Showing that active run instead.");
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatchStream({ type: "start" });
        if (failedSid) {
          disconnectStream();
          markStreamReconnect(failedSid);
          void connectEvents(failedSid, { replay: true });
          void reconcileAgentStateRef.current?.(failedSid, "prompt_conflict");
        }
        return;
      }
      console.error("Failed to send message:", e);
      // Clean up orphan session when new-session creation succeeded but SSE/prompt failed.
      // The .jsonl file was already created by POST /api/agent/new (deferPrompt=true) —
      // without cleanup it shows as an empty session in the sidebar.
      if (isNew && sessionIdRef.current) {
        const orphanId = sessionIdRef.current;
        sessionIdRef.current = null;
        selfCreatedSessionIdRef.current = null;
        fetch(`/api/sessions/${encodeURIComponent(orphanId)}`, { method: "DELETE" }).catch(() => {});
      }
      // Rejected/failed prompts must not lose the user's text. The optimistic
      // bubble was removed above; put the submission back into the composer.
      // (409/busy returns earlier — another tab owns that run.)
      // The command was expanded into the text on the way out; strip it back off so the
      // retry does not compose `/skill:x\n\n/skill:x`, and give the chip back instead.
      if (chatInputRef?.current && message.trim()) {
        chatInputRef.current.insertIfEmpty(skill ? stripPromptSkillPrefix(message, skill) : message);
      }
      if (chatInputRef?.current && images?.length) {
        chatInputRef.current.addBase64Images?.(
          images.map(({ data, mimeType, compressed }) => ({ data, mimeType, compressed })),
        );
      }
      if (chatInputRef?.current && skill) {
        chatInputRef.current.restoreSkill?.(skill);
      }
      setAgentError(e instanceof Error ? e.message : String(e));
      disconnectStream();
      if (failedSid) clearStreamSnapshot(failedSid);
      agentRunningRef.current = false;
      setAgentRunning(false);
      setAgentPhase(null);
      dispatchStream({ type: "end" });
    }
  }, [isNew, newSessionCwd, newSessionModel, getPromptToolNames, thinkingLevel, session, data?.info?.cwd, connectEvents, onSessionCreated, buildDocumentAppendix, modelList, currentModel, prepareAgentSession, chatInputRef, disconnectStream, dispatchStream, holdCompactionSubmission]);

  const handleAbort = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const abortingBash = isBashRunning();
    agentRunningRef.current = false;
    finishBash();
    setAgentError(null);
    setAgentRunning(false);
    setAgentPhase(null);
    // The stream is closed below, so `compaction_end` / `auto_retry_end` can
    // never arrive and the idle reconciliation skips a session that is already
    // marked idle. Clear the run-scoped state here.
    setIsCompacting(false);
    setRetryInfo(null);
    setQueuedMessages({ steering: [], followUp: [] });
    dispatchStream({ type: "end" });
    disconnectStream();
    clearStreamSnapshot(sid);
    invalidateCachedSession(sid);
    try {
      await sendAgentCommand(sid, { type: abortingBash ? "abort_bash" : "abort" });
      await loadSession(sid, false, false, true, { replace: true });
    } catch (e) {
      console.error("Failed to abort:", e);
      await loadSession(sid, false, false, true, { replace: true });
    } finally {
      if (abortingBash) finishBash();
    }
  }, [finishBash, isBashRunning, loadSession, disconnectStream, dispatchStream]);

  const handleBash = useCallback(async (command: string, excludeFromContext: boolean) => {
    const sid = sessionIdRef.current;
    const trimmed = command.trim();
    if (!sid || !trimmed) return;
    setAgentError(null);
    beginBash(trimmed);
    try {
      await sendAgentCommand(sid, { type: "bash", command: trimmed, excludeFromContext });
    } catch (e) {
      setAgentError(e instanceof Error ? e.message : String(e));
    } finally {
      finishBash();
      invalidateCachedSession(sid);
      await loadSession(sid, false, false, true, { replace: true });
    }
  }, [beginBash, finishBash, loadSession]);

  const handleFork = useCallback(async (entryId: string) => {
    const sid = sessionIdRef.current;
    const target = realEntryId(entryId);
    if (!sid || !target) return;
    setForkingEntryId(target);
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
        type: "fork",
        entryId: target,
      });
      const { cancelled, newSessionId } = result ?? {};
      if (!cancelled && newSessionId) {
        onSessionForked?.(newSessionId);
      }
    } catch (e) {
      console.error("Fork failed:", e);
    } finally {
      setForkingEntryId(null);
    }
  }, [onSessionForked]);

  /**
   * Fork-fresh: create a NEW child session (parentSession header links it in the
   * sidebar tree) carrying a handoff summary as a context note, without copying
   * the full history. The new session's context starts small, so model prefill
   * stays fast. Switches the active tab to the new session.
   */
  const forkToNewSession = useCallback(async (handoffText: string): Promise<{ ok: boolean; error?: string }> => {
    const sid = sessionIdRef.current;
    const cwd = data?.info?.cwd ?? session?.cwd ?? newSessionCwd ?? null;
    if (!sid || !cwd) return { ok: false, error: "No active session to fork" };
    if (agentRunningRef.current) return { ok: false, error: "Agent is still running" };
    try {
      const toolNames = getPromptToolNames();
      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          type: "prompt",
          parentSessionId: sid,
          deferPrompt: true,
          toolNames,
          ...(currentModel ? { provider: currentModel.provider, modelId: currentModel.modelId } : {}),
          ...(thinkingLevel !== "auto" ? { thinkingLevel } : {}),
        }),
      });
      const result = await res.json().catch(() => ({})) as { sessionId?: string; error?: string };
      if (!res.ok || result.error || !result.sessionId) {
        return { ok: false, error: result.error ?? `HTTP ${res.status}` };
      }
      const realId = result.sessionId;
      // Append the handoff as a context note (visible in chat, included in the
      // LLM context on the next prompt, but does NOT trigger an agent turn).
      try {
        await sendAgentCommand(realId, {
          type: "append_message",
          message: handoffText,
          customType: "fork_handoff",
          display: true,
        });
      } catch {
        // Best-effort — the note is not critical to the fork itself.
      }
      onSessionCreated?.({
        id: realId,
        path: "",
        cwd,
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        messageCount: 1,
        firstMessage: handoffText.slice(0, 120),
        parentSessionId: sid,
        // Forked from `sid`, so this is the tree-forming kind: a fork.
        origin: "fork",
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }, [data?.info?.cwd, session?.cwd, newSessionCwd, currentModel, thinkingLevel, getPromptToolNames, onSessionCreated]);

  const handleNavigate = useCallback(async (entryId: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const target = realEntryId(entryId);
    if (!target) return;
    liveCompletedEntryIdsRef.current.delete(sid);
    invalidateCachedSession(sid);
    branchLeafPinRef.current = target;
    activeLeafIdRef.current = target;
    setActiveLeafId(target);
    await loadContext(sid, target);
  }, [loadContext]);

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    const target = realEntryId(leafId);
    branchLeafPinRef.current = target;
    activeLeafIdRef.current = target;
    setActiveLeafId(target);
    const sid = sessionIdRef.current;
    if (!sid) return;
    liveCompletedEntryIdsRef.current.delete(sid);
    invalidateCachedSession(sid);
    await loadContext(sid, target);
  }, [loadContext]);

  const handleModelChange = useCallback(async (provider: string, modelId: string) => {
    if (isNew) {
      setNewSessionModel({ provider, modelId });
      return;
    }
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      setAgentError(null);
      setModelActionError(null);
      const selected = await sendAgentCommand<{ id: string; provider: string; thinkingLevel?: string }>(sid, { type: "set_model", provider, modelId });
      const nextModel = { provider: selected.provider, modelId: selected.id };
      if (selected.thinkingLevel && isThinkingLevelOption(selected.thinkingLevel)) {
        setThinkingLevel(selected.thinkingLevel);
      }
      setCurrentModelOverride(nextModel);
      setData((current) => current ? {
        ...current,
        context: { ...current.context, model: nextModel },
      } : current);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error("Failed to set model:", e);
      // 与 agentError 分开：运行期错误随时会覆盖 agentError，切模型的提示不能被它冲掉。
      // 服务端（422 + expose）已经把 `MODEL_NOT_FOUND` / `NO_MODEL_CREDENTIALS` 翻成可读文案。
      setModelActionError(message);
    }
  }, [isNew, setNewSessionModel]);

  const handleCompact = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid || isCompacting) return;
    // 本 tab 发起的独立手动压缩：同步置位，后续发送在拿到服务端标志前就被持有。
    manualCompactInFlightRef.current = true;
    setIsCompacting(true);
    setCompactError(null);
    setCompactInfo(null);
    try {
      const result = await sendAgentCommand<{ tokensBefore?: number | null; tokensAfter?: number | null; reducedBy?: number | null; cost?: number | null }>(sid, { type: "compact" });
      setCompactInfo(describeCompactionOutcome(result ?? {}));
      await loadSession(sid, true, false, true, { replace: true });
    } catch (e) {
      setCompactError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsCompacting(false);
      // POST 落定（resolve/reject）后 trackBusy finally 已跑完，wrapper 真正空闲。
      // 清两个判据标志再 flush，否则 flush 的 handleSend 会再次被持有。
      manualCompactInFlightRef.current = false;
      standaloneCompactionRef.current = false;
      flushHeldRef.current();
    }
  }, [isCompacting, loadSession]);

  const handleSteer = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    if (holdCompactionSubmission(message, images, documents)) return;
    invalidateCachedSession(sid);
    const docRefs = buildDocumentAppendix(documents);
    const fullMessage = message.trim()
      ? (docRefs ? `${message}\n\nAttached document text:\n\n${docRefs}` : message)
      : (docRefs ? `Attached document text:\n\n${docRefs}` : "");
    const currentModelInput = modelList.find(
      (m) => m.provider === currentModel?.provider && m.id === currentModel?.modelId,
    )?.input;
    const modelSupportsImages = !currentModelInput || currentModelInput.length === 0 || currentModelInput.includes("image");
    const piImages = modelSupportsImages
      ? images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }))
      : undefined;
    const userMsg = { role: "user", content: `[steer] ${fullMessage}`, timestamp: Date.now() } as AgentMessage;
    const localId = generateLocalId();
    const confirmKey = buildUserContentConfirmKey(fullMessage, piImages?.length ?? 0);
    pendingLocalMessagesRef.current.set(localId, {
      localId,
      sessionId: sid,
      leafId: activeLeafIdRef.current,
      message: userMsg,
      createdAt: Date.now(),
      kind: "steer",
      confirmKey,
      confirmCountAtCreate: confirmKey ? (persistedUserConfirmCountsRef.current.get(confirmKey) ?? 0) : 0,
    });
    const aligned = withOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
    messagesRef.current = aligned.messages;
    entryIdsRef.current = aligned.entryIds;
    setMessages(aligned.messages);
    setEntryIds(aligned.entryIds);
    try {
      await sendAgentCommand(sid, {
        type: "steer",
        message: fullMessage,
        ...(piImages?.length ? { images: piImages } : {}),
      });
    } catch (e) {
      pendingLocalMessagesRef.current.delete(localId);
      const rolled = dropOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
      messagesRef.current = rolled.messages;
      entryIdsRef.current = rolled.entryIds;
      setMessages(rolled.messages);
      setEntryIds(rolled.entryIds);
      console.error("Failed to steer:", e);
    }
  }, [buildDocumentAppendix, modelList, currentModel, holdCompactionSubmission]);

  const handleFollowUp = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    if (holdCompactionSubmission(message, images, documents)) return;
    invalidateCachedSession(sid);
    const docRefs = buildDocumentAppendix(documents);
    const fullMessage = message.trim()
      ? (docRefs ? `${message}\n\nAttached document text:\n\n${docRefs}` : message)
      : (docRefs ? `Attached document text:\n\n${docRefs}` : "");
    const currentModelInput = modelList.find(
      (m) => m.provider === currentModel?.provider && m.id === currentModel?.modelId,
    )?.input;
    const modelSupportsImages = !currentModelInput || currentModelInput.length === 0 || currentModelInput.includes("image");
    const piImages = modelSupportsImages
      ? images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }))
      : undefined;
    const userMsg = { role: "user", content: fullMessage, timestamp: Date.now() } as AgentMessage;
    const localId = generateLocalId();
    const confirmKey = buildUserContentConfirmKey(fullMessage, piImages?.length ?? 0);
    pendingLocalMessagesRef.current.set(localId, {
      localId,
      sessionId: sid,
      leafId: activeLeafIdRef.current,
      message: userMsg,
      createdAt: Date.now(),
      kind: "follow_up",
      confirmKey,
      confirmCountAtCreate: confirmKey ? (persistedUserConfirmCountsRef.current.get(confirmKey) ?? 0) : 0,
    });
    const aligned = withOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
    messagesRef.current = aligned.messages;
    entryIdsRef.current = aligned.entryIds;
    setMessages(aligned.messages);
    setEntryIds(aligned.entryIds);
    try {
      await sendAgentCommand(sid, {
        type: "follow_up",
        message: fullMessage,
        ...(piImages?.length ? { images: piImages } : {}),
      });
    } catch (e) {
      pendingLocalMessagesRef.current.delete(localId);
      const rolled = dropOptimisticUserEntry(messagesRef.current, entryIdsRef.current, userMsg, localId);
      messagesRef.current = rolled.messages;
      entryIdsRef.current = rolled.entryIds;
      setMessages(rolled.messages);
      setEntryIds(rolled.entryIds);
      console.error("Failed to follow up:", e);
    }
  }, [buildDocumentAppendix, modelList, currentModel, holdCompactionSubmission]);

  // P1 flush：压缩落定后把持有提交按**正常路径**投递。参数（leafId/model/thinkingLevel/
  // toolNames）由 handleSend 在 flush 时取当前值——不是持有时的快照（写进注释防被「修」）。
  // 幂等：drain 清空队列，多个触发点重复调用不会重复投递。第一条之后若 run 已起，
  // 后续走 steer（与用户连发两条消息的正常行为一致）。
  const flushHeldSubmissions = useCallback(() => {
    const { flush, next } = drainHeldSubmissions(heldSubmissionsRef.current);
    if (flush.length === 0) return;
    heldSubmissionsRef.current = next;
    setHeldSubmissions(next);
    void (async () => {
      for (const submission of flush) {
        const images = submission.images as AttachedImage[] | undefined;
        const documents = submission.documents as AttachedDocument[] | undefined;
        if (agentRunningRef.current) {
          await handleSteer(submission.text, images, documents);
        } else {
          await handleSend(submission.text, images, documents, submission.skill);
        }
      }
    })();
  }, [handleSend, handleSteer]);
  flushHeldRef.current = flushHeldSubmissions;

  // 切 session / 卸载：把仍持有的文本并入该会话的草稿（不自动发送）。与 draft-store
  // 同为内存层——刷新会丢，和普通草稿一致（设计稿据此更正：draft-store 不落盘）。
  useEffect(() => () => {
    const held = heldSubmissionsRef.current;
    const sid = sessionIdRef.current;
    if (held.length === 0 || !sid) return;
    const text = heldSubmissionsDraftText(held);
    heldSubmissionsRef.current = [];
    if (!text) return;
    const existing = getDraft(sid)?.value ?? "";
    setDraft(sid, { value: existing ? `${existing}\n\n${text}` : text });
  }, []);

  const handleAbortCompaction = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "abort_compaction" });
    } catch (e) {
      console.error("Failed to abort compaction:", e);
    }
  }, []);

  const handleThinkingLevelChange = useCallback(async (level: ThinkingLevelOption) => {
    setThinkingLevel(level);
    if (level === "auto") return; // "auto" leaves pi's current setting untouched
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "set_thinking_level", level });
    } catch (e) {
      console.error("Failed to set thinking level:", e);
    }
  }, []);

  /**
   * 会话级上下文预算。服务端只缩不涨并钳制，回来的是**已钳制**的值。
   *
   * 服务端应用它的方式是**重建 wrapper**（`setModel()` 会重置推理强度，就地改
   * 目录对象会污染别的会话），所以这里发完命令要重新拉一次 state —— SSE 会收到
   * `session_detached` 并重连，但 state 的刷新不能等那个往返。
   */
  const handleContextBudgetChange = useCallback(async (budget: number | null) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      const res = await sendAgentCommand(sid, { type: "set_context_budget", budget });
      const applied = parseContextBudget((res as { budget?: unknown } | null)?.budget);
      setContextBudget(applied);
      // 服务端刚把 wrapper 销毁了。**GET 与 ?includeState 都只读活着的 wrapper**，
      // 只有 POST 会经 startRpcSession() 重建并注入克隆模型 —— 所以这里用
      // POST get_state 主动重建并取回真实生效值，不等 SSE 重连的时序。
      const state = await sendAgentCommand<{
        contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
        contextBudget?: unknown;
        modelContextWindow?: unknown;
      }>(sid, { type: "get_state" });
      if (state?.contextUsage !== undefined) setContextUsage(state.contextUsage ?? null);
      setContextBudget(parseContextBudget(state?.contextBudget));
      setModelContextWindow(parseContextBudget(state?.modelContextWindow));
    } catch (e) {
      console.error("Failed to set context budget:", e);
    }
  }, []);

  const handleToolPresetChange = useCallback(async (preset: ToolPreset) => {
    setToolPresetState(preset);
    const toolNames = mergePresetAndMemoryTools(preset, memoryTools, { automation: automationToolsEnabled() });
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "set_tools", toolNames });
    } catch (e) {
      console.error("Failed to set tools:", e);
    }
  }, [memoryTools, setToolPresetState]);

  const handleMemoryToolsChange = useCallback(async (tools: MemoryToolName[]) => {
    setMemoryToolsState(tools);
    const toolNames = mergePresetAndMemoryTools(toolPreset, tools, { automation: automationToolsEnabled() });
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "set_tools", toolNames });
    } catch (e) {
      console.error("Failed to set memory tools:", e);
    }
  }, [setMemoryToolsState, toolPreset]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    messagesEndRef.current?.scrollIntoView({ behavior });
  }, []);

  const scrollUserMsgToTop = useCallback(() => {
    const container = scrollContainerRef.current;
    const el = lastUserMsgRef.current;
    if (!container || !el) return;
    const elAbsTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    container.scrollTo({ top: elAbsTop - 16, behavior: "smooth" });
  }, []);

  // Load session on mount
  useEffect(() => {
    if (!session) setRunStartedAt(null);
    if (session) {
      branchLeafPinRef.current = decideBranchLeafPinRestore({
        sessionChanged: sessionIdRef.current !== session.id,
        currentRefPin: branchLeafPinRef.current,
        cached: getCachedSession(session.id),
      });
      sessionIdRef.current = session.id;

      // Skip full reload for sessions just created by handleSend — the SSE
      // is already active and state is managed by the streaming event flow.
      // Keep runStartedAt: prompt_admitted already started the clock.
      if (session.id === selfCreatedSessionIdRef.current) {
        selfCreatedSessionIdRef.current = null;
        // handleSend established this stream. The session effect now takes
        // ownership so later session switches still close it normally.
        return () => {
          if (completionSyncTimerRef.current) clearTimeout(completionSyncTimerRef.current);
          completionSyncTimerRef.current = null;
          disconnectStream();
          streamErrorUnregisterRef.current?.();
          streamErrorUnregisterRef.current = null;
        };
      }

      setRunStartedAt(null);

      // Restore the running affordance immediately, but load the persisted
      // message baseline before replaying events. This prevents an active
      // session remount from showing only the current assistant turn.
      loadedEarlierRef.current = false;
      windowMessageCountRef.current = 0;
      const existingSnapshot = getStreamSnapshot(session.id);
      if (existingSnapshot?.phase === "active") {
        agentRunningRef.current = true;
        setAgentRunning(true);
        setRunStartedAt((current) => current ?? Date.now());
        setAgentPhase({ kind: "waiting_model" });
        dispatchStream({ type: "start" });
      }

      void (async () => {
        const agentState = await loadSession(session.id, true, true, true);
        if (sessionIdRef.current !== session.id) return;
        await loadTools(session.id);
        // 第二个 await 的归属复检：`loadTools` 是本函数里唯一剩下的窗口，之后再
        // `connectEvents(session.id)` 就会在用户已经切到 B 之后把 A 的 SSE 接回来
        // （cleanup 刚断开，这里又接上，而界面是 B）。
        if (sessionIdRef.current !== session.id) return;
        void loadSlashCommands(session.id);
        if (agentState?.running) {
          // Always reconnect when agent is running. Replay closes the small
          // gap between reading the file and registering the live listener;
          // message_end handling is idempotent against the file baseline.
          agentRunningRef.current = true;
          setAgentRunning(true);
          setRunStartedAt((current) => current ?? Date.now());
          setAgentPhase(agentPhaseFromRuntimeState(agentState.state));
          dispatchStream({ type: "start" });
          connectEvents(session.id, { replay: true });
          streamErrorUnregisterRef.current?.();
          streamErrorUnregisterRef.current = registerStreamErrorCallback(session.id, () => {
            if (sessionIdRef.current === session.id) {
              void reconcileAgentStateRef.current?.(session.id, "stream_watchdog");
            }
          });
        } else if (agentState && existingSnapshot?.phase === "active") {
          // Only clear a restored active snapshot when the server explicitly says
          // the session is idle. A timed-out state load returns null and is retried.
          agentRunningRef.current = false;
          setAgentRunning(false);
          setRunStartedAt(null);
          setAgentPhase(null);
          dispatchStream({ type: "end" });
          clearStreamSnapshot(session.id);
        } else if (!agentState && existingSnapshot?.phase === "active") {
          void reconcileAgentStateRef.current?.(session.id, "mount_state_load_failed");
        }
        if (agentState?.state) {
          if (agentState.state.isCompacting !== undefined) setIsCompacting(agentState.state.isCompacting);
          if (agentState.state.standaloneCompaction !== undefined) {
            standaloneCompactionRef.current = agentState.state.standaloneCompaction;
          }
          if (agentState.state.contextUsage !== undefined) setContextUsage(agentState.state.contextUsage ?? null);
          if (agentState.state.systemPrompt !== undefined) setSystemPrompt(agentState.state.systemPrompt ?? null);
          if (agentState.state.systemPromptSections !== undefined) setPromptSections(parsePromptSectionChars(agentState.state.systemPromptSections));
          if (agentState.state.contextBudget !== undefined) setContextBudget(parseContextBudget(agentState.state.contextBudget));
          if (agentState.state.modelContextWindow !== undefined) setModelContextWindow(parseContextBudget(agentState.state.modelContextWindow));
          if (agentState.state.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(agentState.state.queuedMessages));
          applyExtensionState(agentState.state);
          if (agentState.state.isBashRunning) beginBash("");
          if (agentState.state.thinkingLevel !== undefined) setThinkingLevel((agentState.state.thinkingLevel as ThinkingLevelOption) ?? "auto");
        }
        // Cold wrapper: the includeState route only reports contextUsage/thinking
        // when the in-process rpc session is alive. Refresh via the agent route
        // (which lazily starts it) so context-usage-driven features work on mount.
        if (agentState && !agentRunningRef.current
            && (agentState.state as { contextUsage?: unknown } | undefined)?.contextUsage === undefined) {
          void reconcileAgentStateRef.current?.(session.id, "mount_context_usage");
        }
      })();
    }
    return () => {
      // Promoting a newly-created session changes the session prop. Keep the
      // stream opened by handleSend alive until the next effect owns it.
      if (selfCreatedSessionIdRef.current && sessionIdRef.current === selfCreatedSessionIdRef.current) return;
      if (completionSyncTimerRef.current) clearTimeout(completionSyncTimerRef.current);
      completionSyncTimerRef.current = null;
      sessionLoadRef.current?.controller.abort(sessionLoadAbortReason("Session changed", "AbortError"));
      sessionLoadRef.current = null;
      disconnectStream();
      streamErrorUnregisterRef.current?.();
      streamErrorUnregisterRef.current = null;
    };
  }, [connectEvents, loadSession, loadTools, loadSlashCommands, onBranchDataChange, session, applyExtensionState, beginBash, disconnectStream, dispatchStream]);

  // Keep the per-session stream alive while hidden. Foreground, focus, and
  // network restoration still reconcile runtime state as an additional safety net.
  useEffect(() => {
    const check = () => {
      const sid = sessionIdRef.current;
      if (sid) void reconcileAgentState(sid, "foreground");
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
    };
  }, [reconcileAgentState]);

  // A second tab can start this session after our per-session SSE was closed.
  // Follow the process-wide running feed so this tab reconnects immediately,
  // and force a file refresh when the remotely-started run stops.
  useEffect(() => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    remoteRunningObservedRef.current = false;
    return subscribeRunningSessionIds((runningSessionIds) => {
      const isRunningRemotely = runningSessionIds.includes(sid);
      const wasRunningRemotely = remoteRunningObservedRef.current;
      remoteRunningObservedRef.current = isRunningRemotely;
      if (isRunningRemotely && !agentRunningRef.current) {
        invalidateCachedSession(sid);
        void reconcileAgentState(sid, "running_feed_start");
      } else if (!isRunningRemotely && wasRunningRemotely) {
        invalidateCachedSession(sid);
        if (agentRunningRef.current) void reconcileAgentState(sid, "running_feed_stop");
        else void loadSession(sid, false, false, true, { replace: true });
      }
    });
  }, [loadSession, reconcileAgentState, session?.id]);

  // Ask the runtime directly while active so a missed agent_end converges even
  // when heartbeats arrive. While idle, force a network-backed file check every
  // 30 seconds so CLI/other-device updates cannot remain hidden by the local cache.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const sid = sessionIdRef.current;
      if (!sid) return;
      if (agentRunningRef.current) {
        void reconcileAgentState(sid, "interval");
        // Stream-stall self-heal: if text is streaming but no progress event has
        // arrived for a while, the SSE tail was likely dropped (the "half reply"
        // bug). Reload from the session file, which is the durable authority.
        if (
          streamIsStreamingRef.current
          && Date.now() - lastStreamActivityAtRef.current > STREAM_STALL_THRESHOLD_MS
        ) {
          lastStreamActivityAtRef.current = Date.now();
          invalidateCachedSession(sid);
          void loadSession(sid, false, false, true, { replace: true });
        }
      } else if (Date.now() - lastForcedIdleSyncAtRef.current >= 30_000) {
        lastForcedIdleSyncAtRef.current = Date.now();
        invalidateCachedSession(sid);
        void loadSession(sid, false, false, true);
      } else {
        void loadSession(sid);
      }
    }, AGENT_STATE_RECONCILE_MS);
    return () => window.clearInterval(timer);
  }, [loadSession, reconcileAgentState]);

  useEffect(() => {
    if (!onBranchDataChange) return;
    onBranchDataChange(data?.tree ?? [], activeLeafId, handleLeafChange);
  }, [data?.tree, activeLeafId, handleLeafChange, onBranchDataChange]);

  useEffect(() => {
    if (messages.length === 0) return;
    // Read-only: Load earlier owns this flag and clears it on a timer. Clearing
    // it here would let an unrelated run (message_end / run finished) consume it
    // before the prepend render, scrolling the user to the bottom.
    if (suppressScrollRef.current) return;
    if (pendingScrollToUserRef.current) {
      pendingScrollToUserRef.current = false;
      initialScrollDoneRef.current = true;
      scrollUserMsgToTop();
    } else if (!initialScrollDoneRef.current) {
      initialScrollDoneRef.current = true;
      scrollToBottom("instant");
    } else if (!agentRunningRef.current) {
      scrollToBottom("smooth");
    }
  }, [messages.length, agentRunning, scrollToBottom, scrollUserMsgToTop]);

  // Load model list
  // 抽成 useCallback：`modelsRefreshKey`（服务端配置变更）与 `reloadModels()`（banner 重试）
  // 共同触发，两者都只是 bump 一个 key，不会因为回调身份变化而无限循环。
  // `refresh` 为 true 时带 `?refresh=1`：服务端会先 invalidateModelsCache() 再重算，
  // 否则重试会命中 60s TTL 缓存拿回逐字节相同的 modelError（按钮就成了空转控件）。
  //
  // `cwd`：服务端用它解析项目 settings（默认模型 / enabledModels / 项目信任）。只把**字符串**
  // 放进依赖 —— `data` 对象每次加载都会换身份，拿它做依赖会让这个 callback 每轮新建、
  // effect 反复重拉（AGENTS.md「Hook callbacks must be identity-stable」）。
  const modelsCwd = data?.info?.cwd ?? newSessionCwd ?? null;
  // 请求序号：切会话时 cwd 会先看到旧值、再看到新值，两次请求的响应可能乱序。
  // 只接受最新一次请求的结果，否则旧 cwd 的 defaultModel 会打在新建会话上。
  const modelsLoadSeqRef = useRef(0);
  const loadModels = useCallback(async (refresh = false) => {
    type ModelsResponse = {
      models: Record<string, string>;
      modelList?: ModelListItem[];
      defaultModel?: { provider: string; modelId: string } | null;
      thinkingLevels?: Record<string, string[]>;
      thinkingLevelMaps?: Record<string, Record<string, string | null>>;
      modelScopeWarnings?: string[];
      modelError?: string;
    };
    const seq = ++modelsLoadSeqRef.current;
    try {
      const requestModels = (withCwd: boolean) => {
        const params = new URLSearchParams();
        if (withCwd && modelsCwd) params.set("cwd", modelsCwd);
        if (refresh) params.set("refresh", "1");
        const query = params.toString();
        return fetch(query ? `/api/models?${query}` : "/api/models");
      };
      let res = await requestModels(true);
      // 回退标记：不带 cwd 的响应用的是**进程 cwd** 的 settings，里面的 defaultModel
      // 属于另一个项目，不能拿来当本会话的默认模型（会给新会话塞错模型）。
      let usedFallback = false;
      if (res.status === 400 && modelsCwd) {
        // cwd 不在服务端允许根目录里（会话目录被删 / 移走，或旧会话指向已不存在的路径）：
        // 退回不传 cwd 的历史行为，不能让整份模型列表跟着消失。
        res = await requestModels(false);
        usedFallback = true;
      }
      const d = (await res.json()) as ModelsResponse;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // 更新的请求已经发出：这次的结果已经过期，写进去会覆盖新 cwd 的目录。
      if (modelsLoadSeqRef.current !== seq) return;
      setModelNames(d.models ?? {});
      if (d.thinkingLevels) setModelThinkingLevels(d.thinkingLevels);
      if (d.thinkingLevelMaps) setModelThinkingLevelMaps(d.thinkingLevelMaps);
      // 服务端算好的 scope 诊断：pattern 没匹配到模型时要让用户看得见。
      setModelScopeWarnings(d.modelScopeWarnings ?? []);
      setModelError(d.modelError ?? null);
      if (d.modelList) {
        setModelList(d.modelList);
        // 回退响应（usedFallback）不写默认模型：保留上一份「本项目」的默认值，
        // 而不是把进程 cwd 的默认模型套到新建会话上。
        if (isNew && !usedFallback && d.modelList.length > 0) {
          const def = d.defaultModel;
          const match = def && d.modelList.find((m) => m.id === def.modelId && m.provider === def.provider);
          const selected = match
            ? { provider: match.provider, modelId: match.id }
            : { provider: d.modelList[0].provider, modelId: d.modelList[0].id };
          setNewSessionModel(selected);
        }
      }
    } catch (e) {
      // 不再空吞：模型列表拿不到时 composer 必须给出可见提示。
      console.error("Failed to load models:", e);
      if (modelsLoadSeqRef.current !== seq) return;
      setModelError("无法加载模型列表，请检查服务端日志");
    }
  }, [isNew, setNewSessionModel, modelsCwd]);

  useEffect(() => {
    // 消费一次性的 refresh 标记：不消费会让后续每次 modelsRefreshKey 变化都绕过缓存。
    const refresh = pendingModelsRefreshRef.current;
    pendingModelsRefreshRef.current = false;
    void loadModels(refresh);
  }, [loadModels, modelsRefreshKey, modelsReloadKey]);

  // banner「重试」：只在 bump key 的同时置位一次 refresh，不引入新的依赖，不会循环。
  const reloadModels = useCallback(() => {
    pendingModelsRefreshRef.current = true;
    setModelsReloadKey((key) => key + 1);
  }, []);
  const dismissModelActionError = useCallback(() => setModelActionError(null), []);

  // 持久化成功提示自动消失（2s）。与 compactInfo 同一种写法，避免在 action 里挂定时器
  // 而没人负责清理。依赖是 `{ text, id }` 对象：同一句文案再触发一次也会换身份、
  // 重新计时（裸字符串依赖会在第二次相同文案时被 React 判为无变化）。
  useEffect(() => {
    if (!modelActionNoticeState) return;
    const t = setTimeout(() => setModelActionNoticeState(null), MODEL_ACTION_NOTICE_MS);
    return () => clearTimeout(t);
  }, [modelActionNoticeState]);

  /** 显示一条成功提示；同一句文案重复触发也重新计时。 */
  const showModelActionNotice = useCallback((text: string) => {
    modelActionNoticeIdRef.current += 1;
    setModelActionNoticeState({ text, id: modelActionNoticeIdRef.current });
  }, []);
  const clearModelActionNotice = useCallback(() => setModelActionNoticeState(null), []);

  /**
   * 「设为新会话默认模型」：`set_model` + `persist: true`。
   *
   * 服务端在 persist 成功时 invalidateModelsCache()（默认模型变了），所以这里顺手
   * `reloadModels()` 拉一次，让「默认模型」立刻反映到下一次新建会话上，而不是等 TTL。
   * 未创建的会话没有 sid，无法落盘：直接报错，不静默当成本次生效。
   */
  const setModelAsDefault = useCallback(async (provider: string, modelId: string) => {
    const sid = sessionIdRef.current;
    if (!sid) {
      setModelActionError("会话尚未创建，先发送一条消息再设为默认");
      return false;
    }
    try {
      setModelActionError(null);
      clearModelActionNotice();
      await sendAgentCommand(sid, { type: "set_model", provider, modelId, persist: true });
      const nextModel = { provider, modelId };
      setCurrentModelOverride(nextModel);
      setData((current) => current ? {
        ...current,
        context: { ...current.context, model: nextModel },
      } : current);
      showModelActionNotice("已设为默认模型");
      reloadModels();
      return true;
    } catch (e) {
      // 与 handleModelChange 同一条路径：服务端 422 + expose 已把失败翻成可读文案。
      console.error("Failed to persist default model:", e);
      setModelActionError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, [clearModelActionNotice, reloadModels, showModelActionNotice]);

  /**
   * 「记住该模型的推理强度」：`set_thinking_level` + `persist: true`。
   * `auto` 是 composer 的 UI 伪档位（“沿用 pi 默认”），没有可落盘的值，直接忽略。
   */
  const rememberThinkingLevel = useCallback(async (level: ThinkingLevelOption) => {
    if (level === "auto") return false;
    const sid = sessionIdRef.current;
    if (!sid) {
      setModelActionError("会话尚未创建，先发送一条消息再记住推理强度");
      return false;
    }
    try {
      setModelActionError(null);
      clearModelActionNotice();
      await sendAgentCommand(sid, { type: "set_thinking_level", level, persist: true });
      setThinkingLevel(level);
      showModelActionNotice("已记住该模型的推理强度");
      return true;
    } catch (e) {
      console.error("Failed to persist thinking level:", e);
      setModelActionError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, [clearModelActionNotice, showModelActionNotice]);

  // Compact error auto-dismiss
  useEffect(() => {
    if (!compactError) return;
    const t = setTimeout(() => setCompactError(null), 3000);
    return () => clearTimeout(t);
  }, [compactError]);

  // Compact success feedback auto-dismiss (longer — it carries useful numbers)
  useEffect(() => {
    if (!compactInfo) return;
    const t = setTimeout(() => setCompactInfo(null), 6000);
    return () => clearTimeout(t);
  }, [compactInfo]);

  const handleClearQueue = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "clear_queue" });
      setQueuedMessages({ steering: [], followUp: [] });
    } catch (e) {
      setAgentError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  /**
   * composer 上下文圆环的面板要用系统提示原文做字符数粗估（`lib/context-breakdown.ts`）。
   *
   * 把 `systemPrompt` 与组合时记下的精确分段 `sections` 挂在 `contextUsage` 同一个
   * 对象上传出（服务端 state 里三者本来就在同一份 payload 里返回），`ChatWindow` 只需
   * 透传一个通道。对 `contextUsage` 的既有消费者是透明新增字段，不影响 tokens/percent 判定。
   * `sections` 为 null 时面板退回 2 段粗估——老服务端不发它，那不是「空提示」的测量。
   *
   * 历史：这份数据曾经经 `onContextUsageChange` 提升到 `AppShell` 喂顶栏统计条；
   * 0.8.224 删掉那条提升通道（压力只有一个表面），现在直接 ChatWindow → ChatInput。
   */
  const contextUsageWithSystemPrompt = useMemo(
    () => (contextUsage ? { ...contextUsage, systemPrompt, sections: promptSections } : null),
    [contextUsage, systemPrompt, promptSections],
  );

  return {
    // State
    data, loading, error, activeLeafId, messages, entryIds, streamState,
    agentRunning, runStartedAt, modelNames, modelList, modelThinkingLevels, modelThinkingLevelMaps, newSessionModel, toolPreset, memoryTools, thinkingLevel,
    retryInfo, queuedMessages,
    modelError, modelScopeWarnings, modelActionError,
    // 对外仍是字符串（调用方只负责渲染）；内部存 `{ text, id }` 以支持重复文案重新计时。
    modelActionNotice: modelActionNoticeState?.text ?? null,
    extensionStatuses, extensionWidgets, extensionSubagentSnapshot, extensionDialog, extensionNotices,
    bashLive, bashRunning,
    contextUsage: contextUsageWithSystemPrompt, systemPrompt, forkingEntryId,
    contextBudget, modelContextWindow, onContextBudgetChange: handleContextBudgetChange,
    isCompacting, compactError, compactInfo, compactRetry, heldSubmissions, currentModel, displayModel, sessionStats,
    agentPhase, agentError, agentErrorDetail, agentErrorHint,
    isNew,
    // Refs
    sessionIdRef, sseReaderRef, messagesEndRef, scrollContainerRef,
    lastUserMsgRef, pendingScrollToUserRef, initialScrollDoneRef,
    // Actions
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handleAbortCompaction,
    handleToolPresetChange, handleMemoryToolsChange, handleThinkingLevelChange, handleClearQueue, handleBash,
    reloadModels, dismissModelActionError, setModelAsDefault, rememberThinkingLevel,
    respondToExtensionUi, dismissExtensionNotice,
    loadTools, loadSlashCommands, slashCommands, setActiveLeafId, setData, setMessages,
    dispatch, setAgentRunning, setForkingEntryId,
    forkToNewSession,
    loadMoreMessages, hasMoreMessages, totalMessages, loadedMessagesCount,
    loadShadowedMessages,
    // Subscriptions
    handleAgentEventRef,
  };
}
