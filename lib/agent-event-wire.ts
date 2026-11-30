import { getToolExecutionProgress } from "./tool-execution-progress.ts";
import { applyContextDeferral } from "./context-deferral.ts";
import { isContentBlock } from "./content-blocks.ts";
import type { AgentMessage, ImageContent } from "./types";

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
 * One SSE frame's budget for inline base64 image payload (~192 KB of binary).
 * `message_update` and `tool_execution_update` are already delta-only; the
 * `message_end` of a tool result was the one frame left carrying whole images,
 * once per listener and again in the 200-event replay ring. HTTP has
 * `deferMedia=1` for exactly this; the stream had no equivalent.
 */
const MAX_INLINE_IMAGE_CHARS = 256 * 1024;

function inlineImageChars(content: readonly unknown[]): number {
  let total = 0;
  for (const block of content) {
    if (!isContentBlock(block) || block.type !== "image") continue;
    const image = block as ImageContent;
    if (image.path) continue;
    total += (image.data ?? image.source?.data ?? "").length;
  }
  return total;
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
 *  - an over-budget tool-result image keeps its block index and loses its payload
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

  if (event.type === "message_end") {
    const message = event.message as AgentMessage | undefined;
    if (!message || message.role !== "toolResult" || !Array.isArray(message.content)) return event;
    if (inlineImageChars(message.content) <= MAX_INLINE_IMAGE_CHARS) return event;
    // Same projection the HTTP path uses, so the client's existing deferred-image
    // tile fetches it from `/media` by toolCallId + blockIndex. Indices must not
    // move: `entryIds` / block lookups are positional.
    return { ...event, message: applyContextDeferral(message, { deferToolResultImages: true }) };
  }

  return event;
}
