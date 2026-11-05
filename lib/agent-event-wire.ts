import { getToolExecutionProgress } from "./tool-execution-progress.ts";

export interface AgentEventLike {
  type: string;
  [key: string]: unknown;
}

function eventToolCallMetadata(
  delta: Record<string, unknown>,
): { id: string; toolName: string } | null {
  if (typeof delta.id === "string" && typeof delta.toolName === "string") {
    return { id: delta.id, toolName: delta.toolName };
  }
  const partial = delta.partial as { content?: unknown } | undefined;
  const contentIndex = delta.contentIndex;
  if (!partial || !Array.isArray(partial.content) || typeof contentIndex !== "number") return null;
  const block = partial.content[contentIndex] as Record<string, unknown> | undefined;
  if (!block || block.type !== "toolCall") return null;
  const id = typeof block.id === "string"
    ? block.id
    : typeof block.toolCallId === "string"
      ? block.toolCallId
      : null;
  const toolName = typeof block.name === "string"
    ? block.name
    : typeof block.toolName === "string"
      ? block.toolName
      : null;
  return id !== null && toolName !== null ? { id, toolName } : null;
}

/**
 * Project an agent event onto the browser wire format.
 *
 * pi 0.80 sends `message_update` with a cumulative `message` AND an
 * `assistantMessageEvent.partial` that duplicates it. pi 0.84 removes both and
 * sends deltas only. AnnoVibe forwards deltas only:
 *  - `assistantMessageEvent` without `partial`
 *  - `{id, toolName}` metadata on toolcall deltas (read from `partial` on 0.80)
 *  - no `args` repetition on `tool_execution_update`
 *
 * `message_end` remains the authoritative full message.
 */
export function projectClientEvent(event: AgentEventLike): AgentEventLike {
  if (event.type === "message_update") {
    const delta = event.assistantMessageEvent as Record<string, unknown> | undefined;
    if (!delta) return event;
    const rest = { ...delta };
    delete rest.partial;
    const metadata = eventToolCallMetadata(delta);
    return {
      type: "message_update",
      assistantMessageEvent: metadata ? { ...rest, ...metadata } : rest,
    };
  }

  if (event.type === "tool_execution_update") {
    // `partialResult` is a CUMULATIVE snapshot (pi throttles bash at 100 ms and
    // caps at 50 KB / 2000 lines), so forwarding it makes the wire O(n²) and keeps
    // ~10 MB of snapshots in the 200-event replay buffer. The client only ever
    // renders one progress line (`lib/tool-execution-progress.ts`), so project it
    // here the way message deltas are projected below.
    return {
      type: "tool_execution_update",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      progress: getToolExecutionProgress(event.partialResult),
    };
  }

  return event;
}
