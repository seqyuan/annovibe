/**
 * Message object identity reuse.
 *
 * The session file is the durable baseline: every reload/reconcile rebuilds the
 * message array from freshly parsed entries. Without identity reuse every
 * already-rendered `MessageView` receives a brand-new object and the `memo`
 * comparison is a no-op, so the whole history re-renders at the end of a run.
 *
 * Invariant: a persisted entry is written once and never rewritten in place, so
 * the same `entryId` always carries the same content. `sameMessageShape` is the
 * cheap safety net for that assumption (role + timestamp + block count).
 *
 * Runtime-neutral (only `import type`), so `npm test` can require it.
 */

import type { AgentMessage } from "./types";

/**
 * Cheap per-block fingerprint (O(1) per block).
 *
 * The block *count* alone is not enough: the completion overlay
 * (`lib/completion-overlay.ts`) exists exactly because a file copy can hold a
 * truncated assistant message — same block count, shorter text. Comparing the
 * text/thinking lengths keeps the complete SSE version authoritative while a
 * deferred-thinking reload (blanked text on both sides) still reuses identity.
 */
function blockSignature(block: unknown): string {
  if (!block || typeof block !== "object") return "?";
  const value = block as { type?: unknown; text?: unknown; thinking?: unknown; toolCallId?: unknown; id?: unknown };
  switch (value.type) {
    case "text":
      return `text:${typeof value.text === "string" ? value.text.length : -1}`;
    case "thinking":
      return `thinking:${typeof value.thinking === "string" ? value.thinking.length : -1}`;
    case "toolCall":
      return `toolCall:${String(value.toolCallId ?? value.id ?? "")}`;
    default:
      return String(value.type ?? "");
  }
}

export function sameMessageShape(left: AgentMessage, right: AgentMessage): boolean {
  if (left === right) return true;
  if (left.role !== right.role) return false;
  const lt = (left as { timestamp?: unknown }).timestamp;
  const rt = (right as { timestamp?: unknown }).timestamp;
  if (lt !== rt) return false;
  if (left.role === "assistant") {
    const lb = (left as { content?: unknown }).content;
    const rb = (right as { content?: unknown }).content;
    if (!Array.isArray(lb) || !Array.isArray(rb)) return true;
    if (lb.length !== rb.length) return false;
    for (let i = 0; i < lb.length; i++) {
      if (blockSignature(lb[i]) !== blockSignature(rb[i])) return false;
    }
  }
  return true;
}

/**
 * Return `incoming` with objects swapped for their `current` twin when the
 * entry id (or, for id-less optimistic messages, the position) matches and the
 * shape is compatible. Returns `current` itself when nothing changed.
 */
export function reuseMessageIdentity(
  current: readonly AgentMessage[],
  currentEntryIds: readonly (string | undefined)[],
  incoming: readonly AgentMessage[],
  incomingEntryIds: readonly (string | undefined)[],
): AgentMessage[] {
  if (current.length === 0 || incoming.length === 0) return incoming as AgentMessage[];
  const sameLength = current.length === incoming.length;
  const byEntryId = new Map<string, AgentMessage>();
  const byIndex: (AgentMessage | undefined)[] = [];
  for (let i = 0; i < current.length; i++) {
    const id = currentEntryIds[i];
    if (id) byEntryId.set(id, current[i]);
    byIndex[i] = current[i];
  }
  let changed = false;
  const next = incoming.map((message, index) => {
    const id = incomingEntryIds[index];
    const candidate = id ? byEntryId.get(id) : (sameLength ? byIndex[index] : undefined);
    if (candidate && sameMessageShape(candidate, message)) return candidate;
    changed = true;
    return message;
  });
  // Length changes must always produce a new array — a strict prefix of the
  // current list matches every id yet still has to shrink the rendered list.
  if (!changed && sameLength) return current as AgentMessage[];
  return next;
}
