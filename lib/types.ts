// Types mirrored from pi-mono coding-agent session-manager

import type { SessionOrigin } from "./session-origin.ts";
// Subagent run types. **`import type` on purpose**: `lib/subagent-artifacts.ts`
// reads the filesystem (`node:fs`), and `lib/types.ts` is imported by client
// components. A value import here would drag `node:fs` into the browser bundle;
// a type-only import/re-export is erased at compile time, so client code can
// name these shapes without pulling in the server module. Never import the
// implementation modules below with a plain `import { ... }`.
import type { SubagentDiskStatus, SubagentUsage } from "./subagent-artifacts.ts";
import type { SubagentChildSummary, SubagentDiskRun } from "./subagent-runs.ts";
// `lib/subagent-timeline.ts` reads the child session with `node:fs` as well, so the
// timeline item is forwarded as a type for the same reason (see the note above).
import type { SubagentTimelineItem } from "./subagent-timeline.ts";

export interface SessionHeader {
  type: "session";
  version?: number;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

export interface SessionEntryBase {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
}

export interface TextContent {
  type: "text";
  text: string;
  /**
   * Placeholder slot inserted by `lib/streaming-message.ts` when a delta arrives
   * for an index the client never saw a start event for (head-truncated SSE
   * replay). It keeps the array dense so index alignment holds; renderers and
   * text extraction drop it. Never persisted.
   */
  padding?: boolean;
}

export interface ImageContent {
  type: "image";
  /** Absolute path under project cwd (e.g. .annovibe-uploads/...) */
  path?: string;
  name?: string;
  source?: {
    type: "base64" | "url";
    media_type?: string;
    data?: string;
    url?: string;
  };
  data?: string;
  mimeType?: string;
  /** UI-only: inline base64 payload was omitted from the initial history load. */
  deferred?: boolean;
  /** UI-only: index of this block inside the owning message's content array. */
  blockIndex?: number;
  /** UI-only: toolCallId used to look the payload up on demand. */
  toolCallId?: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  /** UI-only: text omitted from the initial history load; fetched on expand. */
  deferred?: boolean;
}

export interface ToolCallContent {
  type: "toolCall";
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  /** UI-only: partial JSON arguments while a tool call is still streaming. */
  rawInput?: string;
}

export type AssistantContentBlock = TextContent | ImageContent | ThinkingContent | ToolCallContent;

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp?: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantContentBlock[];
  model: string;
  provider: string;
  stopReason?: string;
  errorMessage?: string;
  timestamp?: number;
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      total: number;
    };
  };
}

export interface BashExecutionMessage {
  role: "bashExecution";
  command: string;
  output: string;
  exitCode: number | undefined;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
  timestamp: number;
  /** True for the `!!` prefix: output is hidden from the model context. */
  excludeFromContext?: boolean;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName?: string;
  content: (TextContent | ImageContent)[];
  isError?: boolean;
  details?: unknown;
  timestamp?: number;
}

export interface CustomMessage {
  role: "custom";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  display: boolean;
  details?: unknown;
  timestamp?: number;
}

export type AgentMessage = UserMessage | AssistantMessage | ToolResultMessage | BashExecutionMessage | CustomMessage;

export interface SessionMessageEntry extends SessionEntryBase {
  type: "message";
  message: AgentMessage;
}

export interface ThinkingLevelChangeEntry extends SessionEntryBase {
  type: "thinking_level_change";
  thinkingLevel: string;
}

export interface ModelChangeEntry extends SessionEntryBase {
  type: "model_change";
  provider: string;
  modelId: string;
}

export interface CompactionEntry extends SessionEntryBase {
  type: "compaction";
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  details?: unknown;
  fromHook?: boolean;
}

export interface BranchSummaryEntry extends SessionEntryBase {
  type: "branch_summary";
  fromId: string;
  summary: string;
  details?: unknown;
  fromHook?: boolean;
}

export interface CustomEntry extends SessionEntryBase {
  type: "custom";
  customType: string;
  data?: unknown;
}

export interface CustomMessageEntry extends SessionEntryBase {
  type: "custom_message";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  details?: unknown;
  display: boolean;
}

export interface LabelEntry extends SessionEntryBase {
  type: "label";
  targetId: string;
  label: string | undefined;
}

export interface SessionInfoEntry extends SessionEntryBase {
  type: "session_info";
  name?: string;
}

export type SessionEntry =
  | SessionMessageEntry
  | ThinkingLevelChangeEntry
  | ModelChangeEntry
  | CompactionEntry
  | BranchSummaryEntry
  | CustomEntry
  | CustomMessageEntry
  | LabelEntry
  | SessionInfoEntry;

export type FileEntry = SessionHeader | SessionEntry;

export type ExtensionNotifyType = "info" | "warning" | "error";

export interface ExtensionStatusItem {
  key: string;
  text: string;
}

export interface ExtensionWidgetItem {
  key: string;
  lines: string[];
  placement?: string;
}

export interface ExtensionDialogRequest {
  id: string;
  method: "select" | "confirm" | "input" | "editor";
  title: string;
  options?: string[];
  message?: string;
  placeholder?: string;
  prefill?: string;
}

export interface ExtensionNotice {
  id: string;
  message: string;
  type: ExtensionNotifyType;
}

export interface SlashCommandInfo {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
  /** Skill frontmatter `disable-model-invocation: true` — visible, but not auto-invoked by the model. */
  disableModelInvocation?: boolean;
}

export interface BranchPreview {
  role?: "user" | "assistant";
  text: string;
}

export interface SessionTreeNode {
  entry: SessionEntry;
  children: SessionTreeNode[];
  label?: string;
  /** Entry ids contracted into this node by projectTreeForResponse. */
  compressedEntryIds?: string[];
  /** Preview of the last message inside a contracted chain (used when the surviving node is not a message). */
  branchPreview?: BranchPreview;
}

export interface SessionInfo {
  path: string;
  id: string;
  cwd: string;
  cwdExists?: boolean;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  /** True when messageCount was taken from the file head, not the whole session. */
  messageCountApproximate?: boolean;
  firstMessage: string;
  parentSessionId?: string; // set if this session was forked from another
  /**
   * Where this file sits in the sessions directory, derived from the path shape
   * (`classifySessionOrigin()`) with the header's `parentSession` only breaking
   * the 2-segment tie. Required on purpose: every construction point states it,
   * and "cannot tell" is `"unknown"`, never a silent absence.
   */
  origin: SessionOrigin;
  sessionKind?: "workbench" | "chat";
  createdBy?: "launcher" | "fork" | "manual";
  sessionMeta?: {
    sessionKind: "workbench" | "chat";
    lastToolNames: string[];
    createdBy: "launcher" | "fork" | "manual";

    createdAt: string;
    initialSourcePath?: string;
    initialKernel?: "r" | "python";
  } | null;
}

export interface ProjectInfo {
  cwd: string;
  name?: string;
  displayName: string;
  chatCount: number;
  lastAccessed: string | null;
  created: string | null;
  hidden?: boolean;
  pinned?: boolean;
  sortOrder?: number | null;
  exists: boolean;
  source: "session" | "manual" | "both";
}

export interface SessionContext {
  messages: AgentMessage[];
  /**
   * Parallel to `messages`. Usually the session entry id; when one entry
   * projects to multiple messages (compaction system + summary), extras use
   * `${entryId}:extra:${n}` and Fork/Continue must call `realEntryId()` first.
   */
  entryIds: string[];
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
  /** Compaction summaries present in the rendered context, with folded-away counts. */
  compactions?: CompactionShadowMeta[];
}

/** Metadata for one compaction summary rendered in the context. */
export interface CompactionShadowMeta {
  /** The compaction entry id (== the entryIds value of the rendered summary message). */
  entryId: string;
  /** Number of message entries folded away before firstKeptEntryId. */
  shadowedCount: number;
}

/** One compaction's folded-away history, returned lazily by /api/sessions/[id]/shadowed. */
export interface ShadowedMessageGroup {
  compactionEntryId: string;
  firstKeptEntryId: string;
  messages: AgentMessage[];
  entryIds: string[];
}

// Subagent runs (GET /api/sessions/[id]/subagents)
// Re-exported as types only — see the import note at the top of this file.
export type { SubagentChildSummary, SubagentDiskRun, SubagentDiskStatus, SubagentUsage };

export interface SubagentRunsResponse {
  sessionId: string;
  runs: SubagentDiskRun[];
  /**
   * `scanCapped` counts artifact files never inspected because the metadata walk
   * hit `MAX_META_SCAN`. Without it, "no more runs" and "we stopped looking" look
   * identical to a caller.
   */
  omitted: { runs: number; children: number; scanCapped?: number };
  artifactsAvailable: boolean;
  /** 父会话目录下没有任何子 agent 痕迹 */
  empty: boolean;
}

// Subagent drill-down (GET /api/sessions/[id]/subagents/[runId])
// Forwarded as a type only — see the import note at the top of this file.
export type { SubagentTimelineItem };

export interface SubagentRunDetailResponse {
  /** URL 里的会话 id，不是 header uuid */
  sessionId: string;
  runId: string;
  /** 该 run 里被钻取的子节点下标 */
  child: number;
  /** 列表路由的同一份 summary；该 run/child 在磁盘上没有 meta 时为 null */
  summary: SubagentChildSummary | null;
  /** `view === "output"` 时为 null */
  timeline: {
    /** 最老在前，UI 可直接 map */
    items: SubagentTimelineItem[];
    hasEarlier: boolean;
    bytesRead: number;
    fileBytes: number;
  } | null;
  /** `view === "timeline"` 时为 null */
  output: {
    text: string;
    /** 只取了尾部 maxOutputBytes */
    truncated: boolean;
    /** 整个文件的字节数，不是窗口大小 */
    bytes: number;
  } | null;
  /** 非致命降级：字段存在即“这部分拿不到”，整个响应仍是 200 */
  degraded?: {
    /**
     * `budget`：读取预算（`MAX_TIMELINE_BYTES_READ`）在文件头之前就停住了，
     * 所以这一页偏短（有时为空）而更早的条目确实存在。
     */
    timeline?: "no-session" | "unreadable" | "budget";
    output?: "no-artifact" | "unreadable";
  };
}

/**
 * Client-side record for one drill-down row: the response plus state only the
 * hook can know. Never produced by a route, never sent over the wire — the
 * server type above stays free of client bookkeeping.
 */
export interface SubagentRunDetailRecord extends SubagentRunDetailResponse {
  /**
   * 更早的条目被读取预算挡住了：同一下 offset 再请求一次只会拿到同一个空页，
   * 所以交互上应停在这里并解释原因（`docs/tech-debt.md` §20 item 2）。
   */
  stalled?: boolean;
}

// RPC types
export interface RpcSessionState {
  model?: { provider: string; id: string; contextWindow?: number };
  thinkingLevel: string;
  isStreaming: boolean;
  isCompacting: boolean;
  sessionFile?: string;
  sessionId: string;
  sessionName?: string;
  messageCount: number;
}
