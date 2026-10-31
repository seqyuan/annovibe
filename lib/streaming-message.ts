import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  ToolCallContent,
} from "./types";

/**
 * Client-side assistant message assembly.
 *
 * What the client receives is delta-only: our SSE projection (`lib/agent-event-wire.ts`)
 * drops the cumulative `message` and the `assistantMessageEvent.partial` copy before
 * sending, so this reducer assembles the streaming message from deltas and the wire
 * payload stays O(delta) instead of O(message). pi 1.4 still includes `partial` in
 * `message_update`; the stripping happens in the projection, not in the SDK.
 * The reducer also accepts the older cumulative snapshot form so raw/legacy events
 * still render during an upgrade.
 */

export interface ClientAssistantMessageEvent {
  type: string;
  contentIndex?: number;
  delta?: string;
  content?: string;
  id?: string;
  toolName?: string;
  toolCall?: {
    id?: string;
    name?: string;
    arguments?: Record<string, unknown>;
  };
  /** Present on pi 0.80 raw events; used only as a metadata fallback. */
  partial?: AssistantMessage;
}

export interface StreamingState {
  isStreaming: boolean;
  streamingMessage: AssistantMessage | null;
}

export type StreamAction =
  | { type: "start" }
  | { type: "snapshot"; message: AgentMessage }
  | { type: "delta"; event: ClientAssistantMessageEvent }
  /** A coalesced batch of deltas (see lib/stream-delta-batcher.ts). */
  | { type: "deltas"; events: ClientAssistantMessageEvent[] }
  | { type: "end" }
  | { type: "reset" };

export const INITIAL_STREAMING_STATE: StreamingState = {
  isStreaming: false,
  streamingMessage: null,
};

function emptyAssistantMessage(): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    model: "",
    provider: "",
    timestamp: Date.now(),
  };
}

function updateContentBlock(
  state: StreamingState,
  contentIndex: number | undefined,
  update: (current: AssistantContentBlock | undefined) => AssistantContentBlock | null,
): StreamingState {
  if (!Number.isInteger(contentIndex) || contentIndex === undefined || contentIndex < 0) {
    return state;
  }
  const message = state.streamingMessage ?? emptyAssistantMessage();
  const content = [...message.content];
  const next = update(content[contentIndex]);
  if (!next) return state;
  content[contentIndex] = next;
  return {
    isStreaming: true,
    streamingMessage: { ...message, content },
  };
}

function toolMetadata(
  event: ClientAssistantMessageEvent,
): { id?: string; toolName?: string } {
  if (event.id || event.toolName) {
    return {
      ...(event.id ? { id: event.id } : {}),
      ...(event.toolName ? { toolName: event.toolName } : {}),
    };
  }
  // pi 0.80 raw events carry the partially built block in `partial`.
  const partial = event.partial;
  const index = event.contentIndex;
  if (!partial || !Array.isArray(partial.content) || index === undefined) return {};
  const block = partial.content[index] as unknown as Record<string, unknown> | undefined;
  if (!block || block.type !== "toolCall") return {};
  return {
    ...(typeof block.id === "string" ? { id: block.id } : typeof block.toolCallId === "string" ? { id: block.toolCallId } : {}),
    ...(typeof block.name === "string" ? { toolName: block.name } : typeof block.toolName === "string" ? { toolName: block.toolName } : {}),
  };
}

function applyDelta(state: StreamingState, event: ClientAssistantMessageEvent): StreamingState {
  switch (event.type) {
    case "start":
      return { isStreaming: true, streamingMessage: state.streamingMessage ?? emptyAssistantMessage() };

    case "text_start":
      return updateContentBlock(state, event.contentIndex, (current) => (
        current?.type === "text" ? current : { type: "text", text: "" }
      ));

    case "text_delta":
      return updateContentBlock(state, event.contentIndex, (current) => ({
        type: "text",
        text: (current?.type === "text" ? current.text : "") + (event.delta ?? ""),
      }));

    case "text_end":
      return updateContentBlock(state, event.contentIndex, (current) => ({
        type: "text",
        text: event.content ?? (current?.type === "text" ? current.text : ""),
      }));

    case "thinking_start":
      return updateContentBlock(state, event.contentIndex, (current) => (
        current?.type === "thinking" ? current : { type: "thinking", thinking: "" }
      ));

    case "thinking_delta":
      return updateContentBlock(state, event.contentIndex, (current) => ({
        type: "thinking",
        thinking: (current?.type === "thinking" ? current.thinking : "") + (event.delta ?? ""),
      }));

    case "thinking_end":
      return updateContentBlock(state, event.contentIndex, (current) => ({
        type: "thinking",
        thinking: event.content ?? (current?.type === "thinking" ? current.thinking : ""),
      }));

    case "toolcall_start":
      return updateContentBlock(state, event.contentIndex, (current) => {
        const metadata = toolMetadata(event);
        if (current?.type === "toolCall") {
          return {
            ...current,
            ...(metadata.id ? { toolCallId: metadata.id } : {}),
            ...(metadata.toolName ? { toolName: metadata.toolName } : {}),
            rawInput: current.rawInput ?? "",
          };
        }
        return {
          type: "toolCall",
          toolCallId: metadata.id ?? "",
          toolName: metadata.toolName ?? "tool",
          input: {},
          rawInput: "",
        };
      });

    case "toolcall_delta":
      return updateContentBlock(state, event.contentIndex, (current) => {
        const metadata = toolMetadata(event);
        const base: ToolCallContent = current?.type === "toolCall"
          ? current
          : { type: "toolCall", toolCallId: metadata.id ?? "", toolName: metadata.toolName ?? "tool", input: {} };
        return {
          ...base,
          ...(metadata.id ? { toolCallId: metadata.id } : {}),
          ...(metadata.toolName ? { toolName: metadata.toolName } : {}),
          rawInput: (base.rawInput ?? "") + (event.delta ?? ""),
        };
      });

    case "toolcall_end":
      return updateContentBlock(state, event.contentIndex, () => ({
        type: "toolCall",
        toolCallId: event.toolCall?.id ?? "",
        toolName: event.toolCall?.name ?? "tool",
        input: event.toolCall?.arguments ?? {},
      }));

    default:
      return state;
  }
}

export function streamReducer(state: StreamingState, action: StreamAction): StreamingState {
  switch (action.type) {
    case "start":
      return { isStreaming: true, streamingMessage: null };
    case "snapshot":
      return action.message.role === "assistant"
        ? { isStreaming: true, streamingMessage: action.message }
        : state;
    case "delta":
      return applyDelta(state, action.event);
    case "deltas": {
      let next = state;
      for (const event of action.events) next = applyDelta(next, event);
      return next;
    }
    case "end":
    case "reset":
      return INITIAL_STREAMING_STATE;
    default:
      return state;
  }
}
