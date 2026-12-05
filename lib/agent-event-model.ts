/**
 * Pure event model for the agent SSE stream.
 *
 * `useAgentSession.handleAgentEvent` used to be a ~300-line switch that mixed
 * state derivation with side effects (reloads, cache invalidation, completion
 * syncs). Everything that can be decided from the event alone now lives here as
 * a pure reducer: it returns a state patch, an optional streaming action and a
 * list of effects. The hook only applies them.
 *
 * Runtime-neutral on purpose (only `import type`), so `npm test` can exercise
 * event sequences without React.
 */

import type { AgentMessage } from "./types";
import { classifyProviderError } from "./provider-error.ts";
import type { AgentPhase } from "./agent-runtime-phase";

export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

export interface QueuedMessages {
  steering: string[];
  followUp: string[];
}

export interface RetryInfo {
  attempt: number;
  maxAttempts: number;
  /** Friendly one-line reason (a closed template — never the provider's payload). */
  errorMessage?: string;
  /** What the operator can do about it. */
  actionHint?: string;
  /** Raw payload, shown only behind a collapsed details affordance. */
  errorDetail?: string;
}

/** The delta shapes pi emits inside `message_update.assistantMessageEvent`. */
export type AssistantDelta = { type: string; [key: string]: unknown };

export type StreamAction =
  | { type: "start" }
  | { type: "end" }
  | { type: "reset" }
  | { type: "delta"; event: AssistantDelta }
  | { type: "snapshot"; message: AgentMessage };

export type AgentEventEffect =
  /** Final `agent_end`: run the completion reconcile chain and notify the parent. */
  | { type: "completion-sync"; sessionId: string }
  /** Re-read the runtime state (contextUsage / systemPrompt / isCompacting). */
  | { type: "refresh-runtime"; sessionId: string }
  /** Reload the session from disk (final authority over SSE). */
  | { type: "reload"; sessionId: string; reason: string }
  /** Drop the local streaming snapshot and pending optimistic messages. */
  | { type: "clear-stream"; sessionId: string }
  /** Ask the hook to reconcile runtime state without a reload. */
  | { type: "reconcile"; sessionId: string; reason: string }
  /** Extension UI events are owned by hooks/useExtensionUi. */
  | { type: "delegate-extension"; event: AgentEvent }
  /** Shell events are owned by hooks/useBashLive. */
  | { type: "delegate-bash"; event: AgentEvent }
  /**
   * 子 agent 控制面事件（`subagent_activity` / `subagent_child_status`，以及
   * 一次 `agent_settled`）交给 `hooks/useSubagentControl.ts`。
   *
   * 这些是**瞬态指示灯**：不进 `AgentEventState`，也绝不把 idle 翻成 running。
   * 一条 `jobs-changed` 只意味着「某个 run 的 job 列表变了」，它描述的不是本次
   * 回复的内容；拿它驱动运行态会让子 agent 的后台噪声把主对话的 spinner 点亮。
   */
  | { type: "delegate-subagent"; event: AgentEvent }
  /** `message_end` arrived: the hook appends it with its dedup caches. */
  | { type: "completed-message"; message: AgentMessage; entryId: string | null; sessionId: string | null }
  /**
   * `session_info_changed`：标题变了（本页改名、另一个标签页改名、自动命名都走这条）。
   * `null` = 标题被清掉（空 session_info），由上层回落到首条消息。
   *
   * 不是运行态事件：`session_info` 不投影出消息，所以既不重载也不需要重新对齐 `entryIds`。
   */
  | { type: "session-renamed"; name: string | null };

export interface AgentEventState {
  /** Whether a run is currently in flight. */
  runtime: "idle" | "running";
  phase: AgentPhase;
  retry: RetryInfo | null;
  isCompacting: boolean;
  compactError: string | null;
  /** 摘要重试进度（P2a）。仅 isCompacting 时显示；branchSummary 重试共用事件类型，须排除。 */
  compactRetry: RetryInfo | null;
  error: string | null;
  /** Raw provider payload behind the error, if any (see `lib/provider-error.ts`). */
  errorDetail: string | null;
  /** Remedy for `error`, if the classifier knows one. */
  errorHint: string | null;
  queued: QueuedMessages;
}

export interface AgentEventResult {
  /** State to apply; absent keys are left untouched. */
  patch: Partial<AgentEventState>;
  streamAction?: StreamAction;
  effects: AgentEventEffect[];
}

export const INITIAL_AGENT_EVENT_STATE: AgentEventState = {
  runtime: "idle",
  phase: null,
  retry: null,
  isCompacting: false,
  compactError: null,
  compactRetry: null,
  error: null,
  errorDetail: null,
  errorHint: null,
  queued: { steering: [], followUp: [] },
};

export function normalizeQueuedMessages(
  value?: { steering?: string[]; followUp?: string[] } | null,
): QueuedMessages {
  return {
    steering: Array.isArray(value?.steering) ? value.steering : [],
    followUp: Array.isArray(value?.followUp) ? value.followUp : [],
  };
}

/** Same identity rules the hook uses to dedup a completed message. */
export function messagesMatch(left: AgentMessage, right: AgentMessage): boolean {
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

/**
 * Decide whether a `message_end` payload still has to be appended.
 * The file can already contain the entry (the reload won the race) and the
 * in-memory list may already hold a copy from the streaming assembler.
 */
export function needsCompletedMessage(input: {
  knownEntryIds: readonly string[];
  messages: readonly AgentMessage[];
  entryId: string | null;
  message: AgentMessage;
}): boolean {
  if (input.entryId && input.knownEntryIds.includes(input.entryId)) return false;
  return !input.messages.some((message) => messagesMatch(message, input.message));
}

export function compactErrorMessage(event: AgentEvent): string | null {
  return typeof event.errorMessage === "string" && event.errorMessage.trim()
    ? event.errorMessage
    : null;
}

const RUNNING: Pick<AgentEventState, "runtime" | "phase"> = { runtime: "running", phase: { kind: "waiting_model" } };
const IDLE: Pick<AgentEventState, "runtime" | "phase"> = { runtime: "idle", phase: null };

export interface AgentEventContext {
  sessionId: string | null;
  /**
   * Reads the latest progress line out of a tool's partial result. Injected so
   * this module keeps no value imports (the test runner cannot resolve
   * extensionless relative imports between lib modules).
   */
  toolProgress?: (partialResult: unknown) => string | undefined;
}

/** 把一条事件的 patch 收进下一条事件要读的状态。缺省字段保留，显式 null 覆盖。 */
export function threadAgentEventState(
  state: AgentEventState,
  patch: Partial<AgentEventState>,
): AgentEventState {
  return { ...state, ...patch };
}

export function reduceAgentEvent(
  state: AgentEventState,
  event: AgentEvent,
  context: AgentEventContext,
): AgentEventResult {
  const sid = context.sessionId;

  switch (event.type) {
    case "prompt_admitted":
    case "agent_start":
      return {
        patch: { ...RUNNING, error: null },
        streamAction: { type: "start" },
        effects: [],
      };

    case "agent_end": {
      if (event.willRetry === true) {
        return { patch: RUNNING, effects: [] };
      }
      // Keep the stream connected: runtime idle and transport completion are
      // separate facts, so a late final message_end must still be accepted.
      return {
        patch: { ...IDLE, retry: null },
        streamAction: { type: "end" },
        effects: sid
          ? [
            { type: "completion-sync", sessionId: sid },
            { type: "refresh-runtime", sessionId: sid },
          ]
          : [],
      };
    }

    case "agent_settled": {
      // pi settles once retries/compaction/follow-ups are done; agent_end
      // normally already finalized the run.
      const patch: Partial<AgentEventState> = { phase: null, retry: null };
      // 一次运行真正结束 = 子 agent 账本变了的时刻：控制面据此重读一次 `cost`
      // （每个 run 只读一次，不在流式期间轮询）。
      const effects: AgentEventEffect[] = [{ type: "delegate-subagent", event }];
      if (state.runtime === "running") {
        patch.runtime = "idle";
        return { patch, streamAction: { type: "end" }, effects };
      }
      return { patch, effects };
    }

    case "message_start":
    case "message_update": {
      const message = event.message as Partial<AgentMessage> | undefined;
      if (message?.role === "user") return { patch: {}, effects: [] };
      // Only assistant/toolResult traffic drives the run state and the streaming
      // bubble. Anything else (notably `custom` messages, which pi emits from
      // `_appendCustomMessage` without an agent run) must not flip idle→running.
      // A delta-only `message_update` carries no message at all and stays generic.
      if (message && message.role !== "assistant" && message.role !== "toolResult") {
        return { patch: {}, effects: [] };
      }

      const patch: Partial<AgentEventState> = {};
      // A stream event while the client thinks it is idle means the running flag
      // desynced; the live event wins (otherwise the tail of the reply is lost).
      if (state.runtime === "idle") {
        patch.runtime = "running";
        patch.phase = { kind: "waiting_model" };
      } else {
        patch.phase = null;
      }

      const delta = event.assistantMessageEvent as AssistantDelta | undefined;
      let streamAction: StreamAction | undefined;
      if (message?.role === "assistant") {
        streamAction = { type: "snapshot", message: message as AgentMessage };
      } else if (delta) {
        streamAction = { type: "delta", event: delta };
      }
      return { patch, streamAction, effects: [] };
    }

    case "message_end": {
      const completed = event.message as AgentMessage | undefined;
      if (!completed || completed.role === "user") {
        return { patch: {}, effects: [] };
      }
      const entryId = typeof event.__entryId === "string" ? event.__entryId : null;
      if (!entryId && completed.role !== "assistant") {
        // Any non-assistant message without a real entry id cannot be appended:
        // `entryIds[]` is parallel to `messages[]`, so an id-less row would shift
        // every later Fork/Continue target. Assistant stays tolerant for legacy
        // raw snapshots, which never carried `__entryId`. Reload from the file
        // instead, so the persisted entry (with its id) is the authority.
        return {
          patch: {},
          effects: sid ? [{ type: "reload", sessionId: sid, reason: "message-end-without-entry-id" }] : [],
        };
      }
      const effects: AgentEventEffect[] = [
        { type: "completed-message", message: completed, entryId, sessionId: sid },
      ];
      // Only reset the live bubble while the run is active: a stale
      // message_end after the run finished must not re-open the spinner.
      if (state.runtime === "running") {
        return { patch: { phase: { kind: "waiting_model" } }, streamAction: { type: "reset" }, effects };
      }
      return { patch: {}, effects };
    }

    case "session_info_changed": {
      // SDK 在 `setSessionName()` 里 append 之后发这条，名字取的是
      // `getSessionName()` —— 空/纯空白 ⇒ `undefined`（标题被清掉）。归一成
      // `string | null`，让上层只需要处理两种状态。
      const name = typeof event.name === "string" && event.name.trim() ? event.name.trim() : null;
      return { patch: {}, effects: [{ type: "session-renamed", name }] };
    }

    case "session_detached": {
      // The server-side wrapper died (idle timeout, project trust change, delete)
      // while this tab's stream was open. Nothing will publish to us any more, so
      // re-read the session instead of waiting for a reply that cannot arrive.
      const patch: Partial<AgentEventState> = { retry: null };
      return {
        patch,
        streamAction: { type: "reset" },
        effects: sid ? [{ type: "reconcile", sessionId: sid, reason: "session_detached" }] : [],
      };
    }

    case "replay_gap":
      // The replayed tail is head-truncated, so the assembled bubble is not a
      // faithful message: drop it and let the reload restore the dense file
      // baseline. Padding keeps later deltas from creating holes in the meantime.
      return {
        patch: {},
        streamAction: { type: "reset" },
        effects: sid ? [{ type: "reload", sessionId: sid, reason: "replay_gap" }] : [],
      };

    case "prompt_done":
      // Fast completion signal; reconcile when a run is still marked active.
      if (state.runtime !== "running" || !sid) return { patch: {}, effects: [] };
      return { patch: {}, effects: [{ type: "reconcile", sessionId: sid, reason: "prompt_done" }] };

    case "prompt_error": {
      const info = classifyProviderError(
        typeof event.error === "string" && event.error.trim()
          ? event.error
          : "The model request failed before producing a response.",
      );
      return {
        patch: {
          ...IDLE,
          retry: null,
          error: info.message,
          errorHint: info.actionHint ?? null,
          errorDetail: info.detail ?? null,
        },
        streamAction: { type: "end" },
        effects: sid
          ? [
            { type: "clear-stream", sessionId: sid },
            { type: "reload", sessionId: sid, reason: "prompt_error" },
          ]
          : [],
      };
    }

    case "tool_execution_start": {
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      const name = typeof event.toolName === "string" ? event.toolName : "tool";
      const args = event.args as Record<string, unknown> | undefined;
      const argsText = name === "bash" && typeof args?.command === "string" ? args.command : undefined;
      const tools = state.phase?.kind === "running_tools" ? [...state.phase.tools] : [];
      if (id && !tools.some((tool) => tool.id === id)) {
        tools.push({ id, name, args: argsText });
      }
      return { patch: { phase: { kind: "running_tools", tools } }, effects: [] };
    }

    case "tool_execution_update": {
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      if (!id) return { patch: {}, effects: [] };
      const name = typeof event.toolName === "string" ? event.toolName : "";
      // Delta-only wire format: `progress` is projected server-side. The
      // `partialResult` fallback keeps raw/legacy events rendering.
      const progress = typeof event.progress === "string"
        ? event.progress
        : context.toolProgress?.(event.partialResult);
      const tools = state.phase?.kind === "running_tools" ? [...state.phase.tools] : [];
      const existing = tools.find((tool) => tool.id === id);
      const updated = {
        id,
        name: name || existing?.name || "tool",
        args: existing?.args,
        progress: progress ?? existing?.progress,
      };
      return {
        patch: { phase: { kind: "running_tools", tools: [...tools.filter((tool) => tool.id !== id), updated] } },
        effects: [],
      };
    }

    case "tool_execution_end": {
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      if (state.phase?.kind !== "running_tools") return { patch: {}, effects: [] };
      const tools = state.phase.tools.filter((tool) => tool.id !== id);
      return {
        patch: { phase: tools.length === 0 ? { kind: "waiting_model" } : { kind: "running_tools", tools } },
        effects: [],
      };
    }

    case "extension_ui_request":
    case "extension_error":
      return { patch: {}, effects: [{ type: "delegate-extension", event }] };

    // 子 agent 控制面：**只有**副作用，没有状态补丁。
    // 两个事件都不碰 `runtime` / `phase` —— 见 `AgentEventEffect` 里
    // `delegate-subagent` 的注释（idle 不翻 running 是硬要求）。
    case "subagent_activity":
    case "subagent_child_status":
      return { patch: {}, effects: [{ type: "delegate-subagent", event }] };

    case "bash_execution_start":
    case "bash_execution_update":
      return { patch: {}, effects: [{ type: "delegate-bash", event }] };

    case "bash_done":
      return {
        patch: {},
        effects: [
          { type: "delegate-bash", event },
          ...(sid ? [{ type: "reload" as const, sessionId: sid, reason: "bash_done" }] : []),
        ],
      };

    case "queue_update":
      return {
        patch: {
          queued: normalizeQueuedMessages({
            steering: Array.isArray(event.steering) ? (event.steering as string[]) : [],
            followUp: Array.isArray(event.followUp) ? (event.followUp as string[]) : [],
          }),
        },
        effects: [],
      };

    case "auto_retry_start": {
      // The SDK already decided to retry; `retryable` here is display-only.
      const info = classifyProviderError(event.errorMessage);
      const attempt = typeof event.attempt === "number" && Number.isFinite(event.attempt) ? event.attempt : 1;
      const maxAttempts = typeof event.maxAttempts === "number" && Number.isFinite(event.maxAttempts)
        ? event.maxAttempts
        : 0;
      return {
        patch: {
          ...RUNNING,
          error: null,
          errorDetail: null,
          errorHint: null,
          retry: {
            attempt,
            maxAttempts,
            errorMessage: info.message,
            ...(info.actionHint ? { actionHint: info.actionHint } : {}),
            ...(info.detail ? { errorDetail: info.detail } : {}),
          },
        },
        effects: [],
      };
    }

    case "auto_retry_end": {
      if (event.success === false && typeof event.finalError === "string" && event.finalError.trim()) {
        const info = classifyProviderError(event.finalError);
        return {
          patch: {
            retry: null,
            error: info.message,
            errorHint: info.actionHint ?? null,
            errorDetail: info.detail ?? null,
          },
          effects: [],
        };
      }
      return {
        patch: event.success === true
          ? { retry: null, error: null, errorDetail: null, errorHint: null }
          : { retry: null },
        effects: [],
      };
    }

    case "summarization_retry_scheduled": {
      // scheduled / finished 不带 source，而 branchSummary 重试共用这三条事件。
      // 仅在压缩中才记，否则树导航的分支摘要退避会显示成「压缩中…第 N 次重试」。
      if (!state.isCompacting) return { patch: {}, effects: [] };
      const attempt = typeof event.attempt === "number" ? event.attempt : 0;
      const maxAttempts = typeof event.maxAttempts === "number" ? event.maxAttempts : 0;
      const rawError = typeof event.errorMessage === "string" ? event.errorMessage : "";
      const info = rawError ? classifyProviderError(rawError) : null;
      return {
        patch: {
          compactRetry: {
            attempt,
            maxAttempts,
            errorMessage: info?.message,
            actionHint: info?.actionHint,
            errorDetail: info?.detail,
          },
        },
        effects: [],
      };
    }

    case "summarization_retry_attempt_start":
      // 该事件只带 source（compaction 时另带 reason），**没有 attempt 字段**：
      // 保留 scheduled 记下的 attempt，不覆盖。branchSummary 的重试忽略。
      if (event.source !== "compaction") return { patch: {}, effects: [] };
      return { patch: {}, effects: [] };

    case "summarization_retry_finished":
      return { patch: { compactRetry: null }, effects: [] };

    case "auto_compaction_start":
    case "compaction_start":
      return { patch: { isCompacting: true, compactError: null }, effects: [] };

    case "auto_compaction_end":
    case "compaction_end": {
      const errorMessage = compactErrorMessage(event);
      const effects: AgentEventEffect[] = [];
      if (!errorMessage && event.aborted !== true && sid) {
        effects.push({ type: "reload", sessionId: sid, reason: "compaction_end" });
      }
      // 必须清 compactRetry：流断掉会漏 _finished，否则重试横幅挂在不动的输入框上。
      return { patch: { isCompacting: false, compactRetry: null, ...(errorMessage ? { compactError: errorMessage } : {}) }, effects };
    }

    default:
      return { patch: {}, effects: [] };
  }
}
