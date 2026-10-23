import type { ThinkingItem } from "@/components/process-panel-types";
import type {
  AssistantContentBlock,
  AssistantMessage,
  TextContent,
  ToolCallContent,
  ToolResultMessage,
} from "@/lib/types";

export interface AssistantProcessData {
  tools: ToolCallContent[];
  thinkingBlocks: ThinkingItem[];
  visibleBlocks: AssistantContentBlock[];
}

export function buildToolCallDurations(
  toolResults?: Map<string, ToolResultMessage>,
  messageTimestamp?: number,
): Map<string, number> {
  const durations = new Map<string, number>();
  if (!toolResults || !messageTimestamp) return durations;

  for (const [toolCallId, result] of toolResults) {
    if (!result.timestamp) continue;
    const secs = Math.round((result.timestamp - messageTimestamp) / 1000);
    if (secs > 0) durations.set(toolCallId, secs);
  }

  return durations;
}

export function buildAssistantProcessData(
  blocks: AssistantContentBlock[],
  streamingDurations: Map<number, number>,
  thinkingDurationFromFile?: number,
  options: { entryId?: string; sessionId?: string | null } = {},
): AssistantProcessData {
  const tools: ToolCallContent[] = [];
  const thinkingBlocks: ThinkingItem[] = [];
  const visibleBlocks: AssistantContentBlock[] = [];

  for (const [index, block] of blocks.entries()) {
    if (block.type === "thinking") {
      thinkingBlocks.push({
        content: block.thinking,
        duration: streamingDurations.get(index) ?? thinkingDurationFromFile,
        ...(block.deferred
          ? {
              deferred: true,
              blockIndex: index,
              entryId: options.entryId,
              sessionId: options.sessionId ?? undefined,
            }
          : {}),
      });
      continue;
    }

    if (block.type === "toolCall") {
      tools.push(block);
      continue;
    }

    visibleBlocks.push(block);
  }

  return { tools, thinkingBlocks, visibleBlocks };
}

export function getAssistantTextContent(blocks: AssistantContentBlock[]): string {
  return blocks
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

export function estimateAssistantCharCount(blocks: AssistantContentBlock[]): number {
  let chars = 0;

  for (const block of blocks) {
    if (block.type === "text") {
      chars += block.text.length;
      continue;
    }

    if (block.type === "thinking") {
      chars += block.thinking.length;
      continue;
    }

    if (block.type === "toolCall") {
      chars += JSON.stringify(block.input ?? {}).length;
    }
  }

  return chars;
}

export function estimateAssistantTokenCount(blocks: AssistantContentBlock[]): number {
  return Math.round(estimateAssistantCharCount(blocks) / 4);
}

export function formatUsage(usage: NonNullable<AssistantMessage["usage"]>): string {
  const parts = [];
  if (usage.input) parts.push(`${usage.input.toLocaleString()} in`);
  if (usage.output) parts.push(`${usage.output.toLocaleString()} out`);
  if (usage.cacheRead) parts.push(`${usage.cacheRead.toLocaleString()} cache`);
  return parts.join(" · ");
}
