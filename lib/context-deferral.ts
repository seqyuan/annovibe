import type { AgentMessage, ImageContent } from "./types";
import { isContentBlock } from "./content-blocks.ts";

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
    if (!Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((block) => {
      if (!isContentBlock(block) || block.type !== "thinking") return block;
      if (typeof block.thinking !== "string" || block.thinking.trim() === "") return block;
      changed = true;
      return { ...block, thinking: "", deferred: true };
    });
    return changed ? { ...message, content } : message;
  }

  if (message.role === "toolResult" && options.deferToolResultImages) {
    if (!Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((block) => {
      if (!isContentBlock(block) || block.type !== "image") return block;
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
      if (!Array.isArray(message.content)) continue;
      if (message.content.some((block) => isContentBlock(block) && block.type === "thinking" && block.deferred)) return true;
    } else if (message.role === "toolResult") {
      if (!Array.isArray(message.content)) continue;
      if (message.content.some((block) => isContentBlock(block) && block.type === "image" && block.deferred)) return true;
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
      if (!Array.isArray(message.content)) continue;
      if (
        !options.deferThinking
        && message.content.some((block) => isContentBlock(block) && block.type === "thinking" && block.deferred)
      ) {
        return false;
      }
    } else if (message.role === "toolResult") {
      if (!Array.isArray(message.content)) continue;
      if (
        !options.deferToolResultImages
        && message.content.some((block) => isContentBlock(block) && block.type === "image" && block.deferred)
      ) {
        return false;
      }
    }
  }
  return true;
}
