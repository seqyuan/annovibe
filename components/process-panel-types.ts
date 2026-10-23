import type { ToolStatus } from "@/components/ToolStatusBadge";
import type { ToolKind } from "@/lib/tool-presenter";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";

export interface ThinkingItem {
  content: string;
  duration?: number;
  /** Payload omitted from the initial history load; fetched on expand. */
  deferred?: boolean;
  blockIndex?: number;
  entryId?: string;
  sessionId?: string;
}

export interface ToolMeta {
  label: string;
  summary: string;
  kind: ToolKind;
}

export interface ToolItem {
  type: "tool";
  tool: ToolCallContent;
  result?: ToolResultMessage;
  status: ToolStatus;
  duration?: number;
  meta: ToolMeta;
}

export interface ThinkingRowItem {
  type: "thinking";
  key: string;
  content: string;
  duration?: number;
  deferred?: boolean;
  blockIndex?: number;
  entryId?: string;
  sessionId?: string;
}

export type ProcessItem = ToolItem | ThinkingRowItem;

export interface ContextGroupItem {
  type: "contextGroup";
  key: string;
  tools: ToolItem[];
}

export type DisplayItem = ToolItem | ThinkingRowItem | ContextGroupItem;
