/**
 * Streaming delta batching policy (pure decisions only).
 *
 * `hooks/useAgentSession` used to dispatch one reducer action per SSE delta,
 * i.e. ~100 React renders/second on a fast model. These helpers decide *when* a
 * pending batch is dispatched and *how* consecutive deltas are merged; the hook
 * owns the timer and the queue.
 *
 * Invariants encoded here (see the AGENTS.md notes on the agent event reducer):
 *  I1 — any non-`message_update` event must be applied only after the pending
 *       delta batch has been dispatched, otherwise a reload/clear-stream can
 *       run on top of a half-applied batch.
 *  I2 — same for any stream action that is not a delta.
 *  I3 — merging never crosses a `toolcall_end` / `contentIndex` boundary, so
 *       the assembled tool-call arguments stay byte-identical.
 *
 * Runtime-neutral (only `import type`), so `npm test` can require it.
 */

import type { ClientAssistantMessageEvent } from "./streaming-message";

/** Coalescing window: 25 flushes/s worst case instead of ~100. */
export const DELTA_FLUSH_MS = 40;
/**
 * Hard queue cap. A backgrounded tab clamps timers (≥1s), so cap the backlog
 * instead: reaching it forces an immediate flush.
 */
export const MAX_PENDING_DELTAS = 400;

export interface DeltaFlushPlan {
  /** Dispatch the pending batch immediately. */
  flushNow: boolean;
  /** Arm the coalescing timer (nothing is armed yet). */
  armTimer: boolean;
  /** Timer delay in milliseconds. */
  delayMs: number;
}

export function planDeltaFlush({
  pendingCount,
  timerArmed,
  flushMs = DELTA_FLUSH_MS,
  maxPending = MAX_PENDING_DELTAS,
}: {
  pendingCount: number;
  timerArmed: boolean;
  flushMs?: number;
  maxPending?: number;
}): DeltaFlushPlan {
  if (pendingCount <= 0) return { flushNow: false, armTimer: false, delayMs: 0 };
  if (pendingCount >= maxPending) return { flushNow: true, armTimer: false, delayMs: 0 };
  return { flushNow: false, armTimer: !timerArmed, delayMs: flushMs };
}

/**
 * `message_update` is the only agent event that carries a delta. Everything
 * else (message_end, agent_settled, tool_*, prompt_error, bash_done,
 * compaction_*, …) must see a drained queue.
 */
export function flushBeforeAgentEvent(type: string): boolean {
  return type !== "message_update";
}

/** Stream actions other than a delta must see a drained queue. */
export function flushBeforeStreamAction(type: string): boolean {
  return type !== "delta" && type !== "deltas";
}

const MERGEABLE_DELTA_TYPES = new Set(["text_delta", "thinking_delta", "toolcall_delta"]);

function canMerge(
  previous: ClientAssistantMessageEvent,
  next: ClientAssistantMessageEvent,
): boolean {
  if (previous.type !== next.type) return false;
  if (!MERGEABLE_DELTA_TYPES.has(previous.type)) return false;
  if (typeof previous.delta !== "string" || typeof next.delta !== "string") return false;
  // Different blocks must never be concatenated.
  if (!Number.isInteger(previous.contentIndex)) return false;
  if (previous.contentIndex !== next.contentIndex) return false;
  // A delta that also carries tool-call identity is only mergeable with the
  // same identity; two different tool calls can share a content index across
  // a `toolcall_end` boundary.
  if (previous.id !== next.id || previous.toolName !== next.toolName) return false;
  // Cumulative/snapshot payloads must stay intact.
  if (previous.content !== undefined || next.content !== undefined) return false;
  if (previous.partial !== undefined || next.partial !== undefined) return false;
  if (previous.toolCall !== undefined || next.toolCall !== undefined) return false;
  return true;
}

/** Merge consecutive same-block deltas; every other event is passed through. */
export function coalesceDeltaEvents(
  events: readonly ClientAssistantMessageEvent[],
): ClientAssistantMessageEvent[] {
  const out: ClientAssistantMessageEvent[] = [];
  for (const event of events) {
    const previous = out[out.length - 1];
    if (previous && canMerge(previous, event)) {
      out[out.length - 1] = { ...previous, delta: `${previous.delta}${event.delta}` };
      continue;
    }
    out.push(event);
  }
  return out;
}
