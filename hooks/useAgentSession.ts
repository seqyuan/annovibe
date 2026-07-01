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

function normalizeUserContentForKey(content: unknown): string {
  if (typeof content === "string") return `text:${content}`;
  if (!Array.isArray(content)) {
    try {
      return `other:${JSON.stringify(content)}`;
    } catch {
      return "other:";
    }
  }

  const normalized = content.map((block) => {
    if (!block || typeof block !== "object") return block;
    const record = block as Record<string, unknown>;
    if (record.type === "text") return { type: "text", text: record.text };
    if (record.type === "image") {
      const source = record.source && typeof record.source === "object" ? record.source as Record<string, unknown> : {};
      return {
        type: "image",
        mimeType: source.media_type ?? record.mimeType,
        data: source.data ?? record.data,
        url: source.url,
      };
    }
    return record;
  });

  try {
    return `blocks:${JSON.stringify(normalized)}`;
  } catch {
    return "blocks:";
  }
}

function getUserMessageKey(message: Partial<AgentMessage>): string | null {
  if (message.role !== "user") return null;
  return normalizeUserContentForKey((message as { content?: unknown }).content);
}

function getMessageKey(message: Partial<AgentMessage>): string | null {
  if (!message.role) return null;
  try {
    return `${message.role}:${JSON.stringify(message)}`;
  } catch {
    return null;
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

const PLAN_MODE_TOOL_NAMES = ["read", "bash", "grep", "find", "ls"];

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
  const pendingOptimisticUserMessagesRef = useRef<Map<string, number>>(new Map());
  const completedMessageKeysRef = useRef<Set<string>>(new Set());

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

  const markOptimisticUserMessage = useCallback((message: AgentMessage) => {
    const key = getUserMessageKey(message);
    if (!key) return;
    const pending = pendingOptimisticUserMessagesRef.current;
    pending.set(key, (pending.get(key) ?? 0) + 1);
  }, []);

  const consumeOptimisticUserMessage = useCallback((message: Partial<AgentMessage>) => {
    const key = getUserMessageKey(message);
    if (!key) return false;
    const pending = pendingOptimisticUserMessagesRef.current;
    const count = pending.get(key) ?? 0;
    if (count <= 0) return false;
    if (count === 1) pending.delete(key);
    else pending.set(key, count - 1);
    return true;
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

  const loadSession = useCallback(async (sid: string, showLoading = false, includeState = false) => {
    try {
      if (showLoading) setLoading(true);
      const url = includeState
        ? `/api/sessions/${encodeURIComponent(sid)}?includeState`
        : `/api/sessions/${encodeURIComponent(sid)}`;
      const res = await fetch(url);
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
      const d = await res.json() as SessionData & { agentState?: { running: boolean; state?: { isStreaming?: boolean; isCompacting?: boolean; contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null; systemPrompt?: string; thinkingLevel?: string; planMode?: PlanModeSnapshot } } };
      setData(d);
      setActiveLeafId(d.leafId);
      const fileMessages = d.context.messages;
      const fileMessageKeys = new Set(fileMessages.map(getMessageKey).filter((key): key is string => !!key));
      const fileUserKeys = new Set(fileMessages.map(getUserMessageKey).filter((key): key is string => !!key));
      for (const key of Array.from(pendingOptimisticUserMessagesRef.current.keys())) {
        if (fileUserKeys.has(key)) {
          pendingOptimisticUserMessagesRef.current.delete(key);
        }
      }
      setMessages((prev) => {
        const optimisticToKeep: AgentMessage[] = [];
        const keptCounts = new Map<string, number>();
        for (const msg of prev) {
          const key = getUserMessageKey(msg);
          if (!key || !pendingOptimisticUserMessagesRef.current.has(key) || fileUserKeys.has(key)) continue;
          const maxCount = pendingOptimisticUserMessagesRef.current.get(key) ?? 0;
          const keptCount = keptCounts.get(key) ?? 0;
          if (keptCount >= maxCount) continue;
          optimisticToKeep.push(msg);
          keptCounts.set(key, keptCount + 1);
        }
        return optimisticToKeep.length > 0 ? [...fileMessages, ...optimisticToKeep] : fileMessages;
      });
      setEntryIds(d.context.entryIds ?? []);
      completedMessageKeysRef.current = fileMessageKeys;
      setCurrentModelOverride(null);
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
  }, [onPlanModeState]);

  const loadContext = useCallback(async (sid: string, leafId: string | null) => {
    try {
      const url = leafId
        ? `/api/sessions/${encodeURIComponent(sid)}/context?leafId=${encodeURIComponent(leafId)}`
        : `/api/sessions/${encodeURIComponent(sid)}/context`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json() as { context: { messages: AgentMessage[]; entryIds: string[] } };
      setMessages(d.context.messages);
      setEntryIds(d.context.entryIds ?? []);
      pendingOptimisticUserMessagesRef.current.clear();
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

  const connectEvents = useCallback((sid: string, options: { replay?: boolean } = {}) => {
    // Close previous reader
    sseReaderRef.current?.close();
    sseReaderRef.current = null;

    const url = `/api/agent/${encodeURIComponent(sid)}/events${options.replay ? "?replay=1" : ""}`;

    // Mark stream active in global session manager
    ensureStreamActive(sid);

    const reader = createSSEReader({
      url,
      onEvent: (dataStr) => {
        try {
          const event = JSON.parse(dataStr) as AgentEvent;
          handleAgentEventRef.current?.(event);
        } catch {
          // ignore
        }
      },
      onStateChange: (state) => {
        // Sync connection state to idle watchdog
        setStreamConnectionState(sid, state);
      },
      reconnectBaseMs: 1000,
      reconnectMaxMs: 30_000,
    });

    sseReaderRef.current = reader;
    reader.connect();
  }, []);

  const reconcileAgentState = useCallback(async (sid: string, _reason = "manual") => {
    if (!sid || sessionIdRef.current !== sid) return;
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
    // Feed into global stream session manager (survives React remount).
    // Only do this when we have a valid session id — skip stale/late events.
    const sid = sessionIdRef.current;
    if (sid) applyAgentEvent(sid, event);

    switch (event.type) {
      case "agent_start":
        setAgentError(null);
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatch({ type: "start" });
        break;
      case "agent_end":
        agentRunningRef.current = false;
        sseReaderRef.current?.close();
        sseReaderRef.current = null;
        // Keep completed snapshot in global manager for remount recovery;
        // it will be replaced by the next agent_start or session switch.
        setAgentRunning(false);
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        if (sessionIdRef.current) {
          loadSession(sessionIdRef.current);
          fetch(`/api/agent/${encodeURIComponent(sessionIdRef.current)}`)
            .then((r) => r.json())
            .then((d: { running?: boolean; state?: { contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null; systemPrompt?: string; isCompacting?: boolean } }) => {
              if (d.running === false) {
                setAgentRunning(false);
                setAgentPhase(null);
                dispatch({ type: "end" });
              }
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
        const msg = event.message as Partial<AgentMessage> | undefined;
        if (msg) {
          const normalized = normalizeToolCalls(msg as AgentMessage);
          if (!completedMessageKeysRef.current.has(getMessageKey(normalized) ?? "")) {
            dispatch({ type: "update", message: normalized });
          }
        }
        setAgentPhase(null);
        break;
      }
      case "message_end": {
        const completed = event.message as AgentMessage | undefined;
        if (completed) {
          const normalized = normalizeToolCalls(completed);
          const messageKey = getMessageKey(normalized);
          const alreadyCompleted = !!messageKey && completedMessageKeysRef.current.has(messageKey);
          if (messageKey) completedMessageKeysRef.current.add(messageKey);
          if (!alreadyCompleted && !(normalized.role === "user" && consumeOptimisticUserMessage(normalized))) {
            setMessages((prev) => [...prev, normalized]);
          }
        }
        dispatch({ type: "reset" });
        setAgentPhase({ kind: "waiting_model" });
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
  }, [consumeOptimisticUserMessage, loadSession, onAgentEnd]);
  handleAgentEventRef.current = handleAgentEvent;

  const handleSend = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[], overrideToolNames?: string[]) => {
    if (!message.trim() && !images?.length && !documents?.length) return;
    if (agentRunning) return;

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
    markOptimisticUserMessage(userMsg);
    setMessages((prev) => [...prev, userMsg]);
    setAgentError(null);
    setAgentRunning(true);
    setAgentPhase({ kind: "waiting_model" });
    dispatch({ type: "start" });
    pendingScrollToUserRef.current = true;

    const currentModelInput = modelList.find(
      (m) => m.provider === currentModel?.provider && m.id === currentModel?.modelId,
    )?.input;
    // Only send images when the model's input array is empty/undefined or explicitly includes "image".
    // An explicit ["text"] declaration (e.g. DeepSeek) means the model does NOT support images.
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
        connectEvents(realId, { replay: true });
        streamErrorUnregisterRef.current?.();
        streamErrorUnregisterRef.current = registerStreamErrorCallback(realId, () => {
          if (sessionIdRef.current === realId) {
            setAgentRunning(false);
            setAgentPhase(null);
          }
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
        connectEvents(session.id);
        streamErrorUnregisterRef.current?.();
        streamErrorUnregisterRef.current = registerStreamErrorCallback(session.id, () => {
          if (sessionIdRef.current === session.id) {
            setAgentRunning(false);
            setAgentPhase(null);
          }
        });
        await sendAgentCommand(session.id, {
          type: "prompt",
          message: fullMessage,
          toolNames,
          planMode,
          ...(piImages?.length ? { images: piImages } : {}),
        });
      }
    } catch (e) {
      consumeOptimisticUserMessage(userMsg);
      console.error("Failed to send message:", e);
      setAgentError(e instanceof Error ? e.message : String(e));
      setAgentRunning(false);
      setAgentPhase(null);
      dispatch({ type: "end" });
    }
  }, [isNew, newSessionCwd, newSessionModel, getPromptToolNames, thinkingLevel, session, agentRunning, connectEvents, onSessionCreated, buildDocumentAppendix, consumeOptimisticUserMessage, markOptimisticUserMessage, planMode, modelList, currentModel]);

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
      await sendAgentCommand(sid, { type: "set_model", provider, modelId });
      setCurrentModelOverride({ provider, modelId });
    } catch (e) {
      console.error("Failed to set model:", e);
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
    const userMsg = { role: "user", content: `[steer] ${fullMessage}`, timestamp: Date.now() } as AgentMessage;
    markOptimisticUserMessage(userMsg);
    setMessages((prev) => [...prev, userMsg]);
    const currentModelInput = modelList.find(
      (m) => m.provider === currentModel?.provider && m.id === currentModel?.modelId,
    )?.input;
    const modelSupportsImages = !currentModelInput || currentModelInput.length === 0 || currentModelInput.includes("image");
    const piImages = modelSupportsImages
      ? images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }))
      : undefined;
    try {
      await sendAgentCommand(sid, {
        type: "steer",
        message: fullMessage,
        ...(piImages?.length ? { images: piImages } : {}),
      });
    } catch (e) {
      consumeOptimisticUserMessage(userMsg);
      console.error("Failed to steer:", e);
    }
  }, [buildDocumentAppendix, consumeOptimisticUserMessage, markOptimisticUserMessage, modelList, currentModel]);

  const handleFollowUp = useCallback(async (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const docRefs = buildDocumentAppendix(documents);
    const fullMessage = message.trim()
      ? (docRefs ? `${message}\n\nAttached document text:\n\n${docRefs}` : message)
      : (docRefs ? `Attached document text:\n\n${docRefs}` : "");
    const userMsg = { role: "user", content: fullMessage, timestamp: Date.now() } as AgentMessage;
    markOptimisticUserMessage(userMsg);
    setMessages((prev) => [...prev, userMsg]);
    const currentModelInput = modelList.find(
      (m) => m.provider === currentModel?.provider && m.id === currentModel?.modelId,
    )?.input;
    const modelSupportsImages = !currentModelInput || currentModelInput.length === 0 || currentModelInput.includes("image");
    const piImages = modelSupportsImages
      ? images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }))
      : undefined;
    try {
      await sendAgentCommand(sid, {
        type: "follow_up",
        message: fullMessage,
        ...(piImages?.length ? { images: piImages } : {}),
      });
    } catch (e) {
      consumeOptimisticUserMessage(userMsg);
      console.error("Failed to follow up:", e);
    }
  }, [buildDocumentAppendix, consumeOptimisticUserMessage, markOptimisticUserMessage, modelList, currentModel]);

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

      // Fast path: if global stream snapshot says this session is active,
      // restore running state immediately (survives React remount / hot reload).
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
  // This keeps the current device in sync when another browser tab or device
  // modifies the same .jsonl session file.
  useEffect(() => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const timer = window.setInterval(() => {
      if (!agentRunningRef.current) {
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
    if (messages.length > 0) {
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
    // Subscriptions
    handleAgentEventRef,
  };
}
