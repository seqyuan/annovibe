import { createAgentSessionFromServices, createAgentSessionServices, getAgentDir, SessionManager, SettingsManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { cacheSessionPath, invalidateCachedSessionContext } from "./session-reader";
import type { AgentSessionLike, ModelLike, ModelRegistryLike, ToolInfo } from "./pi-types";
import { readAnnoVibeSettings } from "./annovibe-settings";
import { registerAnnoVibePlotKernelExtension } from "./plot-kernel-extension";
import { registerAnnoVibeMemoryExtension } from "./memory-extension";
import { registerAnnoVibeGoalModeExtension } from "./goal-mode-extension";
import {
  isVisualizationHarness,
  stripWidgetPromptBlocks,
  withWidgetCapabilityPrompt,
} from "./widget-prompt";
import { withWidgetGuidelinesForMessage } from "./widget-guidelines";
import { hasPlotModeTool, stripPlotModePrompt, withPlotModePrompt } from "./plot-prompt";
import {
  buildGlobalHarnessContext,
  buildGlobalSoulContext,
  buildProjectMemoryContext,
  getContextFileName,
  getGlobalHarnessPath,
  getGlobalSoulPath,
  getProjectMemoryPath,
} from "./context-files";
import { readFileSync, existsSync, statSync } from "fs";
import { dirname, join } from "path";
import { createRequire } from "module";
import { randomUUID } from "crypto";
import { getPiSubagentsStatus } from "./subagents";
import { PRESET_FULL, SUBAGENT_TOOL_NAME } from "./tool-presets";
import { getSessionMeta, setSessionMeta, updateSessionMeta } from "./session-meta-store";
import { bumpSessionIndex, bumpProjectIndex, bumpSessionIndexBySessionId } from "./session-index-watch";
import { injectImChannelPrompt } from "./im/system-prompt";
import { parseWorkbenchKernelState, buildKernelStateSummary } from "./workbench-kernel-state";
import { planEventReplay } from "./sse-replay";
import { installStreamReadErrorRetryCompat } from "./agent-retry-compat";

const localRequire = createRequire(import.meta.url);

// ============================================================================
// Types
// ============================================================================

export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

/**
 * Stable fallback id for a just-completed message when the persisted session
 * entry can't be matched (the file may still hold a partial copy). Derived from
 * role + timestamp + content hash; used only for client-side dedup/tracking of
 * a single delivery — the file reload later replaces it with the real entry id.
 */
function syntheticEntryId(message: { role?: unknown; timestamp?: unknown; content?: unknown }): string | null {
  const role = typeof message.role === "string" ? message.role : null;
  if (!role) return null;
  const ts = typeof message.timestamp === "number" ? message.timestamp : 0;
  let hash = 0;
  try {
    const s = JSON.stringify(message.content ?? "");
    for (let i = 0; i < s.length; i++) {
      hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
    }
  } catch {
    // Non-serializable content — hash over the empty string.
  }
  return `synth:${role}:${ts}:${(hash >>> 0).toString(36)}`;
}

type EventListener = (event: AgentEvent) => void;
type BusyOperation = "prompt" | "steer" | "follow_up" | "compact";

export class SessionBusyError extends Error {
  readonly code = "SESSION_BUSY";

  constructor(sessionId: string) {
    super(`Session ${sessionId} is already processing another command`);
    this.name = "SessionBusyError";
  }
}

export function isSessionBusyError(error: unknown): error is SessionBusyError {
  return error instanceof SessionBusyError
    || (!!error && typeof error === "object" && (error as { code?: unknown }).code === "SESSION_BUSY");
}

/** Classified compaction failure surfaced to the client for a clean message. */
export class CompactionError extends Error {
  readonly code = "COMPACTION_ERROR";

  constructor(readonly reason: "too-short" | "already-compacted" | "cancelled" | "failed", message: string) {
    super(message);
    this.name = "CompactionError";
  }
}

/** Map pi's compaction failures to stable, user-friendly classifications. */
export function classifyCompactionError(error: unknown): CompactionError {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (lower.includes("already compacted")) {
    return new CompactionError("already-compacted", "This session has already been compacted");
  }
  if (lower.includes("too small") || lower.includes("nothing to compact") || lower.includes("too short")) {
    return new CompactionError("too-short", "Conversation is too short to compact");
  }
  if (lower.includes("cancelled") || lower.includes("abort")) {
    return new CompactionError("cancelled", "Compaction was cancelled");
  }
  return new CompactionError("failed", message || "Compaction failed");
}

type RuntimePhase = "idle" | "waiting_model" | "streaming" | "running_tools" | "compacting";
const DEFAULT_ACTIVE_TOOL_NAMES = PRESET_FULL;

export interface RuntimeSessionStatus {
  sessionId: string;
  sessionFile: string;
  cwd: string | null;
  busy: boolean;
  operations: BusyOperation[];
  isStreaming: boolean;
  isCompacting: boolean;
  phase: RuntimePhase;
  model: { provider: string; id: string } | null;
  activeTools: Array<{ id: string; name: string }>;
  runStartedAt: string | null;
  firstModelEventAt: string | null;
  lastEventAt: string | null;
  lastEventType: string | null;
  uptimeMs: number | null;
  waitingForModelMs: number | null;
  pendingMessageCount: number | null;
  errorMessage: string | null;
}

export interface RuntimeStatus {
  busy: boolean;
  activeSessions: number;
  busySessions: RuntimeSessionStatus[];
  sessions: RuntimeSessionStatus[];
}

// ============================================================================
// AgentSessionWrapper
// Wraps AgentSession with the same interface the rest of the app expects
// ============================================================================

export class AgentSessionWrapper {
  private listeners: EventListener[] = [];
  private replayEvents: AgentEvent[] = [];
  private unsubscribe: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingAgentEndTimer: ReturnType<typeof setTimeout> | null = null;
  private onDestroyCallback: (() => void) | null = null;
  private busyOperations = new Set<BusyOperation>();
  private activeTools = new Map<string, string>();
  private currentRuntimePhase: RuntimePhase = "idle";
  private phaseStartedAtMs: number | null = null;
  private promptRunId = 0;
  private activePromptRunId: number | null = null;
  private abortedPromptRunId = 0;
  private runStartedAtMs: number | null = null;
  private firstModelEventAtMs: number | null = null;
  private lastEventAtMs: number | null = null;
  private lastEventType: string | null = null;
  private lastErrorMessage: string | null = null;
  private streamEpoch = randomUUID();
  private nextEventId = 1;
  private _alive = true;

  constructor(
    public readonly inner: AgentSessionLike,
    private readonly modelRegistry: ModelRegistryLike,
    private readonly options: { systemPromptDisabled?: boolean } = {},
  ) {
    installStreamReadErrorRetryCompat(inner);
  }

  get sessionId(): string {
    return this.inner.sessionId;
  }

  get sessionFile(): string {
    return this.inner.sessionFile ?? "";
  }

  isAlive(): boolean {
    return this._alive;
  }

  isBusy(): boolean {
    return this.busyOperations.size > 0 || this.inner.isStreaming || this.inner.isCompacting;
  }

  getRuntimeStatus(): RuntimeSessionStatus {
    const now = Date.now();
    const phase = this.getPhase();
    const model = this.inner.model ? { provider: this.inner.model.provider, id: this.inner.model.id } : null;
    return {
      sessionId: this.sessionId,
      sessionFile: this.sessionFile,
      cwd: getSessionCwd(this.inner),
      busy: this.isBusy(),
      operations: [...this.busyOperations],
      isStreaming: this.inner.isStreaming,
      isCompacting: this.inner.isCompacting,
      phase,
      model,
      activeTools: [...this.activeTools.entries()].map(([id, name]) => ({ id, name })),
      runStartedAt: formatRuntimeTime(this.runStartedAtMs),
      firstModelEventAt: formatRuntimeTime(this.firstModelEventAtMs),
      lastEventAt: formatRuntimeTime(this.lastEventAtMs),
      lastEventType: this.lastEventType,
      uptimeMs: this.runStartedAtMs ? Math.max(0, now - this.runStartedAtMs) : null,
      waitingForModelMs: phase === "waiting_model" && this.phaseStartedAtMs
        ? Math.max(0, now - this.phaseStartedAtMs)
        : null,
      pendingMessageCount: typeof this.inner.pendingMessageCount === "number" ? this.inner.pendingMessageCount : null,
      errorMessage: this.lastErrorMessage,
    };
  }

  start(): void {
    this.unsubscribe = this.inner.subscribe((event: AgentEvent) => {
      const runEvent = this.activePromptRunId !== null && event.__runId === undefined
        ? { ...event, __runId: this.activePromptRunId }
        : event;
      if (event.type === "message_end") {
        // AgentSession persists message_end after notifying subscribers. Defer
        // forwarding one microtask so the generated session entry id exists.
        queueMicrotask(() => this.forwardEvent(this.withLatestEntryId(runEvent)));
        return;
      }
      if (event.type === "agent_end") {
        // A provider may settle its prompt before AgentSession's final
        // message_end notification finishes the current promise/microtask chain.
        // Put agent_end on the next task so every final message gets persisted,
        // identified, and delivered before clients transition the run to idle.
        if (this.pendingAgentEndTimer) clearTimeout(this.pendingAgentEndTimer);
        this.pendingAgentEndTimer = setTimeout(() => {
          this.pendingAgentEndTimer = null;
          this.forwardEvent(runEvent);
        }, 0);
        return;
      }
      if (event.type === "agent_start" && this.pendingAgentEndTimer) {
        clearTimeout(this.pendingAgentEndTimer);
        this.pendingAgentEndTimer = null;
      }
      this.forwardEvent(runEvent);
    });
    this.resetIdleTimer();
    notifyRunningChange();
  }

  private forwardEvent(event: AgentEvent): void {
    const runEvent = this.activePromptRunId !== null && event.__runId === undefined
      ? { ...event, __runId: this.activePromptRunId }
      : event;
    this.recordRuntimeEvent(runEvent);
    if (event.type === "message_end" || event.type === "compaction_end" || event.type === "auto_compaction_end") {
      this.bumpSessionCwd();
    }
    const sequencedEvent = this.sequenceEvent(runEvent);
    this.bufferReplayEvent(sequencedEvent);
    this.resetIdleTimer();
    if (event.type === "agent_end" || event.type === "agent_start") notifyRunningChange();
    for (const listener of this.listeners) listener(sequencedEvent);
  }

  private withLatestEntryId(event: AgentEvent): AgentEvent {
    const message = event.message as { role?: unknown; timestamp?: unknown; content?: unknown } | undefined;
    if (!message || (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult")) {
      return event;
    }
    try {
      const entries = this.inner.sessionManager.getEntries() as Array<{ type?: string; id?: string; message?: unknown }>;
      const serializedMessage = JSON.stringify(message);
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry.type === "message" && typeof entry.id === "string" && JSON.stringify(entry.message) === serializedMessage) {
          return { ...event, __entryId: entry.id };
        }
      }
    } catch {
      // Fall through to the synthetic-id fallback below.
    }
    // Fallback: the persisted entry may not be visible yet (or the file copy is
    // still partial), which makes an exact match impossible. Synthesize a stable
    // id from role+timestamp+content so the client can still dedup and track
    // this completion without depending on the file id.
    const synthId = syntheticEntryId(message);
    if (synthId) return { ...event, __entryId: synthId };
    return event;
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.isBusy()) {
        this.resetIdleTimer();
        return;
      }
      this.destroy();
    }, 10 * 60 * 1000);
  }

  private sequenceEvent(event: AgentEvent): AgentEvent {
    // Global wrappers can survive development hot reloads, so tolerate an
    // instance created before epoch/sequence tracking was introduced.
    if (typeof this.streamEpoch !== "string") this.streamEpoch = randomUUID();
    const sequence = Number.isSafeInteger(this.nextEventId) ? this.nextEventId : 1;
    this.nextEventId = sequence + 1;
    return {
      ...event,
      __eventId: `${this.streamEpoch}:${sequence}`,
      __eventSequence: sequence,
      __streamEpoch: this.streamEpoch,
    };
  }

  private bufferReplayEvent(event: AgentEvent): void {
    if (event.type === "agent_start") this.replayEvents = [];
    this.replayEvents.push(event);
    if (this.replayEvents.length > 200) {
      this.replayEvents.splice(0, this.replayEvents.length - 200);
    }
  }

  onEvent(listener: EventListener, options: { replay?: boolean; afterEventId?: string } = {}): () => void {
    this.listeners.push(listener);
    if (options.replay) {
      const replayPlan = planEventReplay({
        streamEpoch: this.streamEpoch,
        nextSequence: this.nextEventId,
        events: this.replayEvents,
        afterEventId: options.afterEventId,
      });
      let { afterSequence } = replayPlan;
      if (replayPlan.replayGap) {
        listener({
          type: "replay_gap",
          requestedAfter: options.afterEventId,
          streamEpoch: this.streamEpoch,
          oldestEventId: this.replayEvents[0]?.__eventId ?? null,
        });
        afterSequence = undefined;
      }
      for (const event of this.replayEvents) {
        const sequence = typeof event.__eventSequence === "number" ? event.__eventSequence : 0;
        if (afterSequence === undefined || sequence > afterSequence) listener(event);
      }
    }
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i !== -1) this.listeners.splice(i, 1);
    };
  }

  onDestroy(cb: () => void): void {
    this.onDestroyCallback = cb;
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    this.resetIdleTimer();
    const type = command.type as string;

    switch (type) {
      case "prompt": {
        // Reserve the run before any async navigation or extension hooks. This is
        // the session-level admission boundary for concurrent browser tabs.
        if (this.activePromptRunId !== null || this.isBusy()) {
          throw new SessionBusyError(this.sessionId);
        }
        if (!Number.isSafeInteger(this.promptRunId)) this.promptRunId = 0;
        const promptRunId = ++this.promptRunId;
        this.activePromptRunId = promptRunId;
        this.busyOperations.add("prompt");
        this.setRuntimePhase("waiting_model");
        this.resetIdleTimer();
        this.replayEvents = [];
        this.emit({ type: "prompt_admitted", __runId: promptRunId });
        notifyRunningChange();

        try {
          const leafId = typeof command.leafId === "string" && command.leafId.trim()
            ? command.leafId
            : null;
          if (leafId && this.inner.sessionManager.getLeafId() !== leafId) {
            const navigation = await this.inner.navigateTree(leafId, {});
            if (navigation.cancelled) throw new Error(`Failed to navigate session to leaf ${leafId}`);
          }
          if (typeof command.provider === "string" && typeof command.modelId === "string") {
            await this.applyModelSelection(command.provider, command.modelId);
          }
          if (typeof command.thinkingLevel === "string") {
            this.applyThinkingLevel(command.thinkingLevel);
          }
          if (Array.isArray(command.toolNames)) {
            const toolNames = this.filterAvailableToolNames(command.toolNames);
            this.inner.setActiveToolsByName(toolNames);
          }
          this.preparePromptContext(command.message as string);

          const promptImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
          const modelInput = (this.inner.model as { input?: string[] } | null)?.input;
          const modelSupportsImages = !modelInput || modelInput.length === 0 || modelInput.includes("image");
          const safeImages = modelSupportsImages ? promptImages : undefined;
          void this.inner.prompt(command.message as string, safeImages?.length ? { images: safeImages } : undefined)
            .then(() => {
              this.emit({ type: "prompt_done", __runId: promptRunId });
            })
            .catch((error: unknown) => {
              if (this.abortedPromptRunId === promptRunId) return;
              this.emit({
                type: "prompt_error",
                __runId: promptRunId,
                error: error instanceof Error ? error.message : String(error),
              });
            })
            .finally(() => this.finishPromptRun(promptRunId));
          return { runId: promptRunId };
        } catch (error) {
          this.emit({
            type: "prompt_error",
            __runId: promptRunId,
            error: error instanceof Error ? error.message : String(error),
          });
          this.finishPromptRun(promptRunId);
          throw error;
        }
      }

      case "abort":
        this.abortedPromptRunId = this.promptRunId;
        await this.inner.abort();
        return null;

      case "get_state": {
        const model = this.inner.model;
        const contextUsage = this.inner.getContextUsage();
        const systemPrompt = this.inner.agent.state?.systemPrompt ?? "";
        const settings = readAnnoVibeSettings();
        const sessionMeta = getSessionMeta(this.inner.sessionId);
        const runtimeStatus = this.getRuntimeStatus();
        return {
          sessionId: this.inner.sessionId,
          sessionFile: this.inner.sessionFile ?? "",
          isStreaming: this.inner.isStreaming,
          isCompacting: this.inner.isCompacting,
          autoCompactionEnabled: this.inner.autoCompactionEnabled,
          autoRetryEnabled: this.inner.autoRetryEnabled,
          model: model ? { id: model.id, provider: model.provider } : undefined,
          messageCount: 0,
          pendingMessageCount: 0,
          phase: runtimeStatus.phase,
          activeTools: runtimeStatus.activeTools,
          lastEventAt: runtimeStatus.lastEventAt,
          lastEventType: runtimeStatus.lastEventType,
          errorMessage: runtimeStatus.errorMessage,
          goal: sessionMeta?.goal ?? null,
          contextUsage: contextUsage
            ? { percent: contextUsage.percent, contextWindow: contextUsage.contextWindow, tokens: contextUsage.tokens }
            : null,
          systemPrompt: settings.generativeUI ? systemPrompt : stripWidgetPromptBlocks(systemPrompt),
          thinkingLevel: this.inner.agent.state?.thinkingLevel ?? "off",
        };
      }

      case "set_model": {
        if (this.isBusy()) throw new SessionBusyError(this.sessionId);
        const { provider, modelId } = command as { provider: string; modelId: string };
        const model = await this.applyModelSelection(provider, modelId);
        return {
          id: model.id,
          provider: model.provider,
          thinkingLevel: this.inner.agent.state?.thinkingLevel ?? "off",
        };
      }

      case "fork": {
        if (this.isBusy()) throw new SessionBusyError(this.sessionId);
        const entryId = command.entryId as string;
        const sessionManager = this.inner.sessionManager;
        const currentSessionFile = this.inner.sessionFile;

        if (!sessionManager.isPersisted()) return { cancelled: true };
        if (!currentSessionFile) throw new Error("Persisted session is missing a session file");

        const entry = sessionManager.getEntry(entryId);
        if (!entry) throw new Error("Invalid entry ID for forking");

        const sessionDir = sessionManager.getSessionDir();
        let newSessionFile: string;

        if (!entry.parentId) {
          // Fork before the first message: create an empty session linked to this one
          const newManager = SessionManager.create(sessionManager.getCwd(), sessionDir);
          newManager.newSession({ parentSession: currentSessionFile });
          newSessionFile = newManager.getSessionFile() as string;
        } else {
          // Fork after some history: copy path up to (but not including) the fork point
          const sourceManager = SessionManager.open(currentSessionFile, sessionDir);
          const forkedPath = sourceManager.createBranchedSession(entry.parentId);
          if (!forkedPath) throw new Error("Failed to create forked session");
          newSessionFile = forkedPath;
        }

        const newSessionId = SessionManager.open(newSessionFile, sessionDir).getSessionId();
        cacheSessionPath(newSessionId, newSessionFile);
        const forkCwd = getSessionCwd(this.inner);
        const parentMeta = getSessionMeta(this.sessionId);
        if (parentMeta) {
          await setSessionMeta(newSessionId, {
            ...parentMeta,
            createdBy: "fork",
            createdAt: new Date().toISOString(),
          }, forkCwd ? { cwd: forkCwd } : {});
        }
        this.destroy();
        if (forkCwd) {
          bumpSessionIndex(forkCwd);
          bumpProjectIndex();
        }
        return { cancelled: false, newSessionId };
      }

      case "navigate_tree": {
        if (this.isBusy()) throw new SessionBusyError(this.sessionId);
        const result = await this.inner.navigateTree(command.targetId as string, {});
        return { cancelled: result.cancelled };
      }

      case "set_thinking_level": {
        if (this.isBusy()) throw new SessionBusyError(this.sessionId);
        this.applyThinkingLevel(command.level as string);
        return null;
      }

      case "compact": {
        if (this.isBusy()) throw new SessionBusyError(this.sessionId);
        // pi's compact() does not guard against empty messagesToSummarize — use findCutPoint
        // to pre-check and throw a clean error instead of generating a useless empty summary.
        const { findCutPoint, DEFAULT_COMPACTION_SETTINGS } = await import("@earendil-works/pi-coding-agent");
        const pathEntries = this.inner.sessionManager.getBranch() as Array<{ type: string }>;
        const settings = { ...DEFAULT_COMPACTION_SETTINGS, ...this.inner.settingsManager.getCompactionSettings() };
        let prevCompactionIndex = -1;
        for (let i = pathEntries.length - 1; i >= 0; i--) {
          if (pathEntries[i].type === "compaction") { prevCompactionIndex = i; break; }
        }
        const boundaryStart = prevCompactionIndex + 1;
        const cutPoint = findCutPoint(pathEntries as never, boundaryStart, pathEntries.length, settings.keepRecentTokens);
        const historyEnd = cutPoint.isSplitTurn ? cutPoint.turnStartIndex : cutPoint.firstKeptEntryIndex;
        if (historyEnd <= boundaryStart) {
          throw new CompactionError("too-short", "Conversation is too short to compact");
        }
        let result: unknown;
        try {
          result = await this.trackBusy("compact", this.inner.compact(command.customInstructions as string | undefined));
        } catch (error) {
          throw classifyCompactionError(error);
        }
        // Surface token feedback so the client can report "compacted N → M tokens".
        const compactResult = result as { tokensBefore?: number; estimatedTokensAfter?: number } | undefined;
        return {
          tokensBefore: typeof compactResult?.tokensBefore === "number" ? compactResult.tokensBefore : null,
          tokensAfter: typeof compactResult?.estimatedTokensAfter === "number" ? compactResult.estimatedTokensAfter : null,
          reducedBy: typeof compactResult?.tokensBefore === "number" && typeof compactResult?.estimatedTokensAfter === "number"
            ? Math.max(0, compactResult.tokensBefore - compactResult.estimatedTokensAfter)
            : null,
        };
      }

      case "set_auto_compaction": {
        this.inner.setAutoCompactionEnabled(command.enabled as boolean);
        return null;
      }

      case "steer": {
        this.preparePromptContext(command.message as string);
        const steerImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        const steerModelInput = (this.inner.model as { input?: string[] } | null)?.input;
        const steerModelSupportsImages = !steerModelInput || steerModelInput.length === 0 || steerModelInput.includes("image");
        const safeSteerImages = steerModelSupportsImages ? steerImages : undefined;
        await this.trackBusy("steer", this.inner.steer(command.message as string, safeSteerImages?.length ? safeSteerImages : undefined));
        return null;
      }

      case "follow_up": {
        this.preparePromptContext(command.message as string);
        const followImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        const followModelInput = (this.inner.model as { input?: string[] } | null)?.input;
        const followModelSupportsImages = !followModelInput || followModelInput.length === 0 || followModelInput.includes("image");
        const safeFollowImages = followModelSupportsImages ? followImages : undefined;
        await this.trackBusy("follow_up", this.inner.followUp(command.message as string, safeFollowImages?.length ? safeFollowImages : undefined));
        return null;
      }

      case "get_tools": {
        const all: ToolInfo[] = this.inner.getAllTools();
        const active = new Set<string>(this.inner.getActiveToolNames());
        return all.map((t) => ({
          name: t.name,
          description: t.description,
          active: active.has(t.name),
        }));
      }

      case "set_tools": {
        if (this.isBusy()) throw new SessionBusyError(this.sessionId);
        const toolNames = this.filterAvailableToolNames(command.toolNames);
        this.inner.setActiveToolsByName(toolNames);
        this.applyRuntimePrompts();
        // Sidecar update is best-effort — failure must not block tool activation
        updateSessionMeta(this.sessionId, { lastToolNames: this.inner.getActiveToolNames() }).catch(() => {});
        return null;
      }

      case "abort_compaction": {
        this.inner.abortCompaction();
        return null;
      }

      case "set_session_name": {
        const name = (command.name as string | undefined)?.trim();
        if (!name) throw new Error("Session name cannot be empty");
        (this.inner as unknown as AgentSession).setSessionName(name);
        invalidateCachedSessionContext(this.sessionId);
        void bumpSessionIndexBySessionId(this.sessionId);
        return null;
      }

      case "append_message": {
        // Append a context note (e.g. a fork handoff summary) as a custom message
        // without triggering an LLM turn. It is visible in chat and included in
        // the LLM context on the next prompt (see convertToLlm custom case).
        if (this.isBusy()) throw new SessionBusyError(this.sessionId);
        const text = command.message;
        if (typeof text !== "string" || !text.trim()) return null;
        if (!this.inner.sendCustomMessage) {
          throw new Error("Session does not support append_message");
        }
        await this.inner.sendCustomMessage(
          {
            customType: typeof command.customType === "string" && command.customType
              ? command.customType
              : "context-note",
            content: text,
            display: typeof command.display === "boolean" ? command.display : true,
          },
          { triggerTurn: false },
        );
        return null;
      }

      case "set_auto_retry": {
        this.inner.setAutoRetryEnabled(command.enabled as boolean);
        return null;
      }

      default:
        throw new Error(`Unsupported command: ${type}`);
    }
  }

  destroy(): void {
    if (!this._alive) return;
    this._alive = false;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.pendingAgentEndTimer) clearTimeout(this.pendingAgentEndTimer);
    this.pendingAgentEndTimer = null;
    this.unsubscribe?.();
    this.onDestroyCallback?.();
    notifyRunningChange();
  }

  private bumpSessionCwd(): void {
    const cwd = getSessionCwd(this.inner);
    if (cwd) bumpSessionIndex(cwd);
  }

  private async applyModelSelection(provider: string, modelId: string): Promise<ModelLike> {
    let model = this.modelRegistry.find(provider, modelId);
    if (!model) {
      const normalized = provider.toLowerCase().replace(/-/g, "");
      if (normalized !== provider) model = this.modelRegistry.find(normalized, modelId);
    }
    if (!model) throw new Error(`Model not found: ${provider}/${modelId}`);
    await this.inner.setModel(model);
    return model;
  }

  private applyThinkingLevel(level: string): void {
    this.inner.setThinkingLevel(level);
    // DeepSeek exposes xhigh through its reasoning-effort compatibility map even
    // when the generic capability check would otherwise clamp it to high.
    if (level === "xhigh" && (this.inner.model as { compat?: { thinkingFormat?: string } } | null)?.compat?.thinkingFormat === "deepseek" && this.inner.agent?.state) {
      this.inner.agent.state.thinkingLevel = "xhigh";
    }
  }

  private preparePromptContext(message: string): void {
    this.applyRuntimePrompts(message);
  }

  private finishPromptRun(promptRunId: number): void {
    if (this.activePromptRunId !== promptRunId) return;
    this.activePromptRunId = null;
    this.busyOperations.delete("prompt");
    if (!this.isBusy()) this.setRuntimePhase("idle");
    this.resetIdleTimer();
    notifyRunningChange();
  }

  private async trackBusy<T>(operation: BusyOperation, promise: Promise<T>): Promise<T> {
    this.busyOperations.add(operation);
    this.setRuntimePhase(operation === "compact" ? "compacting" : "waiting_model");
    this.resetIdleTimer();
    notifyRunningChange();
    try {
      return await promise;
    } finally {
      this.busyOperations.delete(operation);
      if (!this.isBusy()) this.setRuntimePhase("idle");
      this.resetIdleTimer();
      notifyRunningChange();
    }
  }

  private setRuntimePhase(phase: RuntimePhase, now = Date.now()): void {
    if (this.currentRuntimePhase === phase) return;
    this.currentRuntimePhase = phase;
    this.phaseStartedAtMs = phase === "idle" ? null : now;
  }

  private getPhase(): RuntimePhase {
    if (this.inner.isCompacting || this.busyOperations.has("compact")) return "compacting";
    if (this.activeTools.size > 0) return "running_tools";
    if (this.isBusy()) {
      const trackedPhase = this.currentRuntimePhase;
      return trackedPhase && trackedPhase !== "idle" ? trackedPhase : "waiting_model";
    }
    return "idle";
  }

  private emit(event: AgentEvent): void {
    const sequencedEvent = this.sequenceEvent(event);
    this.bufferReplayEvent(sequencedEvent);
    for (const l of this.listeners) l(sequencedEvent);
  }

  private recordRuntimeEvent(event: AgentEvent): void {
    const now = Date.now();
    this.lastEventAtMs = now;
    this.lastEventType = event.type;

    switch (event.type) {
      case "agent_start":
        this.runStartedAtMs = now;
        this.firstModelEventAtMs = null;
        this.lastErrorMessage = null;
        this.activeTools.clear();
        this.setRuntimePhase("waiting_model", now);
        break;

      case "message_start":
      case "message_update": {
        const message = event.message as { role?: unknown; errorMessage?: unknown } | undefined;
        if (message?.role === "assistant") {
          if (!this.firstModelEventAtMs) this.firstModelEventAtMs = now;
          if (typeof message.errorMessage === "string") this.lastErrorMessage = message.errorMessage;
          this.setRuntimePhase("streaming", now);
        } else if (message?.role === "user") {
          this.setRuntimePhase("waiting_model", now);
        }
        break;
      }

      case "message_end": {
        const message = event.message as { role?: unknown; errorMessage?: unknown } | undefined;
        if (message?.role === "assistant" && typeof message.errorMessage === "string") {
          this.lastErrorMessage = message.errorMessage;
        }
        this.setRuntimePhase("waiting_model", now);
        break;
      }

      case "tool_execution_start": {
        const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
        const name = typeof event.toolName === "string" ? event.toolName : "tool";
        if (id) this.activeTools.set(id, name);
        this.setRuntimePhase("running_tools", now);
        break;
      }

      case "tool_execution_end": {
        const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
        if (id) this.activeTools.delete(id);
        this.setRuntimePhase(this.activeTools.size > 0 ? "running_tools" : "waiting_model", now);
        break;
      }

      case "auto_retry_start":
        this.setRuntimePhase("waiting_model", now);
        break;

      case "compaction_start":
      case "auto_compaction_start":
        this.setRuntimePhase("compacting", now);
        break;

      case "compaction_end":
      case "auto_compaction_end":
        this.setRuntimePhase(this.isBusy() ? "waiting_model" : "idle", now);
        break;

      case "agent_end":
        this.activeTools.clear();
        if (event.willRetry === true) {
          this.setRuntimePhase("waiting_model", now);
        } else {
          this.setRuntimePhase("idle", now);
          this.runStartedAtMs = null;
          this.firstModelEventAtMs = null;
        }
        break;
    }
  }

  private _lastAppliedPromptKey = "";
  private _kernelStateCache: { mtime: number; summary: string } | null = null;

  private applyRuntimePrompts(message?: string): void {
    if (!this.inner.agent.state || this.options.systemPromptDisabled) return;
    const settings = readAnnoVibeSettings();
    const activeToolNames = this.inner.getActiveToolNames();
    const plotMode = hasPlotModeTool(activeToolNames);
    const currentPrompt = getSessionSystemPrompt(this.inner);

    // Build the desired prompt and compare — skip rewrite if identical
    let cacheMtime = 0;
    if (this.sessionFile) {
      try { cacheMtime = statSync(this.sessionFile).mtimeMs; } catch { cacheMtime = 0; }
    }

    let kernelState = null;
    if (plotMode && this.sessionFile) {
      // Reuse cached kernel state if mtime hasn't changed
      if (this._kernelStateCache && this._kernelStateCache.mtime === cacheMtime) {
        kernelState = this._kernelStateCache.summary;
      } else {
        const parsed = parseWorkbenchKernelState(this.sessionFile);
        if (parsed) {
          kernelState = buildKernelStateSummary(parsed);
          this._kernelStateCache = { mtime: cacheMtime, summary: kernelState };
        } else {
          this._kernelStateCache = null;
        }
      }
    } else {
      this._kernelStateCache = null;
    }

    const kernelCacheKey = kernelState ? `|mtime=${cacheMtime}` : "";
    const msgKey = message ?? "";
    const promptKey = `${plotMode}|${settings.generativeUI}|${msgKey.length > 0 ? "msg" : "no-msg"}${kernelCacheKey}`;
    if (this._lastAppliedPromptKey === promptKey && currentPrompt.length > 0) return;

    if (!settings.generativeUI) {
      const basePrompt = stripPlotModePrompt(stripWidgetPromptBlocks(currentPrompt));
      const withPlot = applyPlotModePrompt(basePrompt, plotMode);
      const withKernelState = kernelState ? `${withPlot}\n\n${kernelState}` : withPlot;
      setSessionSystemPrompt(this.inner, withKernelState);
      this._lastAppliedPromptKey = promptKey;
      return;
    }

    const basePrompt = stripPlotModePrompt(stripWidgetPromptBlocks(currentPrompt));
    const withCapability = withWidgetCapabilityPrompt(basePrompt);
    const withPlot = applyPlotModePrompt(withCapability, plotMode);
    let nextPrompt = message ? withWidgetGuidelinesForMessage(
      withPlot,
      message,
      { force: branchHasWidgetOutput(this.inner.sessionManager) },
    ) : withPlot;
    if (kernelState) {
      nextPrompt = `${nextPrompt}\n\n${kernelState}`;
    }
    setSessionSystemPrompt(this.inner, nextPrompt);
    this._lastAppliedPromptKey = promptKey;
  }

  private filterAvailableToolNames(input: unknown): string[] {
    if (!Array.isArray(input)) return [];
    const names = input.filter((name): name is string => typeof name === "string");
    if (!names.includes(SUBAGENT_TOOL_NAME)) return names;
    const agentDir = getAgentDir();
    if (getPiSubagentsStatus(agentDir).ready) return names;
    return names.filter((name) => name !== SUBAGENT_TOOL_NAME);
  }
}

function getSessionSystemPrompt(session: AgentSessionLike): string {
  const internal = session as AgentSessionLike & { _baseSystemPrompt?: unknown };
  return typeof internal._baseSystemPrompt === "string"
    ? internal._baseSystemPrompt
    : session.agent.state?.systemPrompt ?? "";
}

function setSessionSystemPrompt(session: AgentSessionLike, systemPrompt: string): void {
  const internal = session as AgentSessionLike & { _baseSystemPrompt?: string };
  if (typeof internal._baseSystemPrompt === "string") {
    internal._baseSystemPrompt = systemPrompt;
  }
  if (session.agent.state) {
    session.agent.state.systemPrompt = systemPrompt;
  }
}

function getSessionCwd(session: AgentSessionLike): string | null {
  try {
    const manager = session.sessionManager as unknown as { getCwd?: () => string };
    return manager.getCwd?.() ?? null;
  } catch {
    return null;
  }
}

function formatRuntimeTime(ms: number | null): string | null {
  return ms ? new Date(ms).toISOString() : null;
}

function applyPlotModePrompt(systemPrompt: string, plotMode: boolean): string {
  const base = stripPlotModePrompt(systemPrompt);
  return plotMode ? withPlotModePrompt(base) : base;
}

function buildRuntimeSystemPrompt(input: {
  systemPrompt: string;
  generativeUI: boolean;
  plotMode: boolean;
}): string {
  const basePrompt = stripPlotModePrompt(stripWidgetPromptBlocks(input.systemPrompt));
  const withUi = input.generativeUI
    ? withWidgetCapabilityPrompt(basePrompt)
    : basePrompt;
  return applyPlotModePrompt(withUi, input.plotMode);
}

function buildFinalBaseSystemPrompt(input: {
  cwd: string;
  agentDir: string;
  piSystemPrompt: string;
}): string {
  const promptParts: string[] = [];

  // SOUL/HARNESS/MEMORY are not chat context messages. They are rebuilt into
  // the final system prompt before pi's tool/skill/project prompt.
  const soulPath = getGlobalSoulPath(input.agentDir);
  if (existsSync(soulPath)) {
    try {
      const content = readFileSync(soulPath, "utf-8").trim();
      if (content) promptParts.push(buildGlobalSoulContext(content, getContextFileName(soulPath)));
    } catch { /* ignore */ }
  }

  const harnessPath = getGlobalHarnessPath(input.agentDir);
  if (existsSync(harnessPath)) {
    try {
      const content = readFileSync(harnessPath, "utf-8").trim();
      if (content && !isVisualizationHarness(content)) {
        promptParts.push(buildGlobalHarnessContext(content, getContextFileName(harnessPath)));
      }
    } catch { /* ignore */ }
  }

  const memoryPath = getProjectMemoryPath(input.cwd);
  if (existsSync(memoryPath)) {
    try {
      const content = readFileSync(memoryPath, "utf-8").trim();
      if (content) promptParts.push(buildProjectMemoryContext(content, getContextFileName(memoryPath)));
    } catch { /* ignore */ }
  }

  const piPrompt = input.piSystemPrompt.trim();
  if (piPrompt) {
    promptParts.push(
      [
        "## Tool, Skill, and Project Instructions",
        "",
        "The following instructions were generated by AnnoVibe/pi for tools, skills, and project-specific guidance.",
        "Follow them as system instructions, with SOUL/HARNESS above defining identity and global behavior.",
        "",
        piPrompt,
      ].join("\n"),
    );
  }

  return promptParts.join("\n\n").trim();
}

function branchHasWidgetOutput(sessionManager: AgentSessionLike["sessionManager"]): boolean {
  try {
    const entries = sessionManager.getBranch() as unknown[];
    return entries.some((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const record = entry as { type?: unknown; message?: unknown };
      if (record.type !== "message" || !record.message) return false;
      return JSON.stringify(record.message).includes("show-widget");
    });
  } catch {
    return false;
  }
}

function resolvePackageRoot(packageName: string): string | null {
  try {
    const packageJsonPath = localRequire.resolve(`${packageName}/package.json`);
    return dirname(packageJsonPath);
  } catch {
    const fallbackRoot = process.env.ANNOVIBE_PACKAGE_ROOT ?? process.env.PIDEX_PACKAGE_ROOT;
    if (!fallbackRoot) return null;
    try {
      const requireFromFallback = createRequire(join(fallbackRoot, "package.json"));
      const packageJsonPath = requireFromFallback.resolve(`${packageName}/package.json`);
      return dirname(packageJsonPath);
    } catch {
      return null;
    }
  }
}

function filterAvailableStartupToolNames(toolNames: string[] | undefined, agentDir: string): string[] | undefined {
  if (!toolNames) return undefined;
  if (!toolNames.includes(SUBAGENT_TOOL_NAME)) return toolNames;
  if (getPiSubagentsStatus(agentDir).ready) return toolNames;
  return toolNames.filter((name) => name !== SUBAGENT_TOOL_NAME);
}

// ============================================================================
// Session registry
// ============================================================================

declare global {
  var __piSessions: Map<string, AgentSessionWrapper> | undefined;
  var __piStartLocks: Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> | undefined;
  var __piRunningListeners: Set<(ids: string[]) => void> | undefined;
}

function getRegistry(): Map<string, AgentSessionWrapper> {
  if (!globalThis.__piSessions) {
    globalThis.__piSessions = new Map();
    const cleanup = () => globalThis.__piSessions?.forEach((s) => s.destroy());
    process.once("exit", cleanup);
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
  }
  return globalThis.__piSessions;
}

function getLocks(): Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> {
  if (!globalThis.__piStartLocks) globalThis.__piStartLocks = new Map();
  return globalThis.__piStartLocks;
}

export function getRpcSession(sessionId: string): AgentSessionWrapper | undefined {
  return getRegistry().get(sessionId);
}

export function getRunningRpcSessionIds(): string[] {
  const ids = new Set<string>();
  for (const [sessionId, session] of getRegistry()) {
    if (session.isAlive() && session.isBusy()) ids.add(session.sessionId || sessionId);
  }
  return [...ids];
}

// Running-status broadcaster
function getRunningListeners(): Set<(ids: string[]) => void> {
  if (!globalThis.__piRunningListeners) globalThis.__piRunningListeners = new Set();
  return globalThis.__piRunningListeners;
}

export function subscribeRunningSessions(listener: (ids: string[]) => void): () => void {
  const listeners = getRunningListeners();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getRunningSessionSubscriberCount(): number {
  return getRunningListeners().size;
}

let lastRunningSnapshot = "";

export function notifyRunningChange(): void {
  const ids = getRunningRpcSessionIds();
  const snapshot = JSON.stringify([...ids].sort());
  if (snapshot === lastRunningSnapshot) return;
  lastRunningSnapshot = snapshot;
  for (const listener of getRunningListeners()) {
    try { listener(ids); } catch { /* ignore listener errors */ }
  }
}

export function getRuntimeStatus(): RuntimeStatus {
  const sessions = [...getRegistry().values()]
    .filter((session) => session.isAlive())
    .map((session) => session.getRuntimeStatus());
  const busySessions = sessions.filter((session) => session.busy);
  return {
    busy: busySessions.length > 0,
    activeSessions: sessions.length,
    busySessions,
    sessions,
  };
}

/**
 * Get or create an AgentSession for the given session.
 * For new sessions (sessionFile === ""), pi generates its own id.
 * Pass toolNames to pre-configure active tools (empty array = all tools disabled).
 */
export async function startRpcSession(
  sessionId: string,
  sessionFile: string,
  cwd: string,
  toolNames?: string[],
  channel?: "web" | "im",
): Promise<{ session: AgentSessionWrapper; realSessionId: string }> {
  const registry = getRegistry();
  const locks = getLocks();

  const existing = registry.get(sessionId);
  if (existing?.isAlive()) return { session: existing, realSessionId: sessionId };

  const inflight = locks.get(sessionId);
  if (inflight) return inflight;

  const starting = (async () => {
    const agentDir = getAgentDir();

    const sessionManager = sessionFile
      ? SessionManager.open(sessionFile, undefined)
      : SessionManager.create(cwd, undefined);

    const settingsManager = SettingsManager.create(cwd, agentDir);
    const plotPackageRoot = resolvePackageRoot("@seqyuan/pi-kernel-plot");
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      resourceLoaderOptions: {
        additionalSkillPaths: plotPackageRoot ? [join(plotPackageRoot, "skills")] : [],
        extensionFactories: [registerAnnoVibePlotKernelExtension, registerAnnoVibeMemoryExtension, registerAnnoVibeGoalModeExtension],
      },
    });
    const metaToolNames = !toolNames && sessionId ? getSessionMeta(sessionId)?.lastToolNames : undefined;
    const startupToolNames = filterAvailableStartupToolNames(toolNames ?? metaToolNames, agentDir);
    const { session: inner } = await createAgentSessionFromServices({
      services,
      sessionManager,
      tools: startupToolNames ?? DEFAULT_ACTIVE_TOOL_NAMES,
    });

    const settings = readAnnoVibeSettings();
    const piSystemPrompt = inner.agent.state?.systemPrompt ?? "";
    setSessionSystemPrompt(inner, buildFinalBaseSystemPrompt({ cwd, agentDir, piSystemPrompt }));

    setSessionSystemPrompt(inner, buildRuntimeSystemPrompt({
      systemPrompt: getSessionSystemPrompt(inner),
      generativeUI: settings.generativeUI,
      plotMode: hasPlotModeTool(startupToolNames ?? inner.getActiveToolNames()),
    }));

    // If specific tool names were requested (non-empty), narrow active tools now
    if (startupToolNames && startupToolNames.length > 0) {
      inner.setActiveToolsByName(startupToolNames);
      setSessionSystemPrompt(inner, buildRuntimeSystemPrompt({
        systemPrompt: getSessionSystemPrompt(inner),
        generativeUI: settings.generativeUI,
        plotMode: hasPlotModeTool(startupToolNames),
      }));
    }

    // When all tools are disabled, keep the identity/constraint prompt but
    // drop pi's generated tool/skill prompt.
    if (startupToolNames?.length === 0) {
      setSessionSystemPrompt(inner, buildFinalBaseSystemPrompt({ cwd, agentDir, piSystemPrompt: "" }));
    }

    const wrapper = new AgentSessionWrapper(inner, services.modelRegistry, {
      systemPromptDisabled: startupToolNames?.length === 0,
    });
    wrapper.start();

    // Inject IM channel system prompt
    if (channel === "im") {
      setSessionSystemPrompt(inner, injectImChannelPrompt(getSessionSystemPrompt(inner)));
    }

    const realSessionId = inner.sessionId as string;
    const realSessionFile = inner.sessionFile as string | undefined;
    if (realSessionFile) cacheSessionPath(realSessionId, realSessionFile);

    wrapper.onDestroy(() => registry.delete(realSessionId));
    registry.set(realSessionId, wrapper);

    return { session: wrapper, realSessionId };
  })().finally(() => locks.delete(sessionId));

  locks.set(sessionId, starting);
  return starting;
}
