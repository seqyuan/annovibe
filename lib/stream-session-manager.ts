/**
 * Client-side stream session manager — survives React remounts / session switches.
 *
 * Accumulates agent events into an immutable snapshot stored on globalThis,
 * so React hot-reload and component unmount/remount don't lose streaming state.
 *
 * Adapted from annodex's stream-session-manager pattern.
 */
import type { AgentMessage, AssistantContentBlock, AssistantMessage, ToolCallContent, ToolResultMessage } from "./types";

// ============================================================================
// Constants
// ============================================================================

/** How long without any event (including heartbeats) before the stream is dead. */
const STREAM_IDLE_TIMEOUT_MS = 180_000; // 3 min
const IDLE_CHECK_INTERVAL_MS = 10_000;
/** Minimum interval between text-delta snapshot publishes (throttle). */
const TEXT_THROTTLE_MS = 100;

export type StreamPhase = "idle" | "active" | "completed" | "error";

export interface StreamToolCall extends ToolCallContent {
  startedAt: number;
  endedAt?: number;
}

export interface StreamSnapshot {
  sessionId: string;
  phase: StreamPhase;
  startedAt: number | null;
  lastEventAt: number | null;
  lastHeartbeatAt: number | null;
  reconnectCount: number;
  lastSyncReason: string | null;
  accumulatedText: string;
  toolCalls: StreamToolCall[];
  toolResults: ToolResultMessage[];
  statusText: string | null;
  streamingMessage: Partial<AssistantMessage> | null;
  isStreaming: boolean;
  error: string | null;
}

export type StreamEvent =
  | { type: "snapshot-updated"; snapshot: StreamSnapshot }
  | { type: "completed"; snapshot: StreamSnapshot }
  | { type: "error"; snapshot: StreamSnapshot };

export type StreamListener = (event: StreamEvent) => void;

export type StreamErrorCallback = (sessionId: string, reason: string) => void;

export type ConnectionState = "idle" | "connecting" | "connected" | "closed" | "error";

interface ActiveStream {
  snapshot: StreamSnapshot;
  accumulatedText: string;
  toolCalls: Map<string, StreamToolCall>;
  toolResults: Map<string, ToolResultMessage>;
  toolProgressTimer: ReturnType<typeof setInterval> | null;
  activeToolId: string | null;
  textThrottleTimer: ReturnType<typeof setTimeout> | null;
  textDirty: boolean;
  idleCheckTimer: ReturnType<typeof setInterval> | null;
  connectionState: ConnectionState;
}

// ============================================================================
// Global state
// ============================================================================

const GLOBAL_STREAMS_KEY = "__annovibeStreamSessions__" as const;
const GLOBAL_LISTENERS_KEY = "__annovibeStreamListeners__" as const;
const GLOBAL_ERROR_CALLBACK_KEY = "__annovibeStreamErrorCallbacks__" as const;

function getStreamsMap(): Map<string, ActiveStream> {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_STREAMS_KEY]) g[GLOBAL_STREAMS_KEY] = new Map<string, ActiveStream>();
  return g[GLOBAL_STREAMS_KEY] as Map<string, ActiveStream>;
}

function getListenersMap(): Map<string, Set<StreamListener>> {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_LISTENERS_KEY]) g[GLOBAL_LISTENERS_KEY] = new Map<string, Set<StreamListener>>();
  return g[GLOBAL_LISTENERS_KEY] as Map<string, Set<StreamListener>>;
}

function getErrorCallbacksMap(): Map<string, StreamErrorCallback> {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_ERROR_CALLBACK_KEY]) g[GLOBAL_ERROR_CALLBACK_KEY] = new Map<string, StreamErrorCallback>();
  return g[GLOBAL_ERROR_CALLBACK_KEY] as Map<string, StreamErrorCallback>;
}

// ============================================================================
// Snapshot factory
// ============================================================================

function emptySnapshot(sessionId: string): StreamSnapshot {
  return {
    sessionId,
    phase: "idle",
    startedAt: null,
    lastEventAt: null,
    lastHeartbeatAt: null,
    reconnectCount: 0,
    lastSyncReason: null,
    accumulatedText: "",
    toolCalls: [],
    toolResults: [],
    statusText: null,
    streamingMessage: null,
    isStreaming: false,
    error: null,
  };
}

// ============================================================================
// Emit
// ============================================================================

function emit(sessionId: string, event: StreamEvent): void {
  for (const listener of getListenersMap().get(sessionId) ?? []) {
    try { listener(event); } catch { /* ignore */ }
  }
}

// ============================================================================
// Snapshot derivation
// ============================================================================

function buildStreamingBlocks(stream: ActiveStream): AssistantContentBlock[] {
  const blocks: AssistantContentBlock[] = [];
  for (const tool of stream.toolCalls.values()) {
    blocks.push({ type: "toolCall", toolCallId: tool.toolCallId, toolName: tool.toolName, input: tool.input ?? {} });
  }
  const text = stream.accumulatedText.trim();
  if (text) blocks.push({ type: "text", text });
  return blocks;
}

function deriveStatusText(stream: ActiveStream): string | null {
  if (stream.activeToolId) {
    const tool = stream.toolCalls.get(stream.activeToolId);
    if (tool) {
      const elapsed = Math.max(0, Math.floor((Date.now() - tool.startedAt) / 1000));
      return `Running ${tool.toolName || "tool"}… (${elapsed}s)`;
    }
  }
  if (stream.accumulatedText.trim()) return "Generating response…";
  if (stream.toolCalls.size > 0) return "Finishing tool results…";
  return null;
}

// ============================================================================
// Throttled text snapshot
// ============================================================================

function flushTextThrottle(stream: ActiveStream): void {
  if (stream.textThrottleTimer) {
    clearTimeout(stream.textThrottleTimer);
    stream.textThrottleTimer = null;
  }
  if (stream.textDirty) {
    stream.textDirty = false;
    publishSnapshotCore(stream);
  }
}

function publishSnapshot(stream: ActiveStream, bypassThrottle = false): void {
  const now = Date.now();
  stream.snapshot.lastEventAt = now;

  if (!bypassThrottle) {
    stream.textDirty = true;
    if (!stream.textThrottleTimer) {
      stream.textThrottleTimer = setTimeout(() => {
        stream.textThrottleTimer = null;
        if (stream.textDirty) {
          stream.textDirty = false;
          publishSnapshotCore(stream);
        }
      }, TEXT_THROTTLE_MS);
    }
    return;
  }
  flushTextThrottle(stream);
  publishSnapshotCore(stream);
}

function publishSnapshotCore(stream: ActiveStream, phaseOverride?: StreamPhase): void {
  const now = Date.now();
  const blocks = buildStreamingBlocks(stream);
  const isActive = (phaseOverride ?? stream.snapshot.phase) === "active";
  stream.snapshot = {
    ...stream.snapshot,
    phase: phaseOverride ?? stream.snapshot.phase,
    lastEventAt: now,
    accumulatedText: stream.accumulatedText,
    toolCalls: [...stream.toolCalls.values()],
    toolResults: [...stream.toolResults.values()],
    statusText: isActive ? deriveStatusText(stream) : stream.snapshot.statusText,
    streamingMessage: isActive && blocks.length > 0
      ? { role: "assistant", content: blocks }
      : null,
    isStreaming: isActive,
  };
  emit(stream.snapshot.sessionId, { type: "snapshot-updated", snapshot: stream.snapshot });
}

// ============================================================================
// Idle watchdog
// ============================================================================

function startIdleWatchdog(stream: ActiveStream): void {
  stopIdleWatchdog(stream);
  stream.idleCheckTimer = setInterval(() => {
    if (stream.connectionState !== "connected") return; // pause during reconnect
    const lastEvent = stream.snapshot.lastEventAt ?? 0;
    const lastHeartbeat = stream.snapshot.lastHeartbeatAt ?? 0;
    const lastActivity = Math.max(lastEvent, lastHeartbeat);
    if (Date.now() - lastActivity >= STREAM_IDLE_TIMEOUT_MS) {
      clearToolProgressTimer(stream);
      flushTextThrottle(stream);
      const reason = "Stream idle timeout — no activity for 180s.";
      stream.snapshot = {
        ...stream.snapshot,
        phase: "error",
        isStreaming: false,
        streamingMessage: null,
        statusText: null,
        error: reason,
      };
      stopIdleWatchdog(stream);
      emit(stream.snapshot.sessionId, { type: "error", snapshot: stream.snapshot });
      const cb = getErrorCallbacksMap().get(stream.snapshot.sessionId);
      if (cb) {
        try { cb(stream.snapshot.sessionId, reason); } catch { /* ignore */ }
      }
    }
  }, IDLE_CHECK_INTERVAL_MS);
}

function stopIdleWatchdog(stream: ActiveStream): void {
  if (stream.idleCheckTimer) {
    clearInterval(stream.idleCheckTimer);
    stream.idleCheckTimer = null;
  }
}

function clearToolProgressTimer(stream: ActiveStream): void {
  if (stream.toolProgressTimer) {
    clearInterval(stream.toolProgressTimer);
    stream.toolProgressTimer = null;
  }
}

function startToolProgressTimer(stream: ActiveStream): void {
  clearToolProgressTimer(stream);
  if (!stream.activeToolId) return;
  stream.toolProgressTimer = setInterval(() => publishSnapshot(stream, true), 1000);
}

// ============================================================================
// Public API
// ============================================================================

function getOrCreateStream(sessionId: string): ActiveStream {
  const map = getStreamsMap();
  let stream = map.get(sessionId);
  if (!stream) {
    stream = {
      snapshot: emptySnapshot(sessionId),
      accumulatedText: "",
      toolCalls: new Map(),
      toolResults: new Map(),
      toolProgressTimer: null,
      activeToolId: null,
      textThrottleTimer: null,
      textDirty: false,
      connectionState: "idle",
      idleCheckTimer: null,
    };
    map.set(sessionId, stream);
  }
  return stream;
}

export function getStreamSnapshot(sessionId: string): StreamSnapshot | null {
  const stream = getStreamsMap().get(sessionId);
  if (!stream || stream.snapshot.phase === "idle") return null;
  return stream.snapshot;
}

export function subscribeStream(sessionId: string, listener: StreamListener): () => void {
  const map = getListenersMap();
  if (!map.has(sessionId)) map.set(sessionId, new Set());
  map.get(sessionId)!.add(listener);
  const existing = getStreamSnapshot(sessionId);
  if (existing) listener({ type: "snapshot-updated", snapshot: existing });
  return () => {
    map.get(sessionId)?.delete(listener);
  };
}

export function registerStreamErrorCallback(sessionId: string, cb: StreamErrorCallback): () => void {
  const map = getErrorCallbacksMap();
  map.set(sessionId, cb);
  return () => {
    if (map.get(sessionId) === cb) map.delete(sessionId);
  };
}

export function clearStreamSnapshot(sessionId: string): void {
  const map = getStreamsMap();
  const stream = map.get(sessionId);
  if (stream) {
    clearToolProgressTimer(stream);
    stopIdleWatchdog(stream);
    flushTextThrottle(stream);
  }
  map.delete(sessionId);
}

export function markStreamReconnect(sessionId: string): void {
  const stream = getStreamsMap().get(sessionId);
  if (!stream) return;
  stream.snapshot = {
    ...stream.snapshot,
    reconnectCount: stream.snapshot.reconnectCount + 1,
    lastSyncReason: "sse-reconnect",
    lastEventAt: Date.now(),
  };
  publishSnapshot(stream, true);
}

export function setStreamConnectionState(sessionId: string, state: ConnectionState): void {
  const stream = getStreamsMap().get(sessionId);
  if (!stream) return;
  const prev = stream.connectionState;
  stream.connectionState = state;

  if (state === "connected" && prev !== "connected") {
    stream.snapshot = {
      ...stream.snapshot,
      lastEventAt: Date.now(),
      lastHeartbeatAt: Date.now(),
    };
    startIdleWatchdog(stream);
  }
  if (state !== "connected" && prev === "connected") {
    stopIdleWatchdog(stream);
  }
}

export function ensureStreamActive(sessionId: string): StreamSnapshot {
  const stream = getOrCreateStream(sessionId);
  if (stream.snapshot.phase === "active") {
    publishSnapshot(stream, true);
    startIdleWatchdog(stream);
    return stream.snapshot;
  }
  const now = Date.now();
  stream.snapshot = {
    ...emptySnapshot(sessionId),
    phase: "active",
    startedAt: now,
    lastEventAt: now,
    isStreaming: true,
    streamingMessage: { role: "assistant", content: [] },
  };
  startIdleWatchdog(stream);
  publishSnapshot(stream, true);
  return stream.snapshot;
}

export function applyAgentEvent(
  sessionId: string,
  event: { type: string; [key: string]: unknown },
): StreamSnapshot | null {
  const stream = getOrCreateStream(sessionId);
  const now = Date.now();

  switch (event.type) {
    case "agent_start": {
      if (stream.snapshot.phase === "active") {
        publishSnapshot(stream, true);
        return stream.snapshot;
      }
      clearToolProgressTimer(stream);
      stream.accumulatedText = "";
      stream.toolCalls.clear();
      stream.toolResults.clear();
      stream.activeToolId = null;
      stream.snapshot = {
        ...emptySnapshot(sessionId),
        phase: "active",
        startedAt: now,
        lastEventAt: now,
        isStreaming: true,
        streamingMessage: { role: "assistant", content: [] },
      };
      startIdleWatchdog(stream);
      publishSnapshot(stream, true);
      return stream.snapshot;
    }

    case "message_update": {
      const msg = event.message as Partial<AgentMessage> | undefined;
      if (msg?.role === "assistant") {
        const content = (msg as Partial<AssistantMessage>).content;
        const blocks = Array.isArray(content) ? content : [];
        for (const block of blocks) {
          if (typeof block !== "object" || block === null || !("type" in block)) continue;
          if (block.type === "text") {
            stream.accumulatedText = (block as { text?: string }).text ?? "";
          } else if (block.type === "toolCall") {
            const tc = block as ToolCallContent;
            if (tc.toolCallId && !stream.toolCalls.has(tc.toolCallId)) {
              stream.toolCalls.set(tc.toolCallId, { ...tc, startedAt: now });
            }
          }
        }
      } else {
        // Delta-only shape (pi 0.84, and AnnoVibe's projected 0.80 events).
        const delta = event.assistantMessageEvent as {
          type?: string;
          delta?: string;
          content?: string;
          contentIndex?: number;
          id?: string;
          toolName?: string;
        } | undefined;
        if (delta?.type === "text_delta") {
          stream.accumulatedText += delta.delta ?? "";
        } else if (delta?.type === "text_end") {
          stream.accumulatedText = delta.content ?? stream.accumulatedText;
        } else if ((delta?.type === "toolcall_start" || delta?.type === "toolcall_delta") && delta.id) {
          if (!stream.toolCalls.has(delta.id)) {
            stream.toolCalls.set(delta.id, {
              type: "toolCall",
              toolCallId: delta.id,
              toolName: delta.toolName ?? "tool",
              input: {},
              startedAt: now,
            });
          }
        }
      }
      publishSnapshot(stream, false); // throttle text deltas
      return stream.snapshot;
    }

    case "tool_execution_start": {
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      const name = typeof event.toolName === "string" ? event.toolName : "tool";
      const input = (event.input as Record<string, unknown> | undefined) ?? {};
      if (!id) return stream.snapshot;
      const existing = stream.toolCalls.get(id);
      stream.toolCalls.set(id, {
        type: "toolCall",
        toolCallId: id,
        toolName: name,
        input: existing && Object.keys(existing.input).length > 0 ? existing.input : input,
        startedAt: existing?.startedAt ?? now,
      });
      stream.activeToolId = id;
      startToolProgressTimer(stream);
      publishSnapshot(stream, true);
      return stream.snapshot;
    }

    case "tool_execution_end": {
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      const name = typeof event.toolName === "string" ? event.toolName : "tool";
      const resultText = typeof event.result === "string"
        ? event.result
        : JSON.stringify(event.result ?? "");
      if (id) {
        const existing = stream.toolCalls.get(id);
        if (existing) stream.toolCalls.set(id, { ...existing, endedAt: now });
        stream.toolResults.set(id, {
          role: "toolResult",
          toolCallId: id,
          toolName: name,
          content: [{ type: "text", text: resultText }],
          isError: !!event.isError,
          timestamp: now,
        } as ToolResultMessage);
        if (stream.activeToolId === id) {
          stream.activeToolId = null;
          clearToolProgressTimer(stream);
        }
      }
      publishSnapshot(stream, true);
      return stream.snapshot;
    }

    case "message_end":
      flushTextThrottle(stream);
      publishSnapshot(stream, true);
      return stream.snapshot;

    case "agent_end": {
      flushTextThrottle(stream);
      clearToolProgressTimer(stream);
      stream.activeToolId = null;

      if (event.willRetry === true) {
        stream.accumulatedText = "";
        stream.toolCalls.clear();
        stream.toolResults.clear();
        stream.snapshot = {
          ...stream.snapshot,
          phase: "active",
          lastEventAt: now,
          accumulatedText: "",
          toolCalls: [],
          toolResults: [],
          statusText: null,
          streamingMessage: null,
          isStreaming: true,
          error: null,
        };
        startIdleWatchdog(stream);
        emit(sessionId, { type: "snapshot-updated", snapshot: stream.snapshot });
        return stream.snapshot;
      }

      stopIdleWatchdog(stream);
      const error = typeof event.error === "string" ? event.error : null;
      stream.snapshot = {
        ...stream.snapshot,
        phase: error ? "error" : "completed",
        isStreaming: false,
        streamingMessage: null,
        statusText: null,
        error,
      };
      const finalEvent: StreamEvent = error
        ? { type: "error", snapshot: stream.snapshot }
        : { type: "completed", snapshot: stream.snapshot };
      emit(sessionId, finalEvent);
      return stream.snapshot;
    }

    case "heartbeat": {
      stream.snapshot = { ...stream.snapshot, lastHeartbeatAt: now };
      return stream.snapshot;
    }

    default:
      return stream.snapshot;
  }
}
