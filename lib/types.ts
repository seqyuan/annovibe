// Types mirrored from pi-mono coding-agent session-manager

import type { SessionOrigin } from "./session-origin.ts";
// `createdBy`'s closed set belongs to the session meta store (`normalizeMeta()` folds
// anything outside it). Type-only import for the same reason as the ones below:
// `lib/session-meta-store.ts` reads the filesystem.
import type { SessionCreatedBy } from "./session-meta-store.ts";
// Subagent run types. **`import type` on purpose**: `lib/subagent-artifacts.ts`
// reads the filesystem (`node:fs`), and `lib/types.ts` is imported by client
// components. A value import here would drag `node:fs` into the browser bundle;
// a type-only import/re-export is erased at compile time, so client code can
// name these shapes without pulling in the server module. Never import the
// implementation modules below with a plain `import { ... }`.
// The capability-ceiling snapshot rides along on the `subagent_capabilities` reply.
// Type-only import: `lib/subagent-ceiling-model.ts` is import-free (no fs / SDK), but
// the wire shape belongs to that module so the closed sets have exactly one owner.
import type { SubagentCeilingSnapshotWire } from "./subagent-ceiling-model.ts";
import type { SubagentDiskStatus, SubagentUsage } from "./subagent-artifacts.ts";
import type { SubagentChildSummary, SubagentDiskRun } from "./subagent-runs.ts";
// Same rule for the run-state table: it is a frozen array of literals with no
// imports at all, but client code only needs the *type* here.
import type { SubagentUpstreamRunState } from "./subagent-run-states.ts";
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

export interface Usage {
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
}

/** 会话用量上线形状（/api/sessions/[id] 的 sessionUsage）：total 四元组 + 摘要小计。 */
export interface SessionUsageWire {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** compaction + branch_summary 摘要小计；零或缺失为 null。 */
  summary?: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantContentBlock[];
  model: string;
  provider: string;
  stopReason?: string;
  errorMessage?: string;
  timestamp?: number;
  usage?: Usage;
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
  /** 生成摘要的 LLM 调用用量（SDK 有；此前本仓漏掉，导致会话消耗少算）。 */
  usage?: Usage;
}

export interface BranchSummaryEntry extends SessionEntryBase {
  type: "branch_summary";
  fromId: string;
  summary: string;
  details?: unknown;
  fromHook?: boolean;
  usage?: Usage;
}

/** 任意类别的用量记录（如 cache_warm），SDK `usage` entry。 */
export interface UsageEntry extends SessionEntryBase {
  type: "usage";
  kind: string;
  provider: string;
  model: string;
  usage: Usage;
  note?: string;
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
  | UsageEntry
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
  createdBy?: SessionCreatedBy;
  sessionMeta?: {
    sessionKind: "workbench" | "chat";
    lastToolNames: string[];
    createdBy: SessionCreatedBy;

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

// ── Subagent control plane (POST /api/agent/[id] → `subagent_*`) ──────────────
//
// These are the **projected** shapes produced by
// `lib/subagent-control-projection.ts`, not pi-subagents' raw RPC replies: every
// absolute path (`sessionFile` / `asyncDir` / `cwd`) and every field the
// projection does not name is dropped before the data leaves the server.
// Clients gate their buttons on `available` / `actions` / `events` only — never
// on a version number, and never by probing the extension themselves.
//
// `available: false` is a normal answer (pi-subagents not installed, no bridge,
// or the bridge belongs to a different session), not an error.

export type SubagentControlAction = "status" | "steer" | "interrupt" | "stop" | "cost";

/** How the capability answer was obtained: an early `ready` event, a `ping`, or nothing. */
export type SubagentControlCapabilitySource = "ready" | "ping" | "absent";

export type SubagentControlUnavailableReason =
  /** no bridge answered `ping` (package not installed / extension inactive) */
  | "not-installed"
  /** a bridge exists but the RPC round-trip failed */
  | "no-rpc"
  /** the bridge answered for a *different* session id (stale extension context) */
  | "stale-context";

export interface SubagentControlEvents {
  jobsChanged: boolean;
  childStatus: boolean;
  asyncComplete: boolean;
}

export interface SubagentControlCapabilities {
  available: boolean;
  source: SubagentControlCapabilitySource;
  reason?: SubagentControlUnavailableReason;
  actions: SubagentControlAction[];
  events: SubagentControlEvents;
  /**
   * The capability ceiling (`off` / `dry-run` / `enforce`) as the server sees it.
   *
   * `null` / absent = **not wired** (no ceiling box in this wrapper) — the panel
   * then renders no hint at all, which is exactly the pre-ceiling experience.
   * `available: false` does *not* imply `ceiling: null`: an install without
   * pi-subagents has no control bridge but the ceiling box still knows its mode,
   * and “enforce is on but nothing is registered” is the one thing the user must
   * be able to see without reading `get_state`'s JSON.
   */
  ceiling?: SubagentCeilingSnapshotWire | null;
}

export interface SubagentUsageSnapshot {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  turns: number;
}

/** One foreground child row of a `status` reply. */
export interface SubagentStatusChildSnapshot {
  index: number;
  agent: string;
  runId?: string;
  workflowKey?: string;
  model?: string;
  requestedModel?: string;
  thinking?: string;
  context?: "fresh" | "fork";
  exitCode?: number;
  processSignal?: string;
  detached?: boolean;
  interrupted?: boolean;
  timedOut?: boolean;
  stopped?: boolean;
  contextOverflow?: boolean;
  outputPartial?: boolean;
  outputState?: "present" | "absent" | "unknown";
  error?: string;
  usage: SubagentUsageSnapshot;
}

/** Opaque-key display row from `data.fleet`. Never carries a run/async id. */
export interface SubagentStatusFleetEntrySnapshot {
  key: string;
  agent: string;
  role?: string;
  model?: string;
  effort?: string;
  startedAt?: number;
  goal?: string;
  tokens: { input: number; output: number; total: number };
}

export interface SubagentStatusFleetSnapshot {
  totalActive: number;
  omitted: number;
  entries: SubagentStatusFleetEntrySnapshot[];
}

export interface SubagentStatusNodeActivitySnapshot {
  state?: string;
  currentTool?: string;
  turnCount?: number;
  toolCount?: number;
}

/** One node of the bounded async snapshot; `id` *is* the async run id here. */
export interface SubagentStatusNodeSnapshot {
  id: string;
  kind: string;
  label: string;
  state: string;
  agent?: string;
  model?: string;
  thinking?: string;
  startedAt?: number;
  updatedAt?: number;
  endedAt?: number;
  activity?: SubagentStatusNodeActivitySnapshot;
  children: SubagentStatusNodeSnapshot[];
}

export interface SubagentStatusAsyncSnapshot {
  generatedAt?: number;
  omitted?: { runs: number; children: number; byteLimitExceeded: boolean };
  runs: SubagentStatusNodeSnapshot[];
}

export interface SubagentStatusSnapshot {
  mode?: "single" | "parallel" | "chain" | "workflow" | "management";
  runId?: string;
  toolCallId?: string;
  asyncId?: string;
  context?: "fresh" | "fork" | "mixed";
  background?: boolean;
  timedOut?: boolean;
  stopped?: boolean;
  isError?: boolean;
  results: SubagentStatusChildSnapshot[];
  fleet?: SubagentStatusFleetSnapshot;
  asyncSnapshot?: SubagentStatusAsyncSnapshot;
}

export interface SubagentStatusResult {
  snapshot: SubagentStatusSnapshot;
  /** Human summary from the extension, path-redacted and truncated. */
  text?: string;
}

export interface SubagentCostChildSnapshot {
  label: string;
  agent?: string;
  runId?: string;
  usage: SubagentUsageSnapshot;
}

export interface SubagentCostSnapshot {
  version: 1;
  parent: SubagentUsageSnapshot;
  children: SubagentCostChildSnapshot[];
  childTotal: SubagentUsageSnapshot;
  total: SubagentUsageSnapshot;
  /** Non-zero means `childTotal` is a lower bound. */
  unresolvedAsyncChildren: number;
}

/** `steer` / `interrupt` acceptance receipt. */
export interface SubagentControlReceipt {
  ok: true;
  runId?: string;
  /** `delivered` = the child consumed it; `queued` = it will. */
  deliveryStatus?: "delivered" | "queued";
}

/**
 * `stop` acceptance receipt.
 *
 * `state: "stopping"` acknowledges that the stop operation was **accepted for
 * that run**; it is not terminal proof that anything has exited. Read `status`
 * (and the process-terminal evidence it carries) to establish termination.
 *
 * 除 `stopping`（受理专用写法）外，其余取值**从 `lib/subagent-run-states.ts` 的
 * 唯一状态表派生**（审计 R6-F6：这里曾手写 8 个字面量，缺 `partial` / `rejected`）。
 */
export type SubagentStopReceiptState = "stopping" | SubagentUpstreamRunState;

export interface SubagentStopReceipt {
  ok: true;
  runId?: string;
  state?: SubagentStopReceiptState;
  childId?: string;
}

/** Forwarded `subagents:rpc:v1` lifecycle event (`emit` → SSE). */
export interface SubagentControlEventPayload {
  type: "subagent_control_event";
  event: "jobsChanged" | "childStatus" | "asyncComplete";
  runId?: string;
  childId?: string;
  status?: string;
  agent?: string;
  stepIndex?: number;
  ts?: number;
}
