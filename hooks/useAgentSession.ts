"use client";

import { useState, useCallback, useRef, useEffect, useReducer } from "react";
import type { AgentMessage, SessionInfo, SessionTreeNode } from "@/lib/types";
import type { PlanModeSnapshot } from "@/lib/plan-mode";
import { normalizeToolCalls } from "@/lib/normalize";
import { sendAgentCommand } from "@/lib/agent-client";
import { uploadChatImages, imageContentFromUpload } from "@/lib/image-upload-client";
import { createSSEReader, type SSEReaderHandle } from "@/lib/sse-reader";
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
  };
}

interface StreamingState {
  isStreaming: boolean;
  streamingMessage: Partial<AgentMessage> | null;
}

type StreamAction =
  | { type: "start" }
  | { type: "update"; message: Partial<AgentMessage> }
  | { type: "end" }
  | { type: "reset" };

export type ModelListItem = {
  id: string;
  name: string;
  provider: string;
  input?: string[];
};

function streamReducer(state: StreamingState, action: StreamAction): StreamingState {
  switch (action.type) {
    case "start":
      return { isStreaming: true, streamingMessage: null };
    case "update":
      return { isStreaming: true, streamingMessage: action.message };
    case "end":
    case "reset":
      return { isStreaming: false, streamingMessage: null };
    default:
      return state;
  }
}


interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

export type AgentPhase =
  | { kind: "waiting_model" }
  | { kind: "running_tools"; tools: { id: string; name: string; args?: string }[] }
  | null;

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

/** Generate a locally-unique ID. Falls back when crypto.randomUUID is not available (HTTP). */
function generateLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback for non-secure contexts (HTTP) — sufficient for in-session uniqueness
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}-${Math.random().toString(36).slice(2, 11)}`;
}

const PLAN_MODE_TOOL_NAMES = ["read", "bash", "grep", "find", "ls"];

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

export interface UseAgentSessionOptions {
  session: SessionInfo | null;
  newSessionCwd: string | null;
  planMode?: boolean;
  onAgentEnd?: () => void;
  onSessionCreated?: (session: SessionInfo) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => void;
  setNewSessionModel?: (model: { provider: string; modelId: string } | null) => void;
  setToolPreset?: (preset: ToolPreset) => void;
  setMemoryTools?: (tools: MemoryToolName[]) => void;
  onPlanModeState?: (snapshot: PlanModeSnapshot) => void;
}

export type ThinkingLevelOption = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

function isThinkingLevelOption(value: string): value is ThinkingLevelOption {
  return value === "auto" || value === "off" || value === "minimal" || value === "low"
    || value === "medium" || value === "high" || value === "xhigh";
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  insertIfEmpty: (content: string) => void;
  addImages: (files: File[]) => void;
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
    session, newSessionCwd, planMode = false, onAgentEnd, onSessionCreated, onSessionForked,
    modelsRefreshKey, onBranchDataChange, onPlanModeState,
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
  const [streamState, dispatch] = useReducer(streamReducer, { isStreaming: false, streamingMessage: null });
  const [agentRunning, setAgentRunning] = useState(false);
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  const [modelList, setModelList] = useState<ModelListItem[]>([]);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [modelThinkingLevelMaps, setModelThinkingLevelMaps] = useState<Record<string, Record<string, string | null>>>({});
  const [newSessionModel, setNewSessionModelState] = useState<{ provider: string; modelId: string } | null>(null);
  const [toolPreset, setToolPreset] = useState<ToolPreset>("full");
  const [memoryTools, setMemoryTools] = useState<MemoryToolName[]>([...MEMORY_TOOL_NAMES]);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevelOption>("auto");
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>(null);
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null } | null>(null);
  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);
  const [currentModelOverride, setCurrentModelOverride] = useState<{ provider: string; modelId: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [isCompacting, setIsCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(null);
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
  const activeLeafIdRef = useRef<string | null>(null);
  // Tracks session ids created by this component's handleSend — prevents
  // the mount effect from reloading a session we're already streaming.
  const selfCreatedSessionIdRef = useRef<string | null>(null);
  // Monotonically increasing run id — guards against stale SSE events
  // and reconciliation responses from a previous run after a new one started.
  const promptRunIdRef = useRef(0);
  // Timestamp of the last SSE event (any type, including heartbeat).
  // Used by the auto-refresh interval to detect stale connections where
  // agentRunningRef is still true but no events have arrived for >45s.
  const lastSseEventAtRef = useRef<number>(0);
  // Suppress scroll-to-bottom during background message preloads.
  const suppressScrollRef = useRef(false);
  // Tracks the full message count from the initial includeState load.
  // Prevents the 15s auto-refresh (limit=50) from truncating the list.
  const fullMessageCountRef = useRef(0);
  // Prevents duplicate background preload triggers.
  const backgroundPreloadDoneRef = useRef(false);

  // Keep activeLeafIdRef in sync so callbacks always read the latest leafId
  useEffect(() => {
    activeLeafIdRef.current = activeLeafId;
  }, [activeLeafId]);

  const setNewSessionModel = opts.setNewSessionModel ?? setNewSessionModelState;
  const setToolPresetState = opts.setToolPreset ?? setToolPreset;
  const setMemoryToolsState = opts.setMemoryTools ?? setMemoryTools;

  const currentModel = currentModelOverride ?? data?.context.model ?? pendingModel ?? null;
  const displayModel = isNew ? newSessionModel : currentModel;

  const getPromptToolNames = useCallback(() => (
    planMode ? PLAN_MODE_TOOL_NAMES : mergePresetAndMemoryTools(toolPreset, memoryTools)
  ), [memoryTools, planMode, toolPreset]);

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
    let cost = 0;
    for (const msg of messages) {
      if (msg.role !== "assistant") continue;
      const u = (msg as import("@/lib/types").AssistantMessage).usage;
      if (!u) continue;
      tokens.input += u.input ?? 0;
      tokens.output += u.output ?? 0;
      tokens.cacheRead += u.cacheRead ?? 0;
      tokens.cacheWrite += u.cacheWrite ?? 0;
      cost += u.cost?.total ?? 0;
    }
    const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    return total > 0 ? { tokens, cost } : null;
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
          const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}?limit=${limit}&offset=${offset}`);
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
          setEntryIds((prev) => [...olderEntryIds, ...prev]);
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

  const loadSession = useCallback(async (sid: string, showLoading = false, includeState = false) => {
    try {
      if (showLoading) setLoading(true);

      // Fast path: restore from in-memory cache for non-state loads.
      // This gives instant display when switching back to a recently-viewed session.
      if (!includeState && !agentRunningRef.current) {
        const cached = getCachedSession(sid);
        if (cached) {
          setTotalMessages(cached.totalMessages);
          setHasMoreMessages(cached.hasMore);
          setLoadedMessagesCount(cached.loadedMessagesCount);
          setMessages(cached.messages);
          setEntryIds(cached.entryIds);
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
        ? `/api/sessions/${encodeURIComponent(sid)}?includeState`
        : `/api/sessions/${encodeURIComponent(sid)}?limit=50&offset=0`;
      // Guard against server hang: abort after 30s so the loading spinner
      // doesn't stay on screen forever when the server is under heavy I/O.
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      const res = await fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timeout));
      if (sessionIdRef.current && sessionIdRef.current !== sid) return null;
      if (res.status === 404) {
        if (showLoading) {
          setData(null);
          setActiveLeafId(null);
          setMessages([]);
          setError(null);
        }
        return null;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json() as SessionData & { agentState?: { running: boolean; state?: { isStreaming?: boolean; isCompacting?: boolean; contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null; systemPrompt?: string; thinkingLevel?: string; planMode?: PlanModeSnapshot } }; totalMessages?: number; hasMore?: boolean };
      if (!includeState) {
        setTotalMessages(d.totalMessages ?? d.context.messages.length);
        setHasMoreMessages(d.hasMore ?? false);
        setLoadedMessagesCount(d.context.messages.length);
      }
      setData(d);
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
      // When the agent is actively running, skip overwriting messages from the file —
      // the SSE stream manages live message state. Loading from the file mid-stream
      // would wipe streaming content and cause a visible flicker on mount.
      if (!agentRunningRef.current) {
        const fileEntryIds = d.context.entryIds ?? [];
        const pendingForDisplay = [...pendingLocalMessagesRef.current.values()]
          .filter((p) => pendingBelongsToContext(p, sid, fileEntryIds))
          .map((p) => p.message);
        const finalMessages = pendingForDisplay.length > 0 ? [...fileMessages, ...pendingForDisplay] : fileMessages;
        const finalEntryIds = fileEntryIds;

        // Guard against the 15s auto-refresh (limit=50) truncating a full
        // message list that was already loaded via includeState on mount.
        const newCount = finalMessages.length;
        if (!includeState && fullMessageCountRef.current > newCount) {
          // We already have more messages — keep them, just update metadata.
          setTotalMessages(d.totalMessages ?? d.context.messages.length);
          setHasMoreMessages(d.hasMore ?? false);
        } else {
          setMessages(finalMessages);
          setEntryIds(finalEntryIds);
          if (includeState) {
            fullMessageCountRef.current = newCount;
          } else {
            fullMessageCountRef.current = Math.max(fullMessageCountRef.current, newCount);
          }
        }

        // Cache for fast restore on session switch-back
        if (!includeState) {
          setCachedSession(sid, {
            sessionId: sid,
            leafId: d.leafId,
            messages: finalMessages,
            entryIds: finalEntryIds,
            totalMessages: d.totalMessages ?? d.context.messages.length,
            hasMore: d.hasMore ?? false,
            loadedMessagesCount: d.context.messages.length,
          });
        }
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
      if (d.agentState?.state?.planMode) onPlanModeState?.(d.agentState.state.planMode);
      return d.agentState ?? null;
    } catch (e) {
      setError(String(e));
      return null;
    } finally {
      if (showLoading) setLoading(false);
    }
  }, [onPlanModeState, backgroundPreloadAll]);

  const loadMoreLockRef = useRef(false);
  const loadMoreMessages = useCallback(async () => {
    if (loadMoreLockRef.current) return;
    loadMoreLockRef.current = true;
    const sid = sessionIdRef.current;
    if (!sid) { loadMoreLockRef.current = false; return; }
    const offset = loadedMessagesCount;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}?limit=50&offset=${offset}`);
      if (!res.ok) return;
      const d = await res.json() as {
        context: { messages: AgentMessage[]; entryIds: string[] };
        totalMessages?: number;
        hasMore?: boolean;
      };
      const olderMessages = d.context.messages;
      const olderEntryIds = d.context.entryIds ?? [];
      setMessages((prev) => [...olderMessages, ...prev]);
      setEntryIds((prev) => [...olderEntryIds, ...prev]);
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

  const loadContext = useCallback(async (sid: string, leafId: string | null) => {
    try {
      const url = leafId
        ? `/api/sessions/${encodeURIComponent(sid)}/context?leafId=${encodeURIComponent(leafId)}`
        : `/api/sessions/${encodeURIComponent(sid)}/context`;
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

  const connectEvents = useCallback((sid: string, options: { replay?: boolean; requireConnected?: boolean; timeoutMs?: number } = {}): Promise<void> => {
    sseReaderRef.current?.close();
    sseReaderRef.current = null;

    const url = `/api/agent/${encodeURIComponent(sid)}/events${options.replay ? "?replay=1" : ""}`;
    ensureStreamActive(sid);

    return new Promise<void>((resolve, reject) => {
      let settled = false;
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
            handleAgentEventRef.current?.(event);
          } catch {
            // ignore
          }
        },
        onStateChange: (state) => {
          setStreamConnectionState(sid, state);
          if (options.requireConnected && state === "error") {
            settle(new Error("Failed to connect event stream"));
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
        state?: {
          contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
          systemPrompt?: string;
          isCompacting?: boolean;
          thinkingLevel?: string;
          planMode?: PlanModeSnapshot;
        };
      };
      if (sessionIdRef.current !== sid) return;
      // A slow response can straddle a run boundary — everything in it is stale.
      if (promptRunIdRef.current !== runId) return;

      if (d.running) {
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase((prev) => prev ?? { kind: "waiting_model" });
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
        await loadSession(sid);
      }

      if (d.state?.contextUsage !== undefined) setContextUsage(d.state.contextUsage ?? null);
      if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
      if (d.state?.isCompacting !== undefined) setIsCompacting(d.state.isCompacting);
      if (d.state?.thinkingLevel !== undefined) setThinkingLevel((d.state.thinkingLevel as ThinkingLevelOption) ?? "auto");
      if (d.state?.planMode !== undefined) onPlanModeState?.(d.state.planMode);
    } catch {
      // Keep local state; a later focus/interval/event reconnect will retry.
    }
  }, [connectEvents, loadSession, onPlanModeState]);

  useEffect(() => {
    reconcileAgentStateRef.current = reconcileAgentState;
  }, [reconcileAgentState]);

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [agentRunning]);

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    lastSseEventAtRef.current = Date.now();
    const sid = sessionIdRef.current;
    if (sid) applyAgentEvent(sid, event);

    switch (event.type) {
      case "agent_start":
        setAgentError(null);
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatch({ type: "start" });
        break;
      case "agent_end":
        agentRunningRef.current = false;
        sseReaderRef.current?.close();
        sseReaderRef.current = null;
        setAgentRunning(false);
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        // Fetch agent state for context-usage / compaction — no need to
        // reload messages from file; the SSE stream already delivered them
        // via message_end.  The auto-refresh interval will sync if needed.
        if (sessionIdRef.current) {
          fetch(`/api/agent/${encodeURIComponent(sessionIdRef.current)}`)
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
      case "message_start":
      case "message_update": {
        // Ignore streaming events arriving after this run already finished
        // (e.g. SSE data buffered while the tab was frozen).
        if (!agentRunningRef.current) break;
        const msg = event.message as Partial<AgentMessage> | undefined;
        if (msg?.role === "user") break;
        if (msg) {
          dispatch({ type: "update", message: normalizeToolCalls(msg as AgentMessage) });
        }
        setAgentPhase(null);
        break;
      }
      case "message_end": {
        // Same late-event guard: after reconciliation finished this run,
        // loadSession already loaded this message — appending again would duplicate.
        if (!agentRunningRef.current) break;
        const completed = event.message as AgentMessage | undefined;
        if (completed && completed.role !== "user") {
          setMessages((prev) => [...prev, normalizeToolCalls(completed)]);
        }
        dispatch({ type: "reset" });
        setAgentPhase({ kind: "waiting_model" });
        break;
      }
      case "prompt_done":
        // Fast completion signal from the server — prompt promise resolved.
        if (!agentRunningRef.current) break;
        void reconcileAgentState(sessionIdRef.current ?? "", "prompt_done");
        break;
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
      case "auto_retry_start":
        setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "auto_retry_end":
        setRetryInfo(null);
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
  }, [loadSession, onAgentEnd]);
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
            planMode,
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
        lastSseEventAtRef.current = Date.now();
        // Start SSE in parallel with the prompt — don't block on the
        // 'connected' event. If SSE is slow, the auto-refresh interval
        // will recover by loading from the session file.
        void connectEvents(realId);
        await sendAgentCommand(realId, {
          type: "prompt",
          message: fullMessage,
          toolNames,
          planMode,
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
        lastSseEventAtRef.current = Date.now();
        // Start SSE in parallel with the prompt — don't block on the
        // 'connected' event. If SSE is slow, the auto-refresh interval
        // will recover by loading from the session file.
        void connectEvents(session.id);
        await sendAgentCommand(session.id, {
          type: "prompt",
          message: fullMessage,
          toolNames,
          planMode,
          ...(piImages?.length ? { images: piImages } : {}),
        });
      }
    } catch (e) {
      pendingLocalMessagesRef.current.delete(localId);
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
      setAgentError(e instanceof Error ? e.message : String(e));
      agentRunningRef.current = false;
      setAgentRunning(false);
      setAgentPhase(null);
      dispatch({ type: "end" });
    }
  }, [isNew, newSessionCwd, newSessionModel, getPromptToolNames, thinkingLevel, session, data?.info?.cwd, agentRunning, connectEvents, onSessionCreated, buildDocumentAppendix, planMode, modelList, currentModel, prepareAgentSession]);

  const handleAbort = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    agentRunningRef.current = false;
    setAgentError(null);
    setAgentRunning(false);
    setAgentPhase(null);
    dispatch({ type: "end" });
    sseReaderRef.current?.close();
    sseReaderRef.current = null;
    clearStreamSnapshot(sid);
    try {
      await sendAgentCommand(sid, { type: "abort" });
      await loadSession(sid);
    } catch (e) {
      console.error("Failed to abort:", e);
      await loadSession(sid);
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

  const handleNavigate = useCallback(async (entryId: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    sendAgentCommand(sid, { type: "navigate_tree", targetId: entryId }).catch(() => {});
    setActiveLeafId(entryId);
    await loadContext(sid, entryId);
  }, [loadContext]);

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    setActiveLeafId(leafId);
    const sid = sessionIdRef.current;
    if (!sid) return;
    await loadContext(sid, leafId);
    if (leafId) {
      sendAgentCommand(sid, { type: "navigate_tree", targetId: leafId }).catch(() => {});
    }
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
    try {
      await sendAgentCommand(sid, { type: "compact" });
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
        return () => {
          // SSE lifecycle is managed by handleSend, not this mount effect.
          selfCreatedSessionIdRef.current = null;
        };
      }

      // Fast path: if global stream snapshot says this session is active,
      // restore running state immediately (survives React remount / hot reload).
      backgroundPreloadDoneRef.current = false;
      fullMessageCountRef.current = 0;
      const existingSnapshot = getStreamSnapshot(session.id);
      if (existingSnapshot?.phase === "active") {
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatch({ type: "start" });
        connectEvents(session.id, { replay: true });
      }

      void (async () => {
        const agentState = await loadSession(session.id, true, true);
        if (sessionIdRef.current !== session.id) return;
        await loadTools(session.id);
        if (agentState?.running) {
          // Always reconnect when agent is running — not just when isStreaming.
          // During tool execution isStreaming is false, but the agent is still
          // active and we need to receive tool_result / agent_end events.
          if (!existingSnapshot || existingSnapshot.phase !== "active") {
            // Fast path didn't connect yet — do it now.
            setAgentRunning(true);
            setAgentPhase({ kind: "waiting_model" });
            dispatch({ type: "start" });
            connectEvents(session.id, { replay: true });
          }
          // Register idle watchdog callback — sets agentRunning=false when stream stalls
          streamErrorUnregisterRef.current?.();
          streamErrorUnregisterRef.current = registerStreamErrorCallback(session.id, () => {
            if (sessionIdRef.current === session.id) {
              setAgentRunning(false);
              setAgentPhase(null);
            }
          });
        }
        if (agentState?.state) {
          if (agentState.state.isCompacting !== undefined) setIsCompacting(agentState.state.isCompacting);
          if (agentState.state.contextUsage !== undefined) setContextUsage(agentState.state.contextUsage ?? null);
          if (agentState.state.systemPrompt !== undefined) setSystemPrompt(agentState.state.systemPrompt ?? null);
          if (agentState.state.thinkingLevel !== undefined) setThinkingLevel((agentState.state.thinkingLevel as ThinkingLevelOption) ?? "auto");
          if (agentState.state.planMode !== undefined) onPlanModeState?.(agentState.state.planMode);
        }
      })();
    }
    return () => {
      sseReaderRef.current?.close();
      sseReaderRef.current = null;
      streamErrorUnregisterRef.current?.();
      streamErrorUnregisterRef.current = null;
    };
  }, [connectEvents, loadSession, loadTools, onBranchDataChange, onPlanModeState, session]);

  // Mobile browsers can suspend network connections while backgrounded. When returning
  // to the foreground, reconcile against server truth so missed agent_end events
  // do not leave agentRunningRef stuck true forever.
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
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", check);
    };
  }, [reconcileAgentState]);

  // Auto-refresh session messages every 15 seconds when agent is idle.
  // Also detects stale SSE connections: if the agent appears to be running
  // but no SSE event (including heartbeats) has arrived for 45s, forces a
  // reload from the session file. This prevents the UI from being stuck in
  // "waiting for model" when the SSE stream silently disconnects.
  useEffect(() => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const timer = window.setInterval(() => {
      if (!agentRunningRef.current) {
        loadSession(sid);
      } else if (lastSseEventAtRef.current > 0 && Date.now() - lastSseEventAtRef.current > 45_000) {
        // SSE stream is stale — tear down running state and recover from file.
        agentRunningRef.current = false;
        setAgentRunning(false);
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        sseReaderRef.current?.close();
        sseReaderRef.current = null;
        clearStreamSnapshot(sid);
        loadSession(sid);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [loadSession]);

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

  return {
    // State
    data, loading, error, activeLeafId, messages, entryIds, streamState,
    agentRunning, modelNames, modelList, modelThinkingLevels, modelThinkingLevelMaps, newSessionModel, toolPreset, memoryTools, thinkingLevel,
    retryInfo, contextUsage, systemPrompt, forkingEntryId,
    isCompacting, compactError, currentModel, displayModel, sessionStats,
    agentPhase, agentError,
    isNew,
    // Refs
    sessionIdRef, sseReaderRef, messagesEndRef, scrollContainerRef,
    lastUserMsgRef, pendingScrollToUserRef, initialScrollDoneRef,
    // Actions
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handleAbortCompaction,
    handleToolPresetChange, handleMemoryToolsChange, handleThinkingLevelChange, loadTools, setActiveLeafId, setData, setMessages,
    dispatch, setAgentRunning, setForkingEntryId,
    loadMoreMessages, hasMoreMessages, totalMessages, loadedMessagesCount,
    // Subscriptions
    handleAgentEventRef,
  };
}
