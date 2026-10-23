"use client";

import { useState, useCallback, useRef, useEffect, useReducer } from "react";
import type {
  AgentMessage,
  CompactionShadowMeta,
  ExtensionDialogRequest,
  ExtensionNotice,
  ExtensionNotifyType,
  ExtensionStatusItem,
  ExtensionWidgetItem,
  SessionInfo,
  SessionTreeNode,
  SlashCommandInfo,
} from "@/lib/types";
import {
  agentPhaseFromRuntimeState,
  type AgentPhase,
  type AgentRuntimeState,
} from "@/lib/agent-runtime-phase";
import { normalizeToolCalls } from "@/lib/normalize";
import {
  INITIAL_STREAMING_STATE,
  streamReducer,
  type ClientAssistantMessageEvent,
} from "@/lib/streaming-message";
import { getToolExecutionProgress } from "@/lib/tool-execution-progress";
import {
  applyCompletionOverlay,
  completionOverlayKey,
  type CompletionOverlayEntry,
} from "@/lib/completion-overlay";
import { AgentCommandError, sendAgentCommand } from "@/lib/agent-client";
import { uploadChatImages, imageContentFromUpload } from "@/lib/image-upload-client";
import { createSSEReader, type SSEReaderHandle } from "@/lib/sse-reader";
import { subscribeRunningSessionIds } from "@/lib/running-session-feed";
import {
  applyAgentEvent,
  ensureStreamActive,
  markStreamReconnect,
  setStreamConnectionState,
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
import type { ToolEntry } from "@/components/ToolPanel";
import {
  getMemoryToolSelectionFromEntries,
  getPresetFromToolEntries,
  MEMORY_TOOL_NAMES,
  mergePresetAndMemoryTools,
  type MemoryToolName,
  type ToolPreset,
} from "@/lib/tool-presets";

export interface SessionData {
  sessionId: string;
  filePath: string;
  info?: SessionInfo | null;
  sessionMeta?: SessionInfo["sessionMeta"];
  goal?: { id: string; objective: string; status: string; tokenBudget?: number; tokensUsed: number; timeUsedSeconds: number } | null;
  tree: SessionTreeNode[];
  leafId: string | null;
  context: {
    messages: AgentMessage[];
    entryIds: string[];
    thinkingLevel: string;
    model: { provider: string; modelId: string } | null;
    compactions?: CompactionShadowMeta[];
  };
}

export type ModelListItem = {
  id: string;
  name: string;
  provider: string;
  input?: string[];
};

interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

export type { AgentPhase } from "@/lib/agent-runtime-phase";

export interface QueuedMessages {
  steering: string[];
  followUp: string[];
}

function normalizeQueuedMessages(value?: { steering?: string[]; followUp?: string[] } | null): QueuedMessages {
  return { steering: value?.steering ?? [], followUp: value?.followUp ?? [] };
}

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

function reuseMatchingMessages(current: AgentMessage[], incoming: AgentMessage[]): AgentMessage[] {
  if (current.length !== incoming.length) return incoming;
  let changed = false;
  const next = incoming.map((message, index) => {
    if (messagesMatch(current[index], message)) return current[index];
    changed = true;
    return message;
  });
  return changed ? next : current;
}

export interface UseAgentSessionOptions {
  session: SessionInfo | null;
  newSessionCwd: string | null;
  onAgentEnd?: () => void;
  onSessionCreated?: (session: SessionInfo) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => void;
  setNewSessionModel?: (model: { provider: string; modelId: string } | null) => void;
  setToolPreset?: (preset: ToolPreset) => void;
  setMemoryTools?: (tools: MemoryToolName[]) => void;
}

export type ThinkingLevelOption = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

function isThinkingLevelOption(value: string): value is ThinkingLevelOption {
  return value === "auto" || value === "off" || value === "minimal" || value === "low"
    || value === "medium" || value === "high" || value === "xhigh";
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  insertIfEmpty: (content: string) => void;
  setText?: (text: string) => void;
  addImages: (files: File[]) => void;
  addBase64Images?: (images: Array<{ data: string; mimeType: string }>) => void;
  addFiles: (files: File[]) => void;
}

export interface AttachedImage {
  data: string;
  mimeType: string;
  previewUrl: string;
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
    modelsRefreshKey, onBranchDataChange, chatInputRef,
  } = opts;

  const isNew = session === null && newSessionCwd !== null;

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
  const [agentRunning, setAgentRunning] = useState(false);
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  const [modelList, setModelList] = useState<ModelListItem[]>([]);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [modelThinkingLevelMaps, setModelThinkingLevelMaps] = useState<Record<string, Record<string, string | null>>>({});
  const [newSessionModel, setNewSessionModelState] = useState<{ provider: string; modelId: string } | null>(null);
  const [toolPreset, setToolPreset] = useState<ToolPreset>("full");
  const [memoryTools, setMemoryTools] = useState<MemoryToolName[]>([...MEMORY_TOOL_NAMES]);
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [extensionStatuses, setExtensionStatuses] = useState<ExtensionStatusItem[]>([]);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);
  const [extensionDialog, setExtensionDialog] = useState<ExtensionDialogRequest | null>(null);
  const [extensionNotices, setExtensionNotices] = useState<ExtensionNotice[]>([]);
  const [bashLive, setBashLive] = useState<{ command: string; output: string } | null>(null);
  const [bashRunning, setBashRunning] = useState(false);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevelOption>("auto");
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>(null);
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null } | null>(null);
  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);
  const [currentModelOverride, setCurrentModelOverride] = useState<{ provider: string; modelId: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [isCompacting, setIsCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactInfo, setCompactInfo] = useState<string | null>(null);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(null);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessages>({ steering: [], followUp: [] });
  const [agentError, setAgentError] = useState<string | null>(null);

  const sseReaderRef = useRef<SSEReaderHandle | null>(null);
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  const agentRunningRef = useRef(false);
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
  const entryIdsRef = useRef<string[]>([]);
  // Tracks session ids created by this component's handleSend — prevents
  // the mount effect from reloading a session we're already streaming.
  const selfCreatedSessionIdRef = useRef<string | null>(null);
  // Monotonically increasing run id — guards against stale SSE events
  // and reconciliation responses from a previous run after a new one started.
  const promptRunIdRef = useRef(0);
  // Suppress scroll-to-bottom during background message preloads.
  const suppressScrollRef = useRef(false);
  // Tracks the full message count from the initial includeState load.
  // Prevents the 15s auto-refresh (limit=50) from truncating the list.
  const fullMessageCountRef = useRef(0);
  // Prevents duplicate background preload triggers.
  const backgroundPreloadDoneRef = useRef(false);
  const remoteRunningObservedRef = useRef(false);
  const lastForcedIdleSyncAtRef = useRef(0);
  const completionSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionLoadRef = useRef<{ sid: string; controller: AbortController } | null>(null);
  // Timestamp of the last stream-progress event (message/tool/agent transitions).
  // Heartbeats are excluded so a live-but-silent stream can be detected.
  const lastStreamActivityAtRef = useRef(0);
  // Mirrors streamState.isStreaming so the interval watchdog can read it without
  // re-subscribing to every reducer change.
  const streamIsStreamingRef = useRef(false);
  const bashRunningRef = useRef(false);
  const bashChunkBufferRef = useRef("");
  const bashFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    mergePresetAndMemoryTools(toolPreset, memoryTools)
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

  const sessionStats = (() => {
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
    return total > 0 ? { tokens } : null;
  })();

  const backgroundPreloadRef = useRef(false);

  const backgroundPreloadAll = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid || backgroundPreloadRef.current || backgroundPreloadDoneRef.current) return;
    backgroundPreloadRef.current = true;
    suppressScrollRef.current = true;

    let offset = 0;
    // Read current loadedMessagesCount from cache so we pick up where
    // the initial load left off.
    const cached = getCachedSession(sid);
    if (cached) offset = cached.loadedMessagesCount;
    else offset = 50; // initial load always fetches 50

    try {
      while (true) {
        const limit = 100;
        try {
          const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}?limit=${limit}&offset=${offset}&deferThinking=1&deferMedia=1`);
          if (!res.ok) break;
          const d = await res.json() as {
            context: { messages: AgentMessage[]; entryIds: string[] };
            totalMessages?: number;
            hasMore?: boolean;
          };
          if (sessionIdRef.current !== sid) break;
          const olderMessages = d.context.messages;
          const olderEntryIds = d.context.entryIds ?? [];
          if (olderMessages.length === 0) break;
          setMessages((prev) => [...olderMessages, ...prev]);
          setEntryIds((prev) => {
            const next = [...olderEntryIds, ...prev];
            entryIdsRef.current = next;
            return next;
          });
          const newCount = offset + olderMessages.length;
          setLoadedMessagesCount(newCount);
          fullMessageCountRef.current = newCount;
          setHasMoreMessages(d.hasMore ?? false);
          prependCachedMessages(sid, olderMessages, olderEntryIds, d.hasMore ?? false, newCount);
          offset = newCount;
          if (!d.hasMore) break;
          // Throttle between batches to avoid overwhelming the server
          await new Promise((r) => setTimeout(r, 800));
        } catch {
          break;
        }
      }
    } finally {
      backgroundPreloadRef.current = false;
      backgroundPreloadDoneRef.current = true;
      suppressScrollRef.current = false;
    }
  }, []);

  const loadSession = useCallback(async (sid: string, showLoading = false, includeState = false, bypassCache = false) => {
    let ownedLoadController: AbortController | null = null;
    try {
      if (showLoading) setLoading(true);

      // Fast path: restore from in-memory cache for non-state loads.
      // This gives instant display when switching back to a recently-viewed session.
      if (!includeState && !agentRunningRef.current && !bypassCache) {
        const cached = getCachedSession(sid);
        if (cached) {
          setTotalMessages(cached.totalMessages);
          setHasMoreMessages(cached.hasMore);
          setLoadedMessagesCount(cached.loadedMessagesCount);
          setMessages(cached.messages);
          entryIdsRef.current = cached.entryIds;
          setEntryIds(cached.entryIds);
          activeLeafIdRef.current = cached.leafId;
          setActiveLeafId(cached.leafId);
          fullMessageCountRef.current = cached.loadedMessagesCount;
          if (showLoading) setLoading(false);
          // If cache has only partial messages, start background preload
          if (cached.hasMore && !backgroundPreloadDoneRef.current) {
            setTimeout(() => { void backgroundPreloadAll(); }, 1500);
          }
          return null;
        }
      }

      const url = includeState
        ? `/api/sessions/${encodeURIComponent(sid)}?includeState&deferThinking=1&deferMedia=1`
        : `/api/sessions/${encodeURIComponent(sid)}?limit=50&offset=0&deferThinking=1&deferMedia=1`;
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
            contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
            systemPrompt?: string;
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
      if (!includeState) {
        setTotalMessages(d.totalMessages ?? d.context.messages.length);
        setHasMoreMessages(d.hasMore ?? false);
        setLoadedMessagesCount(d.context.messages.length);
      } else {
        setTotalMessages(d.totalMessages ?? d.context.messages.length);
        setHasMoreMessages(false);
        setLoadedMessagesCount(d.context.messages.length);
      }
      setData(d);
      activeLeafIdRef.current = d.leafId;
      setActiveLeafId(d.leafId);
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

      // Guard against the 15s auto-refresh (limit=50) truncating a full
      // message list that was already loaded via includeState on mount, and
      // against a temporarily stale file baseline removing a live response.
      const newCount = baselineMessages.length;
      if (!includeState && (fullMessageCountRef.current > newCount || missingLiveEntry)) {
        // We already have more messages — keep them, just update metadata.
        setTotalMessages(d.totalMessages ?? d.context.messages.length);
        setHasMoreMessages(d.hasMore ?? false);
      } else {
        setMessages((current) => reuseMatchingMessages(current, baselineMessages));
        entryIdsRef.current = finalEntryIds;
        setEntryIds(finalEntryIds);
        if (includeState) {
          fullMessageCountRef.current = newCount;
        } else {
          fullMessageCountRef.current = Math.max(fullMessageCountRef.current, newCount);
        }
        setCachedSession(sid, {
          sessionId: sid,
          leafId: d.leafId,
          messages: baselineMessages,
          entryIds: finalEntryIds,
          totalMessages: d.totalMessages ?? d.context.messages.length,
          hasMore: includeState ? false : (d.hasMore ?? false),
          loadedMessagesCount: d.context.messages.length,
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
  }, [backgroundPreloadAll]);

  const loadMoreLockRef = useRef(false);
  const loadMoreMessages = useCallback(async () => {
    if (loadMoreLockRef.current) return;
    loadMoreLockRef.current = true;
    const sid = sessionIdRef.current;
    if (!sid) { loadMoreLockRef.current = false; return; }
    const offset = loadedMessagesCount;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}?limit=50&offset=${offset}&deferThinking=1&deferMedia=1`);
      if (!res.ok) return;
      const d = await res.json() as {
        context: { messages: AgentMessage[]; entryIds: string[] };
        totalMessages?: number;
        hasMore?: boolean;
      };
      const olderMessages = d.context.messages;
      const olderEntryIds = d.context.entryIds ?? [];
      setMessages((prev) => [...olderMessages, ...prev]);
      setEntryIds((prev) => {
        const next = [...olderEntryIds, ...prev];
        entryIdsRef.current = next;
        return next;
      });
      setLoadedMessagesCount((prev) => prev + olderMessages.length);
      setHasMoreMessages(d.hasMore ?? false);
      // Update cache with the newly loaded older messages
      prependCachedMessages(sid, olderMessages, olderEntryIds, d.hasMore ?? false, offset + olderMessages.length);
    } catch {
      // silently retry on next scroll
    } finally {
      loadMoreLockRef.current = false;
    }
  }, [loadedMessagesCount]);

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
    try {
      const url = leafId
        ? `/api/sessions/${encodeURIComponent(sid)}/context?leafId=${encodeURIComponent(leafId)}&deferThinking=1&deferMedia=1`
        : `/api/sessions/${encodeURIComponent(sid)}/context?deferThinking=1&deferMedia=1`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json() as { context: { messages: AgentMessage[]; entryIds: string[] } };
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
      setMessages(pendingForDisplay.length > 0 ? [...fileMessages, ...pendingForDisplay] : fileMessages);
      entryIdsRef.current = fileEntryIds;
      setEntryIds(fileEntryIds);
    } catch (e) {
      console.error("Failed to load context:", e);
    }
  }, []);

  const loadTools = useCallback(async (sid: string) => {
    try {
      const tools = await sendAgentCommand<ToolEntry[]>(sid, { type: "get_tools" });
      if (tools) {
        setToolPresetState(getPresetFromToolEntries(tools));
        setMemoryToolsState(getMemoryToolSelectionFromEntries(tools));
      }
    } catch (e) {
      console.error("Failed to load tools:", e);
    }
  }, [setMemoryToolsState, setToolPresetState]);

  const loadSlashCommands = useCallback(async (sid: string) => {
    try {
      const result = await sendAgentCommand<{ commands?: SlashCommandInfo[] }>(sid, { type: "get_commands" });
      setSlashCommands(Array.isArray(result?.commands) ? result.commands : []);
    } catch {
      // Older/limited sessions may not expose commands; the built-in menu
      // remains usable.
      setSlashCommands([]);
    }
  }, []);

  const connectEvents = useCallback((sid: string, options: { replay?: boolean; requireConnected?: boolean; timeoutMs?: number } = {}): Promise<void> => {
    sseReaderRef.current?.close();
    sseReaderRef.current = null;

    const url = `/api/agent/${encodeURIComponent(sid)}/events${options.replay ? "?replay=1" : ""}`;
    ensureStreamActive(sid);

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let hasConnected = false;
      let reader: SSEReaderHandle | null = null;
      const settle = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) {
          reader?.close();
          if (sseReaderRef.current === reader) sseReaderRef.current = null;
          reject(error);
          return;
        }
        resolve();
      };
      const timeout = setTimeout(() => {
        if (options.requireConnected) {
          settle(new Error("Timed out waiting for event stream connection"));
        } else {
          settle();
        }
      }, options.timeoutMs ?? 30_000);

      reader = createSSEReader({
        url,
        onEvent: (dataStr) => {
          try {
            const event = JSON.parse(dataStr) as AgentEvent;
            if (event.type === "connected") settle();
            if (sessionIdRef.current !== sid) return;
            handleAgentEventRef.current?.(event);
          } catch {
            // ignore
          }
        },
        onStateChange: (state) => {
          setStreamConnectionState(sid, state);
          if (state === "connected") {
            if (hasConnected) {
              markStreamReconnect(sid);
              reconcileAgentStateRef.current?.(sid, "sse_reconnected");
            }
            hasConnected = true;
          }
        },
        reconnectBaseMs: 1000,
        reconnectMaxMs: 30_000,
      });

      sseReaderRef.current = reader;
      reader.connect();
    });
  }, []);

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
          isCompacting?: boolean;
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

      if (d.running) {
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase(agentPhaseFromRuntimeState(d.state));
        if (!sseReaderRef.current || sseReaderRef.current.state === "closed" || sseReaderRef.current.state === "error") {
          markStreamReconnect(sid);
          connectEvents(sid, { replay: true });
        }
      } else {
        agentRunningRef.current = false;
        sseReaderRef.current?.close();
        sseReaderRef.current = null;
        clearStreamSnapshot(sid);
        setAgentRunning(false);
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        invalidateCachedSession(sid);
        await loadSession(sid, false, false, true);
      }

      if (d.state?.contextUsage !== undefined) setContextUsage(d.state.contextUsage ?? null);
      if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
      if (d.state?.isCompacting !== undefined) setIsCompacting(d.state.isCompacting);
      if (d.state?.thinkingLevel !== undefined) setThinkingLevel((d.state.thinkingLevel as ThinkingLevelOption) ?? "auto");
      if (d.state?.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(d.state.queuedMessages));
      if (Array.isArray(d.state?.extensionStatuses)) setExtensionStatuses(d.state.extensionStatuses);
      if (Array.isArray(d.state?.extensionWidgets)) setExtensionWidgets(d.state.extensionWidgets);
      if (d.state?.isBashRunning) {
        bashRunningRef.current = true;
        setBashRunning(true);
        setAgentRunning(true);
        setAgentPhase({ kind: "running_tools", tools: [{ id: "bash", name: "bash" }] });
      }
    } catch {
      // Keep local state; a later focus/interval/event reconnect will retry.
    }
  }, [connectEvents, loadSession]);

  useEffect(() => {
    reconcileAgentStateRef.current = reconcileAgentState;
  }, [reconcileAgentState]);

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [agentRunning]);

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    const sid = sessionIdRef.current;
    if (sid) applyAgentEvent(sid, event);
    if (event.type !== "heartbeat") lastStreamActivityAtRef.current = Date.now();

    switch (event.type) {
      case "prompt_admitted":
      case "agent_start":
        setAgentError(null);
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatch({ type: "start" });
        break;
      case "agent_end": {
        if (event.willRetry === true) {
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase({ kind: "waiting_model" });
          break;
        }
        agentRunningRef.current = false;
        // Keep the session stream connected while this view is mounted. Runtime
        // idle and transport completion are separate facts: a late final
        // message_end must still be accepted after the Stop affordance clears.
        setAgentRunning(false);
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        // SSE is the live transport; the session file is the final authority.
        // Force a network-backed refresh so a pre-run message cache cannot
        // overwrite the completed turn on the next idle poll.
        if (sid) {
          if (completionSyncTimerRef.current) clearTimeout(completionSyncTimerRef.current);
          const completedRunId = promptRunIdRef.current;
          let retryIndex = 0;
          const syncCompletedSession = async (): Promise<void> => {
            if (sessionIdRef.current !== sid || agentRunningRef.current
                || promptRunIdRef.current !== completedRunId) return;
            invalidateCachedSession(sid);
            await loadSession(sid, false, false, true);
            const delay = COMPLETION_SYNC_RETRY_DELAYS_MS[retryIndex++];
            if (delay === undefined || sessionIdRef.current !== sid
                || agentRunningRef.current || promptRunIdRef.current !== completedRunId) return;
            completionSyncTimerRef.current = setTimeout(() => {
              completionSyncTimerRef.current = null;
              void syncCompletedSession();
            }, delay);
          };
          void syncCompletedSession();
          fetch(`/api/agent/${encodeURIComponent(sid)}`)
            .then((r) => r.json())
            .then((d: { running?: boolean; state?: { contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null; systemPrompt?: string; isCompacting?: boolean } }) => {
              if (d.state?.contextUsage !== undefined) setContextUsage(d.state.contextUsage ?? null);
              if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
              if (d.state?.isCompacting !== undefined) setIsCompacting(d.state.isCompacting);
            })
            .catch(() => {});
        }
        onAgentEnd?.();
        break;
      }
      case "agent_settled": {
        // pi 0.84: no further retry/compaction/follow-up will start.
        // `agent_end` normally already finalized the run; this covers the
        // reconnected/stale-state case without re-running completion sync.
        setAgentPhase(null);
        setRetryInfo(null);
        if (agentRunningRef.current) {
          agentRunningRef.current = false;
          setAgentRunning(false);
          dispatch({ type: "end" });
        }
        break;
      }
      case "message_start":
      case "message_update": {
        const msg = event.message as Partial<AgentMessage> | undefined;
        if (msg?.role === "user") break;
        // A message_update arriving while the client believes the agent is idle
        // means the running flag desynced (e.g. a stale reconcile response). The
        // live event is authoritative — re-mark running instead of dropping the
        // stream tail (the "half reply" bug).
        if (!agentRunningRef.current) {
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase({ kind: "waiting_model" });
        }
        const delta = event.assistantMessageEvent as ClientAssistantMessageEvent | undefined;
        if (msg?.role === "assistant") {
          dispatch({ type: "snapshot", message: normalizeToolCalls(msg as AgentMessage) });
        } else if (delta) {
          dispatch({ type: "delta", event: delta });
        }
        setAgentPhase(null);
        break;
      }
      case "message_end": {
        const completed = event.message as AgentMessage | undefined;
        const completedEntryId = typeof event.__entryId === "string" ? event.__entryId : null;
        // Append idempotently regardless of the running flag: dropping this event
        // loses the completed message (the "half reply" bug). Dedup via
        // __entryId / messagesMatch already handles stale duplicates.
        const wasRunning = agentRunningRef.current;
        if (completed && completed.role !== "user") {
          if (completed.role === "assistant" && completed.stopReason === "error" && completed.errorMessage?.trim()) {
            setAgentError(`Model response failed: ${completed.errorMessage.trim()}`);
          }
          const normalized = normalizeToolCalls(completed);
          const overlayKey = completionOverlayKey(normalized);
          if (overlayKey) {
            recentCompletedRef.current.set(overlayKey, { observedAt: Date.now(), message: normalized });
          }
          const alreadyPresent = completedEntryId
            ? entryIdsRef.current.includes(completedEntryId)
            : false;
          if (!alreadyPresent) {
            if (sid && completedEntryId) {
              const liveEntries = liveCompletedEntryIdsRef.current.get(sid) ?? new Map<string, number>();
              liveEntries.set(completedEntryId, Date.now());
              liveCompletedEntryIdsRef.current.set(sid, liveEntries);
            }
            setMessages((prev) => prev.some((message) => messagesMatch(message, normalized))
              ? prev
              : [...prev, normalized]);
            if (completedEntryId) {
              setEntryIds((prev) => {
                if (prev.includes(completedEntryId)) return prev;
                const next = [...prev, completedEntryId];
                entryIdsRef.current = next;
                return next;
              });
            }
          }
        }
        // Only reset the live streaming bubble when the run is still active. A
        // stale message_end after the run finished must not re-open a spinner.
        if (wasRunning) {
          dispatch({ type: "reset" });
          setAgentPhase({ kind: "waiting_model" });
        }
        break;
      }
      case "replay_gap":
        if (sid) {
          invalidateCachedSession(sid);
          void loadSession(sid, false, false, true);
        }
        break;
      case "prompt_done":
        // Fast completion signal from the server — prompt promise resolved.
        if (!agentRunningRef.current) break;
        void reconcileAgentState(sessionIdRef.current ?? "", "prompt_done");
        break;
      case "prompt_error": {
        const message = typeof event.error === "string" && event.error.trim()
          ? event.error.trim()
          : "The model request failed before producing a response.";
        agentRunningRef.current = false;
        setAgentRunning(false);
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        sseReaderRef.current?.close();
        sseReaderRef.current = null;
        if (sid) {
          clearStreamSnapshot(sid);
          for (const [localId, pending] of pendingLocalMessagesRef.current) {
            if (pending.sessionId === sid && pending.kind === "prompt") {
              pendingLocalMessagesRef.current.delete(localId);
            }
          }
          invalidateCachedSession(sid);
          void loadSession(sid, false, false, true);
        }
        setAgentError(`Model request failed: ${message}`);
        onAgentEnd?.();
        break;
      }
      case "tool_execution_start": {
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        const args = event.args as Record<string, unknown> | undefined;
        const argsStr = name === "bash" && typeof args?.command === "string"
          ? args.command
          : undefined;
        setAgentPhase((prev) => {
          const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
          if (!tools.some((t) => t.id === id)) tools.push({ id, name, args: argsStr });
          return { kind: "running_tools", tools };
        });
        break;
      }
      case "tool_execution_update": {
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        const progress = getToolExecutionProgress(event.partialResult);
        if (!id) break;
        setAgentPhase((prev) => {
          const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
          const existing = tools.find((tool) => tool.id === id);
          const updated = {
            id,
            name: name || existing?.name || "tool",
            args: existing?.args,
            progress: progress ?? existing?.progress,
          };
          return {
            kind: "running_tools",
            tools: [...tools.filter((tool) => tool.id !== id), updated],
          };
        });
        break;
      }
      case "tool_execution_end": {
        const id = event.toolCallId as string;
        setAgentPhase((prev) => {
          if (prev?.kind !== "running_tools") return prev;
          const tools = prev.tools.filter((t) => t.id !== id);
          if (tools.length === 0) return { kind: "waiting_model" };
          return { kind: "running_tools", tools };
        });
        break;
      }
      case "extension_ui_request": {
        const method = typeof event.method === "string" ? event.method : "";
        if (method === "select" || method === "confirm" || method === "input" || method === "editor") {
          setExtensionDialog({
            id: String(event.id ?? ""),
            method,
            title: typeof event.title === "string" ? event.title : "",
            ...(Array.isArray(event.options) ? { options: event.options as string[] } : {}),
            ...(typeof event.message === "string" ? { message: event.message } : {}),
            ...(typeof event.placeholder === "string" ? { placeholder: event.placeholder } : {}),
            ...(typeof event.prefill === "string" ? { prefill: event.prefill } : {}),
          });
          break;
        }
        if (method === "notify") {
          const type: ExtensionNotifyType = event.notifyType === "warning" || event.notifyType === "error"
            ? event.notifyType
            : "info";
          const notice: ExtensionNotice = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            message: String(event.message ?? ""),
            type,
          };
          setExtensionNotices((prev) => [...prev, notice].slice(-4));
          setTimeout(() => {
            setExtensionNotices((prev) => prev.filter((item) => item.id !== notice.id));
          }, 8000);
          break;
        }
        if (method === "setStatus") {
          const key = String(event.statusKey ?? "");
          if (!key) break;
          const text = typeof event.statusText === "string" ? event.statusText : null;
          setExtensionStatuses((prev) => {
            const rest = prev.filter((item) => item.key !== key);
            return text ? [...rest, { key, text }] : rest;
          });
          break;
        }
        if (method === "setWidget") {
          const key = String(event.widgetKey ?? "");
          if (!key) break;
          const lines = Array.isArray(event.widgetLines)
            ? (event.widgetLines as unknown[]).filter((line): line is string => typeof line === "string")
            : null;
          setExtensionWidgets((prev) => {
            const rest = prev.filter((item) => item.key !== key);
            return lines && lines.length > 0
              ? [...rest, { key, lines, placement: typeof event.widgetPlacement === "string" ? event.widgetPlacement : "aboveEditor" }]
              : rest;
          });
          break;
        }
        if (method === "dismiss") {
          setExtensionDialog((current) => (current?.id === event.id ? null : current));
          break;
        }
        if (method === "set_editor_text" && typeof event.text === "string") {
          chatInputRef?.current?.setText?.(event.text);
          break;
        }
        if (method === "setTitle" && typeof event.title === "string") {
          document.title = event.title;
        }
        break;
      }
      case "extension_error": {
        const notice: ExtensionNotice = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          message: typeof event.error === "string" ? event.error : "Extension command failed",
          type: "error",
        };
        setExtensionNotices((prev) => [...prev, notice].slice(-4));
        setTimeout(() => {
          setExtensionNotices((prev) => prev.filter((item) => item.id !== notice.id));
        }, 8000);
        break;
      }
      case "bash_execution_start": {
        const command = String(event.command ?? "");
        bashRunningRef.current = true;
        setBashRunning(true);
        setBashLive({ command, output: "" });
        setAgentRunning(true);
        setAgentPhase({ kind: "running_tools", tools: [{ id: "bash", name: "bash", args: command }] });
        break;
      }
      case "bash_execution_update": {
        const chunk = typeof event.chunk === "string" ? event.chunk : "";
        if (!chunk) break;
        bashChunkBufferRef.current += chunk;
        if (!bashFlushTimerRef.current) {
          bashFlushTimerRef.current = setTimeout(() => {
            bashFlushTimerRef.current = null;
            const buffered = bashChunkBufferRef.current;
            bashChunkBufferRef.current = "";
            if (!buffered) return;
            setBashLive((prev) => prev ? { ...prev, output: prev.output + buffered } : prev);
          }, 60);
        }
        break;
      }
      case "bash_done": {
        if (bashFlushTimerRef.current) {
          clearTimeout(bashFlushTimerRef.current);
          bashFlushTimerRef.current = null;
        }
        bashChunkBufferRef.current = "";
        bashRunningRef.current = false;
        setBashRunning(false);
        setBashLive(null);
        setAgentRunning(false);
        setAgentPhase(null);
        const sid = sessionIdRef.current;
        if (sid) {
          invalidateCachedSession(sid);
          void loadSession(sid, false, false, true);
        }
        break;
      }
      case "queue_update":
        setQueuedMessages(normalizeQueuedMessages({
          steering: Array.isArray(event.steering) ? event.steering as string[] : [],
          followUp: Array.isArray(event.followUp) ? event.followUp as string[] : [],
        }));
        break;
      case "auto_retry_start":
        setAgentError(null);
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "auto_retry_end":
        setRetryInfo(null);
        if (event.success === false && typeof event.finalError === "string" && event.finalError.trim()) {
          setAgentError(`Model response failed after retries: ${event.finalError.trim()}`);
        } else if (event.success === true) {
          setAgentError(null);
        }
        break;
      case "auto_compaction_start":
      case "compaction_start":
        setIsCompacting(true);
        setCompactError(null);
        break;
      case "auto_compaction_end":
      case "compaction_end":
        setIsCompacting(false);
        if (event.errorMessage) {
          setCompactError(event.errorMessage as string);
        } else if (!event.aborted) {
          if (sessionIdRef.current) loadSession(sessionIdRef.current);
        }
        break;
    }
  }, [loadSession, onAgentEnd, reconcileAgentState, chatInputRef]);
  handleAgentEventRef.current = handleAgentEvent;

  const handleSend = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[], overrideToolNames?: string[]) => {
    if (!message.trim() && !images?.length && !documents?.length) return;
    if (agentRunning) return;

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
    const currentLeafId = activeLeafIdRef.current;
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
    setMessages((prev) => [...prev, userMsg]);
    setAgentError(null);
    agentRunningRef.current = true;
    setAgentRunning(true);
    setAgentPhase({ kind: "waiting_model" });
    dispatch({ type: "start" });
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
      }
    } catch (e) {
      const failedSid = sessionIdRef.current;
      pendingLocalMessagesRef.current.delete(localId);
      setMessages((prev) => prev.filter((candidate) => candidate !== userMsg));
      if (e instanceof AgentCommandError && (e.status === 409 || e.code === "SESSION_BUSY")) {
        setAgentError("This session is already running in another tab. Showing that active run instead.");
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatch({ type: "start" });
        if (failedSid) {
          sseReaderRef.current?.close();
          sseReaderRef.current = null;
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
      if (chatInputRef?.current && message.trim()) {
        chatInputRef.current.insertIfEmpty(message);
      }
      if (chatInputRef?.current && images?.length) {
        chatInputRef.current.addBase64Images?.(images.map(({ data, mimeType }) => ({ data, mimeType })));
      }
      setAgentError(e instanceof Error ? e.message : String(e));
      sseReaderRef.current?.close();
      sseReaderRef.current = null;
      if (failedSid) clearStreamSnapshot(failedSid);
      agentRunningRef.current = false;
      setAgentRunning(false);
      setAgentPhase(null);
      dispatch({ type: "end" });
    }
  }, [isNew, newSessionCwd, newSessionModel, getPromptToolNames, thinkingLevel, session, data?.info?.cwd, agentRunning, connectEvents, onSessionCreated, buildDocumentAppendix, modelList, currentModel, prepareAgentSession, chatInputRef]);

  const handleAbort = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const abortingBash = bashRunningRef.current;
    agentRunningRef.current = false;
    setBashRunning(false);
    setBashLive(null);
    setAgentError(null);
    setAgentRunning(false);
    setAgentPhase(null);
    dispatch({ type: "end" });
    sseReaderRef.current?.close();
    sseReaderRef.current = null;
    clearStreamSnapshot(sid);
    invalidateCachedSession(sid);
    try {
      await sendAgentCommand(sid, { type: abortingBash ? "abort_bash" : "abort" });
      await loadSession(sid, false, false, true);
    } catch (e) {
      console.error("Failed to abort:", e);
      await loadSession(sid, false, false, true);
    } finally {
      if (abortingBash) {
        bashRunningRef.current = false;
        setBashRunning(false);
        setBashLive(null);
      }
    }
  }, [loadSession]);

  const handleBash = useCallback(async (command: string, excludeFromContext: boolean) => {
    const sid = sessionIdRef.current;
    const trimmed = command.trim();
    if (!sid || !trimmed) return;
    bashRunningRef.current = true;
    setBashRunning(true);
    setAgentError(null);
    setBashLive({ command: trimmed, output: "" });
    agentRunningRef.current = true;
    setAgentRunning(true);
    setAgentPhase({ kind: "running_tools", tools: [{ id: "bash", name: "bash", args: trimmed }] });
    try {
      await sendAgentCommand(sid, { type: "bash", command: trimmed, excludeFromContext });
    } catch (e) {
      setAgentError(e instanceof Error ? e.message : String(e));
    } finally {
      if (bashFlushTimerRef.current) {
        clearTimeout(bashFlushTimerRef.current);
        bashFlushTimerRef.current = null;
      }
      bashChunkBufferRef.current = "";
      bashRunningRef.current = false;
      setBashRunning(false);
      setBashLive(null);
      agentRunningRef.current = false;
      setAgentRunning(false);
      setAgentPhase(null);
      invalidateCachedSession(sid);
      await loadSession(sid, false, false, true);
    }
  }, [loadSession]);

  const handleFork = useCallback(async (entryId: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    setForkingEntryId(entryId);
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
        type: "fork",
        entryId,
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
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }, [data?.info?.cwd, session?.cwd, newSessionCwd, currentModel, thinkingLevel, getPromptToolNames, onSessionCreated]);

  const handleNavigate = useCallback(async (entryId: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    liveCompletedEntryIdsRef.current.delete(sid);
    invalidateCachedSession(sid);
    activeLeafIdRef.current = entryId;
    setActiveLeafId(entryId);
    await loadContext(sid, entryId);
  }, [loadContext]);

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    activeLeafIdRef.current = leafId;
    setActiveLeafId(leafId);
    const sid = sessionIdRef.current;
    if (!sid) return;
    liveCompletedEntryIdsRef.current.delete(sid);
    invalidateCachedSession(sid);
    await loadContext(sid, leafId);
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
      setAgentError(message);
    }
  }, [isNew, setNewSessionModel]);

  const handleCompact = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid || isCompacting) return;
    setIsCompacting(true);
    setCompactError(null);
    setCompactInfo(null);
    try {
      const result = await sendAgentCommand<{ tokensBefore?: number | null; tokensAfter?: number | null; reducedBy?: number | null }>(sid, { type: "compact" });
      if (result?.reducedBy != null) {
        setCompactInfo(`Compacted ~${result.tokensBefore ?? "?"} → ~${result.tokensAfter ?? "?"} tokens (−${result.reducedBy})`);
      }
      await loadSession(sid, true);
    } catch (e) {
      setCompactError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsCompacting(false);
    }
  }, [isCompacting, loadSession]);

  const handleSteer = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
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
    setMessages((prev) => [...prev, userMsg]);
    try {
      await sendAgentCommand(sid, {
        type: "steer",
        message: fullMessage,
        ...(piImages?.length ? { images: piImages } : {}),
      });
    } catch (e) {
      pendingLocalMessagesRef.current.delete(localId);
      console.error("Failed to steer:", e);
    }
  }, [buildDocumentAppendix, modelList, currentModel]);

  const handleFollowUp = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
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
    setMessages((prev) => [...prev, userMsg]);
    try {
      await sendAgentCommand(sid, {
        type: "follow_up",
        message: fullMessage,
        ...(piImages?.length ? { images: piImages } : {}),
      });
    } catch (e) {
      pendingLocalMessagesRef.current.delete(localId);
      console.error("Failed to follow up:", e);
    }
  }, [buildDocumentAppendix, modelList, currentModel]);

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

  const handleToolPresetChange = useCallback(async (preset: ToolPreset) => {
    setToolPresetState(preset);
    const toolNames = mergePresetAndMemoryTools(preset, memoryTools);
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
    const toolNames = mergePresetAndMemoryTools(toolPreset, tools);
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
    if (session) {
      sessionIdRef.current = session.id;

      // Skip full reload for sessions just created by handleSend — the SSE
      // is already active and state is managed by the streaming event flow.
      if (session.id === selfCreatedSessionIdRef.current) {
        selfCreatedSessionIdRef.current = null;
        // handleSend established this stream. The session effect now takes
        // ownership so later session switches still close it normally.
        return () => {
          if (completionSyncTimerRef.current) clearTimeout(completionSyncTimerRef.current);
          completionSyncTimerRef.current = null;
          sseReaderRef.current?.close();
          sseReaderRef.current = null;
          streamErrorUnregisterRef.current?.();
          streamErrorUnregisterRef.current = null;
        };
      }

      // Restore the running affordance immediately, but load the persisted
      // message baseline before replaying events. This prevents an active
      // session remount from showing only the current assistant turn.
      backgroundPreloadDoneRef.current = false;
      fullMessageCountRef.current = 0;
      const existingSnapshot = getStreamSnapshot(session.id);
      if (existingSnapshot?.phase === "active") {
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatch({ type: "start" });
      }

      void (async () => {
        const agentState = await loadSession(session.id, true, true, true);
        if (sessionIdRef.current !== session.id) return;
        await loadTools(session.id);
        void loadSlashCommands(session.id);
        if (agentState?.running) {
          // Always reconnect when agent is running. Replay closes the small
          // gap between reading the file and registering the live listener;
          // message_end handling is idempotent against the file baseline.
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase(agentPhaseFromRuntimeState(agentState.state));
          dispatch({ type: "start" });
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
          setAgentPhase(null);
          dispatch({ type: "end" });
          clearStreamSnapshot(session.id);
        } else if (!agentState && existingSnapshot?.phase === "active") {
          void reconcileAgentStateRef.current?.(session.id, "mount_state_load_failed");
        }
        if (agentState?.state) {
          if (agentState.state.isCompacting !== undefined) setIsCompacting(agentState.state.isCompacting);
          if (agentState.state.contextUsage !== undefined) setContextUsage(agentState.state.contextUsage ?? null);
          if (agentState.state.systemPrompt !== undefined) setSystemPrompt(agentState.state.systemPrompt ?? null);
          if (agentState.state.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(agentState.state.queuedMessages));
          if (Array.isArray(agentState.state.extensionStatuses)) setExtensionStatuses(agentState.state.extensionStatuses);
          if (Array.isArray(agentState.state.extensionWidgets)) setExtensionWidgets(agentState.state.extensionWidgets);
          if (agentState.state.isBashRunning) {
            bashRunningRef.current = true;
            setBashRunning(true);
            setAgentRunning(true);
            setAgentPhase({ kind: "running_tools", tools: [{ id: "bash", name: "bash" }] });
          }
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
      sseReaderRef.current?.close();
      sseReaderRef.current = null;
      streamErrorUnregisterRef.current?.();
      streamErrorUnregisterRef.current = null;
    };
  }, [connectEvents, loadSession, loadTools, loadSlashCommands, onBranchDataChange, session]);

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
        else void loadSession(sid, false, false, true);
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
          void loadSession(sid, false, false, true);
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
    if (messages.length > 0 && !suppressScrollRef.current) {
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
    }
  }, [messages.length, agentRunning, scrollToBottom, scrollUserMsgToTop]);

  // Load model list
  useEffect(() => {
    fetch("/api/models").then((r) => r.json()).then((d: { models: Record<string, string>; modelList?: ModelListItem[]; defaultModel?: { provider: string; modelId: string } | null; thinkingLevels?: Record<string, string[]>; thinkingLevelMaps?: Record<string, Record<string, string | null>> }) => {
      setModelNames(d.models);
      if (d.thinkingLevels) setModelThinkingLevels(d.thinkingLevels);
      if (d.thinkingLevelMaps) setModelThinkingLevelMaps(d.thinkingLevelMaps);
      if (d.modelList) {
        setModelList(d.modelList);
        if (isNew && d.modelList.length > 0) {
          const def = d.defaultModel;
          const match = def && d.modelList.find((m) => m.id === def.modelId && m.provider === def.provider);
          const selected = match
            ? { provider: match.provider, modelId: match.id }
            : { provider: d.modelList[0].provider, modelId: d.modelList[0].id };
          setNewSessionModel(selected);
        }
      }
    }).catch(() => {});
  }, [isNew, modelsRefreshKey, setNewSessionModel]);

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

  const respondToExtensionUi = useCallback(async (
    id: string,
    response: { value?: string } | { confirmed: boolean } | { cancelled: true },
  ) => {
    const sid = sessionIdRef.current;
    setExtensionDialog((current) => (current?.id === id ? null : current));
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "extension_ui_response", id, ...response });
    } catch (e) {
      setAgentError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const dismissExtensionNotice = useCallback((id: string) => {
    setExtensionNotices((prev) => prev.filter((item) => item.id !== id));
  }, []);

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

  return {
    // State
    data, loading, error, activeLeafId, messages, entryIds, streamState,
    agentRunning, modelNames, modelList, modelThinkingLevels, modelThinkingLevelMaps, newSessionModel, toolPreset, memoryTools, thinkingLevel,
    retryInfo, queuedMessages, extensionStatuses, extensionWidgets, extensionDialog, extensionNotices,
    bashLive, bashRunning,
    contextUsage, systemPrompt, forkingEntryId,
    isCompacting, compactError, compactInfo, currentModel, displayModel, sessionStats,
    agentPhase, agentError,
    isNew,
    // Refs
    sessionIdRef, sseReaderRef, messagesEndRef, scrollContainerRef,
    lastUserMsgRef, pendingScrollToUserRef, initialScrollDoneRef,
    // Actions
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handleAbortCompaction,
    handleToolPresetChange, handleMemoryToolsChange, handleThinkingLevelChange, handleClearQueue, handleBash, respondToExtensionUi, dismissExtensionNotice,
    loadTools, loadSlashCommands, slashCommands, setActiveLeafId, setData, setMessages,
    dispatch, setAgentRunning, setForkingEntryId,
    forkToNewSession,
    loadMoreMessages, hasMoreMessages, totalMessages, loadedMessagesCount,
    loadShadowedMessages,
    // Subscriptions
    handleAgentEventRef,
  };
}
