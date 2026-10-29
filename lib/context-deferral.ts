import type { AgentMessage, ImageContent } from "./types";

export interface ContextDeferralOptions {
  /** Omit thinking text; the UI fetches it when the block is expanded. */
  deferThinking?: boolean;
  /** Omit inline base64 tool-result images; the UI fetches them on demand. */
  deferToolResultImages?: boolean;
}

function stripInlineImageData(image: ImageContent): ImageContent | null {
  if (image.path) return null;
  const inlineData = image.data ?? image.source?.data;
  if (!inlineData) return null;
  const stripped: ImageContent = { ...image, deferred: true };
  delete stripped.data;
  if (stripped.source) {
    const source = { ...stripped.source };
    delete source.data;
    stripped.source = source;
  }
  return stripped;
}

/**
 * Defer the expensive parts of a context message without changing block
 * indices: thinking text becomes empty, inline tool-result images keep their
 * slot but lose the base64 payload. Fork/navigation still use the same entry
 * ids, and the UI can fetch a block by index.
 *
 * Kept dependency-free (type-only imports) so it is unit-testable under
 * `node --test`.
 */
export function applyContextDeferral(
  message: AgentMessage,
  options: ContextDeferralOptions,
): AgentMessage {
  if (message.role === "assistant" && options.deferThinking) {
    let changed = false;
    const content = message.content.map((block) => {
      if (block.type !== "thinking" || block.thinking.trim() === "") return block;
      changed = true;
      return { ...block, thinking: "", deferred: true };
    });
    return changed ? { ...message, content } : message;
  }

  if (message.role === "toolResult" && options.deferToolResultImages) {
    let changed = false;
    const content = message.content.map((block) => {
      if (block.type !== "image") return block;
      const stripped = stripInlineImageData(block);
      if (!stripped) return block;
      changed = true;
      return stripped;
    });
    return changed ? { ...message, content } : message;
  }

  return message;
}

/** True when a context was built with deferred payloads. */
export function hasDeferredBlocks(messages: readonly AgentMessage[]): boolean {
  for (const message of messages) {
    if (message.role === "assistant") {
      if (message.content.some((block) => block.type === "thinking" && block.deferred)) return true;
    } else if (message.role === "toolResult") {
      if (message.content.some((block) => block.type === "image" && block.deferred)) return true;
    }
  }
  return false;
}

/**
 * Cached deferred payloads cannot be "undeferred". Reuse the cache only when
 * every deferred kind already present is also requested this time. A full
 * (non-deferred) cache is always compatible — callers can still apply deferral
 * via `mapMessage` / `applyContextDeferral`.
 */
export function deferralCompatible(
  messages: readonly AgentMessage[],
  options: ContextDeferralOptions,
): boolean {
  for (const message of messages) {
    if (message.role === "assistant") {
      if (
        !options.deferThinking
        && message.content.some((block) => block.type === "thinking" && block.deferred)
      ) {
        return false;
      }
    } else if (message.role === "toolResult") {
      if (
        !options.deferToolResultImages
        && message.content.some((block) => block.type === "image" && block.deferred)
      ) {
        return false;
      }
    }
  }
  return true;
}
