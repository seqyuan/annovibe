import { createAgentSessionFromServices, createAgentSessionServices, getAgentDir, resolveModelScopeWithDiagnostics, SessionManager, SettingsManager, Theme, type AgentSession, type ScopedModel } from "@earendil-works/pi-coding-agent";
import { cacheSessionPath, invalidateCachedSessionContext } from "./session-reader";
import type { AgentSessionLike, ModelLike, ModelRuntimeLike, ToolInfo } from "./pi-types";
import type { SlashCommandInfo } from "./types";
import { findAppendedEntry } from "./entry-match";
import { registerAnnoVibePlotKernelExtension } from "./plot-kernel-extension";
import { registerAnnoVibeMemoryExtension } from "./memory-extension";
// `automation_create`：模型只能提案、人才能启用。门禁（`ANNOVIBE_AUTOMATION_RUNNER`）在工厂内部，
// 关掉时它一个工具都不注册 —— 所以这里不需要条件，也不会在 `get_tools` 里留下一个死工具。
import { registerAnnoVibeAutomationToolExtension } from "./automation-tool-extension";
import { annoVibeCommandEnvExtension, createSanitizedBashOperations } from "./command-env-runtime";
import {
  isVisualizationHarness,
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
import { dirname, join, resolve } from "path";
import { createRequire } from "module";
import { randomUUID } from "crypto";
import { getPiSubagentsStatus } from "./subagents";
import { PRESET_FULL, SUBAGENT_TOOL_NAME } from "./tool-presets";
import { getSessionMeta, setSessionMeta, updateSessionMeta } from "./session-meta-store";
import { getProjectTrustStatus, projectTrustReloadOptions } from "./project-trust";
import { bumpSessionIndex, bumpProjectIndex, bumpSessionIndexBySessionId } from "./session-index-watch";
import { injectImChannelPrompt } from "./im/system-prompt";
import { parseWorkbenchKernelState, buildKernelStateSummary } from "./workbench-kernel-state";
import { planEventReplay } from "./sse-replay";
import { planFork } from "./fork-plan";
import { materializeSessionHeader } from "./session-header-file";
import { commandRequiresIdle } from "./agent-command-gate";
import { createSubagentBus, subagentResourceLoaderOptions } from "./subagent-integration";
import {
  createSubagentCeilingBox,
  registerSubagentCeilingExtension,
  subagentCeilingSnapshot,
  type SubagentCeilingBox,
} from "./subagent-ceiling-extension";
import { appendSubagentAudit, buildSubagentAuditEntry } from "./subagent-audit";
import {
  ABSENT_SUBAGENT_CAPABILITIES,
  createSubagentControlBox,
  type SubagentControlBox,
} from "./subagent-control-box";
import { runSubagentControlCommand } from "./subagent-control-commands";
import { toSubagentWireEvent } from "./subagent-control";
import { CompactionError, classifyCompactionError } from "./compaction-error";
import {
  classifyPromptAdmission,
  isPromptAdmissionError,
  isSilentAdmissionCancel,
  PromptAdmissionError,
} from "./prompt-admission";
import { classifySettleEvent } from "./run-settle";
import { installStreamReadErrorRetryCompat } from "./agent-retry-compat";
import { projectClientEvent } from "./agent-event-wire";
import { MODEL_ERROR_CODES, ModelSelectionError, toModelSelectionError } from "./model-selection-error";
import { invalidateModelsCache } from "./models-cache";
import {
  attachSystemPromptBox,
  createSystemPromptBox,
  getSystemPromptBox,
  registerAnnovibeSystemPromptExtension,
} from "./system-prompt-extension";
import {
  emptyPromptSectionChars,
  measureSkillsSection,
  type PromptSectionChars,
} from "./prompt-sections";
import { clampContextBudget, ContextBudgetError, withContextBudget } from "./context-budget";
import {
  parseImageResizeLimits,
  userDeclaredImageResize,
  withImageResizeLimits,
  type ImageLimitModelShape,
  type ImageResizeLimits,
} from "./image-limits";
import { readModelsJsonBestEffort } from "./models-config-write";
import type { Api, Model } from "@earendil-works/pi-ai";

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
type BusyOperation = "prompt" | "steer" | "follow_up" | "compact" | "bash";

/**
 * 切模型 notice 里的 `provider/modelId` 标签。
 *
 * 值来自 catalog（不是请求体原串），但仍过一道清洗：控制字符会把一行 notice 切成多行、
 * 伪造出另一条记录的样子；长度顺手夹到 120，避免异常长 id 把 notice 撞成一大块。
 */
function noticeLabel(provider: string, modelId: string): string {
  return `${provider}/${modelId}`.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120);
}

/**
 * pi 1.4 的 `AgentSession.setModel()` 第二个参数（`ModelMutationOptions`）。
 * `AgentSessionLike`（lib/pi-types.ts，本轮不归 W1 改）里的声明还没带这个可选
 * 参数，所以按需收窄成这个形状再调用：`persist: true` 会把默认 provider/model
 * 写进 settings.json（并在 `enabledModels` 已配置时把该模型补进 scope）。
 */
type PersistableModelSession = {
  setModel(model: ModelLike, options?: { persist?: boolean }): Promise<void>;
};

/** `sendCustomMessage()` 接受文本块数组；`AgentSessionLike` 只声明了纯字符串。 */
type RichCustomMessageSender = (
  message: {
    customType: string;
    content: Array<{ type: "text"; text: string }>;
    display: boolean;
    details?: unknown;
  },
  options?: { triggerTurn?: boolean },
) => Promise<void>;

export type SessionBusyReason = "compacting" | "running";

export class SessionBusyError extends Error {
  readonly code = "SESSION_BUSY";
  readonly reason: SessionBusyReason;

  constructor(sessionId: string, reason: SessionBusyReason = "running") {
    super(reason === "compacting"
      ? "正在压缩上下文，请稍候再发送"
      : `Session ${sessionId} is already processing another command`);
    this.name = "SessionBusyError";
    this.reason = reason;
  }
}

export function isSessionBusyError(error: unknown): error is SessionBusyError {
  return error instanceof SessionBusyError
    || (!!error && typeof error === "object" && (error as { code?: unknown }).code === "SESSION_BUSY");
}

/** Compaction failures carry a user-facing reason, so routes may show them. */
export { CompactionError, classifyCompactionError, isCompactionError } from "./compaction-error";

/**
 * 「模型/档位已经切换，但写 settings.json 失败」（磁盘只读、权限不足、NFS 满）。
 *
 * 以前这里只 `console.warn`，客户端拿到的是 2xx 并提示「已设为默认模型」——
 * 用户以为持久化了，重启却回到旧模型。现在把失败变成领域错误：
 * `status` / `code` 字段就是为了路由层能直接 `422 + expose` 返回。
 *
 * 注：`app/api/agent/[id]/route.ts` 目前只对 `ModelSelectionError` 做 422 特殊处理，
 * 所以本文当前会被瀑布成 500 通用文案（客户端仍然会走失败分支，不会再误报成功）。
 * 要拿到 422 + code，需要在那个路由里加一个 `instanceof ModelPersistError` 分支。
 */
export class ModelPersistError extends Error {
  readonly code = "MODEL_PERSIST_FAILED";
  readonly status = 422;

  constructor(message = "默认模型已切换，但写入设置失败（磁盘只读或权限不足）") {
    super(message);
    this.name = "ModelPersistError";
  }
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
  isBashRunning: boolean;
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

// Extensions require a complete Theme; the web UI applies its own styling.
//
// Theme() resolves token fallbacks at construction time and throws when a
// fallback target is missing (`Theme token scrollbarTrack has unresolved
// fallback muted` — hit on the pi 1.4 upgrade). The targets currently in
// `theme-tokens.js` are muted, text, selectedBg and thinkingXhigh; re-check
// that file when bumping the SDK.
class PlainTextTheme extends Theme {
  constructor() {
    super(
      { text: "", muted: "", accent: "", thinkingXhigh: "" } as ConstructorParameters<typeof Theme>[0],
      { selectedBg: "", userMessageBg: "", searchMatchBg: "" } as ConstructorParameters<typeof Theme>[1],
      "truecolor",
    );
  }

  override fg(...[, text]: Parameters<Theme["fg"]>): string { return text; }
  override bg(...[, text]: Parameters<Theme["bg"]>): string { return text; }
  override bold(text: string): string { return text; }
  override italic(text: string): string { return text; }
  override underline(text: string): string { return text; }
  override inverse(text: string): string { return text; }
  override strikethrough(text: string): string { return text; }
  override getFgAnsi(): string { return ""; }
  override getBgAnsi(): string { return ""; }
  override getThinkingBorderColor(): (text: string) => string { return (text) => text; }
  override getBashModeBorderColor(): (text: string) => string { return (text) => text; }
}

/**
 * Lazily constructed so a future SDK theme token cannot crash module
 * evaluation for every route. Styling is discarded by the web bridge, so a
 * stub theme is an acceptable degradation.
 */
let plainTextTheme: Theme | null = null;

function createStubTheme(): Theme {
  const identity = (text: string) => text;
  const stub = {
    fg: identity,
    bg: identity,
    bold: identity,
    italic: identity,
    underline: identity,
    inverse: identity,
    strikethrough: identity,
    getFgAnsi: () => "",
    getBgAnsi: () => "",
    getThinkingBorderColor: () => identity,
    getBashModeBorderColor: () => identity,
    colors: {},
    name: "plain-text",
  };
  return stub as unknown as Theme;
}

function getPlainTextTheme(): Theme {
  if (plainTextTheme) return plainTextTheme;
  try {
    plainTextTheme = new PlainTextTheme();
  } catch (error) {
    console.error("[annovibe] theme init failed; extensions run unstyled:", error);
    plainTextTheme = createStubTheme();
  }
  return plainTextTheme;
}

interface PendingExtensionUi {
  respond: (response: Record<string, unknown>) => void;
  cancel: () => void;
}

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
  private extensionsBound = false;
  private pendingUiResponses = new Map<string, PendingExtensionUi>();
  private extensionStatuses = new Map<string, string>();
  private extensionWidgets = new Map<string, { lines: string[]; placement: string }>();
  /**
   * 子 agent 控制面。`null` = 还没接线（未走到 `startRpcSession`）或已 dispose。
   * 它替这个 wrapper 持有 pi-subagents 的 bus / RPC 客户端 / 能力缓存。
   */
  private subagentControl: SubagentControlBox | null = null;
  /**
   * 子 agent 能力上限（父关掉的工具，子也开不了）。`null` = 未接线。
   * 默认 `dry-run`：只计算 + 打一行日志，不注册（见 `lib/subagent-ceiling-model.ts`）。
   */
  private subagentCeiling: SubagentCeilingBox | null = null;

  constructor(
    public readonly inner: AgentSessionLike,
    private readonly modelRuntime: ModelRuntimeLike,
  ) {
    installStreamReadErrorRetryCompat(inner);
  }

  get sessionId(): string {
    return this.inner.sessionId;
  }

  get sessionFile(): string {
    return this.inner.sessionFile ?? "";
  }

  get cwd(): string {
    return getSessionCwd(this.inner) ?? "";
  }

  isAlive(): boolean {
    return this._alive;
  }

  /**
   * 接上子 agent 控制面。**每个 wrapper 一条 bus**（见 `lib/subagent-integration.ts`）：
   * 这条 bus 同时是扩展的 `pi.events`，pi-subagents 会把 RPC bridge 注册在它上面。
   *
   * 必须在 `bindExtensions()` 之前调用 —— `ready` 在 `session_start` 之后才发，
   * 订阅晚一步就只剩主动 `ping` 这条路（虽然也行，但会白等 1.5 s）。
   */
  attachSubagentControl(bus: Parameters<typeof createSubagentControlBox>[0]["bus"]): void {
    this.subagentControl?.dispose("subagent-control-reattached");
    this.subagentControl = createSubagentControlBox({
      bus,
      sessionId: this.sessionId,
      // 能力上限快照：搭在能力应答上，面板打开抽屉时就拿到了（零额外请求）。
      // 读的是盒子内存（`subagentCeilingSnapshot()` 不碰 RPC / import / fs）。
      ceiling: () => subagentCeilingSnapshot(this.subagentCeiling),
      // 控制总线事件走**瞬态**通道（见 `emitTransient`）：它们是指示灯，不是会话内容。
      emit: (event) => {
        const wireEvent = toSubagentWireEvent(event);
        if (wireEvent) this.emitTransient(wireEvent as unknown as AgentEvent);
      },
    });
  }

  /** 不发 RPC 的能力快照，给 `get_state` 用（`available: false` 也是有效答案）。 */
  subagentControlCapabilities(): unknown {
    return this.subagentControl?.peekCapabilities() ?? ABSENT_SUBAGENT_CAPABILITIES;
  }

  /**
   * `subagent` 调用的一行审计：**这次 launch 被允许了什么**（`lib/subagent-audit.ts`）。
   *
   * 为什么延迟到下一个宏任务：`tool_execution_start` 是每个工具调用都会经过的
   * **热路径**，模型此刻正在等这次工具调用的结果。这里只做一次字符串比较、一次
   * 纯内存 `snapshot()`、一次 `setImmediate` 排队；`stat` + `appendFileSync`（冷盘或
   * 慢网络盘上是毫秒级）都在事件循环的下一轮，调用方不承担任何磁盘延迟。
   *
   * 纪律：盒子没接上就不写（`policy` 只能是"没接线"而不是"没限制"），
   * `ANNOVIBE_SUBAGENT_CEILING=off` 时连构建都不做，任何异常吞掉 ——
   * 一个工具调用不能因为审计写失败而失败。
   */
  private scheduleSubagentAudit(event: AgentEvent): void {
    const box = this.subagentCeiling;
    if (!box) return;
    const view = box.snapshot();
    if (view.mode === "off") return;
    const sessionId = this.sessionId;
    const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
    // `args` 只被读键名与长度（见 `lib/subagent-audit.ts`）：`task` / `prompt`
    // 的**内容**在整条链路上都没有被读过一次。
    const args = event.args;
    setImmediate(() => {
      try {
        appendSubagentAudit(buildSubagentAuditEntry({ sessionId, toolCallId, args, ceiling: view }));
      } catch (error) {
        console.warn(
          "[annovibe] subagent audit line failed (the launch itself is unaffected):",
          error instanceof Error ? error.name : typeof error,
        );
      }
    });
  }

  /**
   * 接上能力上限盒子。盒子由 `startRpcSession()` 建（它同时把盒子交给 inline
   * extension 工厂），wrapper 只负责 `set_tools` 后同步一次、`destroy()` 时释放。
   */
  attachSubagentCeiling(box: SubagentCeilingBox): void {
    this.subagentCeiling = box;
  }

  isBusy(): boolean {
    return this.busyOperations.size > 0 || this.inner.isStreaming || this.inner.isCompacting;
  }

  /**
   * 独立手动压缩 = 有 compact 操作在跑、但没有 active prompt run。run 内的自动压缩
   * `activePromptRunId !== null`，steer 是合法行为，绝不能按这个判据拒绝。
   * 这是 P1 hold / 拒绝的唯一判据（服务端），客户端消费 get_state 的同名字段。
   */
  isStandaloneCompaction(): boolean {
    return this.busyOperations.has("compact") && this.activePromptRunId === null;
  }

  /**
   * 等某一次 prompt run 落定。
   *
   * 订阅的是 wrapper 自己的事件流（`onEvent`），不读 `inner` 的私有成员；判定表在纯模块
   * `lib/run-settle.ts`（`npm test` 能单独覆盖它）。
   *
   * 三个实测支撑的边界：
   *
   * 1. **事件可能在订阅之前就到**（调用方拿到 `runId` 时 `prompt_done` 已发完）。所以先订阅、
   *    再看 `activePromptRunId`：为 `null` 说明这次 run 已经结束（`finishPromptRun()` 清过），
   *    直接按 `"settled"` 结算 —— 否则这里会白等到超时。
   * 2. **`agent_settled` 不能当唯一信号**：`prompt_done` 之后到达的那个不带 `__runId`，
   *    由 `classifySettleEvent` 忽略；运行途中到达的那个才带。
   * 3. **`abort` 之后一个事件都不发**：超时**自己**结算，先 resolve 再 abort 一次，
   *    所以任何“abort 之后再等回声”的写法都会挂到 timeout 之外。
   */
  waitForRunSettled(runId: number, timeoutMs: number): Promise<"settled" | "error" | "timeout"> {
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let unsubscribe: (() => void) | null = null;

      const settle = (outcome: "settled" | "error" | "timeout"): void => {
        if (settled) return;
        settled = true;
        if (timer) { clearTimeout(timer); timer = null; }
        resolve(outcome);
        const detach = unsubscribe;
        unsubscribe = null;
        // 不能在事件回调里同步 `unsubscribe()`：`emit()` 用 `for..of` 遍历
        // `this.listeners`，在回调内 splice 会让下一个监听者漏掉**这一条**事件
        // （一个 SSE 客户端就会丢掉 `prompt_done`）。推到下一个微任务再摘。
        if (detach) queueMicrotask(detach);
      };

      unsubscribe = this.onEvent((event: AgentEvent) => {
        const outcome = classifySettleEvent(event, runId);
        if (outcome) settle(outcome);
      });

      // 先订阅、再看状态：run 已经结束（并且清掉了 activePromptRunId）就没有后续事件可等。
      //
      // `activePromptRunId` 是**别的** run（多标签页接管 / follow-up）时也立即结算：
      // 本次 run 已经不再是活跃的那一个，再等就只会等到超时，然后 abort 掉**别人的** run。
      // 报 settled 而不是 error 也是故意的 —— 我们手里没有任何“它失败了”的证据，
      // 把一个可能已经成功的 run 记成 failed 比“不置可否”更糟。
      if (this.activePromptRunId !== runId) {
        settle("settled");
        return;
      }

      timer = setTimeout(() => {
        // 先 resolve 再 abort：abort 本身抛错也不能卡住调用方。
        settle("timeout");
        // 只在**本次** run 仍持有 active 时才 abort。超时与 abort 之间可能已经被另一个 run 接管，
        // 那一次 abort 会打断别人的对话（实测：abort 之后 wrapper 不发任何事件，所以这种越权
        // 打断在界面侧连痕迹都没有）。
        if (this.activePromptRunId === runId) {
          void this.send({ type: "abort" }).catch(() => {});
        }
      }, timeoutMs);
    });
  }

  /**
   * 唯一的一道「必须空闲才能执行」门闩。命令表在 `lib/agent-command-gate.ts`
   * （7 条：`set_model` / `fork` / `navigate_tree` / `set_thinking_level` /
   * `compact` / `set_tools` / `append_message`）。
   *
   * `prompt` 与 `bash` **故意不在表内**：`prompt` 还要先占住 `activePromptRunId`
   * （另一个标签页持有 run 时必须拒绝，而 `isBusy()` 可能还没更新），`bash` 还要看
   * `inner.isBashRunning`（shell 在跑时 agent 未必被标成 busy）。两者保留各自的检查。
   */
  private assertCommandIdle(command: string): void {
    if (commandRequiresIdle(command) && this.isBusy()) {
      throw new SessionBusyError(this.sessionId);
    }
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
      isBashRunning: this.inner.isBashRunning ?? false,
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
    const sequencedEvent = this.sequenceEvent(projectClientEvent(runEvent));
    this.bufferReplayEvent(sequencedEvent);
    this.resetIdleTimer();
    if (event.type === "agent_end" || event.type === "agent_start" || event.type === "agent_settled") notifyRunningChange();
    for (const listener of this.listeners) listener(sequencedEvent);
  }

  private withLatestEntryId(event: AgentEvent): AgentEvent {
    const message = event.message as { role?: unknown; timestamp?: unknown; content?: unknown; customType?: unknown } | undefined;
    if (!message) return event;
    if (message.role === "custom") {
      // pi appends a `custom_message` entry *before* emitting message_start/message_end
      // (agent-session `_appendCustomMessage`). Match the tail entry on customType +
      // content so the client gets a real entry id — never a `synth:` one, which is not
      // a session entry and would break fork/navigate_tree targets.
      try {
        const entries = this.inner.sessionManager.getEntries() as Array<{
          type?: string; id?: string; customType?: unknown; content?: unknown;
        }>;
        let serializedContent: string | undefined;
        const match = findAppendedEntry(entries, (entry) => {
          if (entry.type !== "custom_message" || typeof entry.id !== "string") return false;
          if (entry.customType !== message.customType) return false;
          // Identity first (the SDK usually hands back the entry's own object);
          // only serialize when that fails, inside the bounded window.
          if (entry.content === message.content) return true;
          serializedContent ??= JSON.stringify(message.content ?? []);
          return JSON.stringify(entry.content ?? []) === serializedContent;
        });
        if (match?.id) return { ...event, __entryId: match.id };
      } catch {
        // Fall through to the unchanged event below; a synthetic id is not an
        // acceptable substitute for a custom message.
      }
      return event;
    }
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult") {
      return event;
    }
    try {
      const entries = this.inner.sessionManager.getEntries() as Array<{ type?: string; id?: string; message?: unknown }>;
      let serializedMessage: string | undefined;
      const match = findAppendedEntry(entries, (entry) => {
        if (entry.type !== "message" || typeof entry.id !== "string") return false;
        if (entry.message === message) return true;
        serializedMessage ??= JSON.stringify(message);
        return JSON.stringify(entry.message) === serializedMessage;
      });
      if (match?.id) return { ...event, __entryId: match.id };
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
    // `destroy()` clears the timer; a run settling afterwards (the admission
    // fence rejects a prompt whose wrapper died mid-window) must not re-arm it.
    if (!this._alive) return;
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

  /**
   * Bind extension UI and command callbacks.
   *
   * Must run before prompts so extension `session_start` handlers can set
   * statuses/widgets and skills/prompt templates discovered from extensions are
   * visible to `get_commands`.
   */
  async bindExtensions(): Promise<void> {
    if (this.extensionsBound) return;
    const uiContext = this.createExtensionUiContext();
    const commandContextActions = this.createExtensionCommandContextActions();
    if (typeof this.inner.bindExtensions === "function") {
      await this.inner.bindExtensions({
        uiContext,
        mode: "rpc",
        commandContextActions,
        shutdownHandler: () => this.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "notify",
          notifyType: "warning",
          message: "Extension requested shutdown, but shutdown is not supported in AnnoVibe.",
        }),
        onError: (error: { extensionPath?: string; event?: string; error?: unknown }) => this.emit({
          type: "extension_error",
          extensionPath: error?.extensionPath ?? "unknown",
          event: error?.event ?? "unknown",
          error: error?.error instanceof Error ? error.error.message : String(error?.error ?? "Extension error"),
        }),
      } as never);
    } else {
      this.inner.extensionRunner?.setUIContext?.(uiContext, "rpc");
    }
    this.extensionsBound = true;
  }

  private createExtensionCommandContextActions(): Record<string, unknown> {
    return {
      waitForIdle: async () => {
        const agent = this.inner.agent as { waitForIdle?: () => Promise<void> };
        await agent.waitForIdle?.();
      },
      newSession: async () => ({ cancelled: true }),
      fork: async () => ({ cancelled: true }),
      navigateTree: async (targetId: string, options?: { summarize?: boolean }) => {
        const result = await this.inner.navigateTree(targetId, { summarize: options?.summarize });
        return { cancelled: result.cancelled };
      },
      switchSession: async () => ({ cancelled: true }),
      reload: async () => {
        await this.inner.reload?.();
        // Reload can replace the extension runner's UI context.
        this.extensionsBound = false;
        await this.bindExtensions();
      },
    };
  }

  private createExtensionUiContext(): Record<string, unknown> {
    const emitUi = (payload: Record<string, unknown>) => {
      this.emit({
        type: "extension_ui_request",
        id: randomUUID(),
        ...payload,
      });
    };

    return {
      select: (title: string, options: string[], opts?: { timeout?: number; signal?: AbortSignal }) => (
        this.requestExtensionUi(
          { method: "select", title, options, ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          undefined,
          (response) => (typeof response.value === "string" ? response.value : undefined),
          opts,
        )
      ),
      confirm: (title: string, message: string, opts?: { timeout?: number; signal?: AbortSignal }) => (
        this.requestExtensionUi(
          { method: "confirm", title, message, ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          false,
          (response) => response.confirmed === true,
          opts,
        )
      ),
      input: (title: string, placeholder?: string, opts?: { timeout?: number; signal?: AbortSignal }) => (
        this.requestExtensionUi(
          { method: "input", title, ...(placeholder !== undefined ? { placeholder } : {}), ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          undefined,
          (response) => (typeof response.value === "string" ? response.value : undefined),
          opts,
        )
      ),
      editor: (title: string, prefill?: string, opts?: { timeout?: number; signal?: AbortSignal }) => (
        this.requestExtensionUi(
          { method: "editor", title, ...(prefill !== undefined ? { prefill } : {}), ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          undefined,
          (response) => (typeof response.value === "string" ? response.value : undefined),
          opts,
        )
      ),
      notify: (message: string, type?: "info" | "warning" | "error") => {
        emitUi({ method: "notify", message, notifyType: type });
      },
      setStatus: (key: string, text: string | undefined) => {
        if (text === undefined) this.extensionStatuses.delete(key);
        else this.extensionStatuses.set(key, text);
        emitUi({ method: "setStatus", statusKey: key, statusText: text ?? null });
      },
      setWidget: (key: string, content: unknown, options?: { placement?: string }) => {
        if (Array.isArray(content) && content.every((line) => typeof line === "string")) {
          const lines = content as string[];
          const placement = options?.placement ?? "aboveEditor";
          this.extensionWidgets.set(key, { lines, placement });
          emitUi({ method: "setWidget", widgetKey: key, widgetLines: lines, widgetPlacement: placement });
          return;
        }
        if (content === undefined || typeof content === "function") {
          // Component factories are terminal-only. Clear any previous lines so
          // the web UI cannot keep showing a stale widget.
          this.extensionWidgets.delete(key);
          emitUi({ method: "setWidget", widgetKey: key, widgetLines: null });
        }
      },
      setTitle: (title: string) => emitUi({ method: "setTitle", title }),
      pasteToEditor: (text: string) => emitUi({ method: "set_editor_text", text }),
      setEditorText: (text: string) => emitUi({ method: "set_editor_text", text }),
      getEditorText: () => "",
      custom: async () => undefined,
      onTerminalInput: () => () => {},
      setWorkingMessage: () => {},
      setWorkingVisible: () => {},
      setWorkingIndicator: () => {},
      setHiddenThinkingLabel: () => {},
      setFooter: () => {},
      setHeader: () => {},
      addAutocompleteProvider: () => {},
      setEditorComponent: () => {},
      getEditorComponent: () => undefined,
      get theme() { return getPlainTextTheme(); },
      getAllThemes: () => [],
      getTheme: () => undefined,
      setTheme: () => ({ success: false, error: "Theme switching is not supported in AnnoVibe extension UI yet" }),
      getToolsExpanded: () => false,
      setToolsExpanded: () => {},
    };
  }

  private requestExtensionUi<T>(
    request: Record<string, unknown>,
    fallback: T,
    parse: (response: Record<string, unknown>) => T,
    opts?: { timeout?: number; signal?: AbortSignal },
  ): Promise<T> {
    if (opts?.signal?.aborted) return Promise.resolve(fallback);

    const id = randomUUID();
    return new Promise<T>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (value: T) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        this.pendingUiResponses.delete(id);
        resolve(value);
      };
      const emitDismiss = () => this.emit({ type: "extension_ui_request", id, method: "dismiss" });
      const onAbort = () => { emitDismiss(); finish(fallback); };

      this.pendingUiResponses.set(id, {
        respond: (response) => finish(parse(response)),
        cancel: () => finish(fallback),
      });
      opts?.signal?.addEventListener("abort", onAbort, { once: true });
      if (opts?.timeout && opts.timeout > 0) {
        timer = setTimeout(() => { emitDismiss(); finish(fallback); }, opts.timeout);
      }
      this.emit({ type: "extension_ui_request", id, ...request });
    });
  }

  private resolveExtensionUiResponse(response: Record<string, unknown>): void {
    const id = typeof response.id === "string" ? response.id : "";
    const pending = this.pendingUiResponses.get(id);
    if (!pending) return;
    if (response.cancelled === true) pending.cancel();
    else pending.respond(response);
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    this.resetIdleTimer();
    const type = command.type as string;

    switch (type) {
      case "prompt": {
        // Reserve the run before any async navigation or extension hooks. This is
        // the session-level admission boundary for concurrent browser tabs.
        // Deliberately outside `assertCommandIdle(type)`: it must also reject while
        // another tab already holds the run (`activePromptRunId`).
        if (this.activePromptRunId !== null || this.isBusy()) {
          throw new SessionBusyError(this.sessionId, this.isStandaloneCompaction() ? "compacting" : "running");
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
            this.assertPromptStillAdmitted(promptRunId);
          }
          if (typeof command.provider === "string" && typeof command.modelId === "string") {
            await this.applyModelSelection(command.provider, command.modelId);
            this.assertPromptStillAdmitted(promptRunId);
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

          // Acknowledge the POST only after pi's synchronous validation and
          // extension preflight accept the submission. Returning earlier made a
          // rejected prompt look accepted to the browser, which then lost the
          // optimistic message. The prompt itself keeps running in the background.
          let preflightAccepted = false;
          let preflightSettled = false;
          let acceptPreflight!: () => void;
          let rejectPreflight!: (error: unknown) => void;
          const preflight = new Promise<void>((resolve, reject) => {
            acceptPreflight = () => {
              if (preflightSettled) return;
              preflightAccepted = true;
              preflightSettled = true;
              resolve();
            };
            rejectPreflight = (error) => {
              if (preflightSettled) return;
              preflightSettled = true;
              reject(error);
            };
          });

          // Last fence before the SDK call: everything above may have awaited.
          this.assertPromptStillAdmitted(promptRunId);
          const prompt = this.inner.prompt(command.message as string, {
            ...(safeImages?.length ? { images: safeImages } : {}),
            // pi >= 1.4 calls this only after the prompt is accepted, with a
            // disposition ("started" | "queued" | "handled"). Rejections throw.
            preflightResult: () => acceptPreflight(),
          });

          void prompt
            .then(() => {
              // Compatibility fallback for SDK versions that resolve without
              // invoking the callback.
              acceptPreflight();
              this.emit({ type: "prompt_done", __runId: promptRunId });
            })
            .catch((error: unknown) => {
              rejectPreflight(error);
              if (!preflightAccepted || this.abortedPromptRunId === promptRunId) return;
              this.emit({
                type: "prompt_error",
                __runId: promptRunId,
                error: error instanceof Error ? error.message : String(error),
              });
            })
            .finally(() => this.finishPromptRun(promptRunId));

          await preflight;
          return { runId: promptRunId };
        } catch (error) {
          // A cancellation the user asked for is not a failure to report.
          if (!(isPromptAdmissionError(error) && isSilentAdmissionCancel(error.verdict))) {
            this.emit({
              type: "prompt_error",
              __runId: promptRunId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          this.finishPromptRun(promptRunId);
          throw error;
        }
      }

      case "abort":
        if (this.inner.isBashRunning) {
          this.inner.abortBash?.();
          return null;
        }
        this.abortedPromptRunId = this.promptRunId;
        await this.inner.abort();
        return null;

      case "abort_bash": {
        this.inner.abortBash?.();
        return null;
      }

      case "bash": {
        // Deliberately outside `assertCommandIdle(type)`: a running shell does not
        // always mark the agent busy, so `inner.isBashRunning` is checked too.
        if (this.isBusy() || this.inner.isBashRunning) {
          throw new SessionBusyError(this.sessionId);
        }
        if (typeof this.inner.executeBash !== "function") {
          throw new Error("Shell execution is not supported by this pi version");
        }
        const shellCommand = typeof command.command === "string" ? command.command.trim() : "";
        if (!shellCommand) throw new Error("command is required");
        const excludeFromContext = command.excludeFromContext === true;

        this.busyOperations.add("bash");
        this.setRuntimePhase("running_tools");
        this.resetIdleTimer();
        notifyRunningChange();
        this.emit({ type: "bash_execution_start", command: shellCommand, excludeFromContext });

        try {
          const result = await this.inner.executeBash(
            shellCommand,
            (chunk: string) => this.emit({ type: "bash_execution_update", command: shellCommand, chunk }),
            {
              excludeFromContext,
              // 宿主密钥不得进用户命令的 env（`!echo $ANNOVIBE_INTERNAL_TOKEN`）。
              operations: createSanitizedBashOperations({
                shellPath: this.inner.settingsManager.getShellPath(),
              }),
            },
          );
          // executeBash records a bashExecution entry in the session file.
          invalidateCachedSessionContext(this.sessionId);
          this.bumpSessionCwd();
          this.emit({
            type: "bash_done",
            command: shellCommand,
            output: result.output,
            exitCode: result.exitCode,
            cancelled: result.cancelled,
            truncated: result.truncated,
            fullOutputPath: result.fullOutputPath,
            excludeFromContext,
          });
          return result;
        } finally {
          this.busyOperations.delete("bash");
          if (!this.isBusy()) this.setRuntimePhase("idle");
          this.resetIdleTimer();
          notifyRunningChange();
        }
      }

      case "subagent_capabilities":
      case "subagent_status":
      case "subagent_steer":
      case "subagent_interrupt":
      case "subagent_stop":
      case "subagent_cost": {
        // Deliberately outside `assertCommandIdle(type)`: `steer` / `interrupt` /
        // `stop` exist *because* the session is busy. Validation, capability gating
        // and error→HTTP mapping all live in `lib/subagent-control-commands.ts`;
        // this layer only routes. `subagentControl === null` degrades to
        // 501 / `available: false` rather than throwing something unsupported.
        return runSubagentControlCommand(this.subagentControl, command);
      }

      case "get_state": {
        const model = this.inner.model;
        const contextUsage = this.inner.getContextUsage();
        const systemPrompt = getSessionSystemPrompt(this.inner);
        const systemPromptSections = getSystemPromptBox(this.inner)?.sections ?? null;
        const runtimeStatus = this.getRuntimeStatus();
        return {
          sessionId: this.inner.sessionId,
          sessionFile: this.inner.sessionFile ?? "",
          isStreaming: this.inner.isStreaming,
          isCompacting: this.inner.isCompacting,
          standaloneCompaction: this.isStandaloneCompaction(),
          autoCompactionEnabled: this.inner.autoCompactionEnabled,
          autoRetryEnabled: this.inner.autoRetryEnabled,
          model: model ? { id: model.id, provider: model.provider } : undefined,
          // Not a constant 0: any client that trusts this field would render
          // "0 messages" for a full session. Message entries only, same unit the
          // session list reports.
          messageCount: this.inner.sessionManager.getEntries()
            .filter((entry) => (entry as { type?: string }).type === "message").length,
          pendingMessageCount: this.inner.pendingMessageCount ?? 0,
          isBashRunning: this.inner.isBashRunning ?? false,
          queuedMessages: {
            steering: [...(this.inner.getSteeringMessages?.() ?? [])],
            followUp: [...(this.inner.getFollowUpMessages?.() ?? [])],
          },
          phase: runtimeStatus.phase,
          activeTools: runtimeStatus.activeTools,
          lastEventAt: runtimeStatus.lastEventAt,
          lastEventType: runtimeStatus.lastEventType,
          errorMessage: runtimeStatus.errorMessage,
          contextUsage: contextUsage
            ? { percent: contextUsage.percent, contextWindow: contextUsage.contextWindow, tokens: contextUsage.tokens }
            : null,
          systemPrompt,
          systemPromptSections,
          // 会话预算（已钳制的绝对 tokens）与模型**声明**的窗口分开报：UI 要显示
          // 「模型上限 …」，而 contextUsage.contextWindow 报的是生效后的窗口。
          contextBudget: getSessionMeta(this.sessionId)?.contextBudget ?? null,
          modelContextWindow: (this.modelRuntime.getModel(
            (model as { provider?: string } | undefined)?.provider ?? "",
            (model as { id?: string } | undefined)?.id ?? "",
          ) as { contextWindow?: number } | undefined)?.contextWindow ?? null,
          thinkingLevel: this.inner.thinkingLevel ?? "off",
          // 生效的图片缩放上限（注入后的）。与 `modelContextWindow` 相反：那个读
          // `modelRuntime`（要模型**声明**的窗口，不是被会话预算钳小的那个），这里读
          // 活着的会话模型（要看**真正生效**的值）。只给四个数字字段，无路径无自由文本。
          modelImageResizeLimits: parseImageResizeLimits(
            (model as { inputLimits?: { images?: { resize?: unknown } } } | undefined)
              ?.inputLimits?.images?.resize,
          ),
          extensionStatuses: [...this.extensionStatuses.entries()].map(([key, text]) => ({ key, text })),
          extensionWidgets: [...this.extensionWidgets.entries()].map(([key, widget]) => ({
            key,
            lines: widget.lines,
            placement: widget.placement,
          })),
          // Always present: a client must be able to tell "not available" from
          // "field missing", so the absent case is an explicit snapshot rather
          // than `undefined`. Never triggers an RPC (get_state is polled).
          subagentControl: this.subagentControlCapabilities(),
          // Same contract (`null` = 未接线), and the same "no RPC / no import / no fs"
          // rule: this is the box's in-memory snapshot, count-only and path-free.
          subagentCeiling: subagentCeilingSnapshot(this.subagentCeiling),
        };
      }

      case "set_model": {
        this.assertCommandIdle(type);
        const { provider, modelId } = command as { provider: string; modelId: string };
        // `persist: true` = 「设为新会话默认模型」（写 settings.json）；缺省只改本会话。
        const model = await this.applyModelSelection(provider, modelId, {
          persist: command.persist === true,
        });
        return {
          id: model.id,
          provider: model.provider,
          thinkingLevel: this.inner.thinkingLevel ?? "off",
        };
      }

      case "fork": {
        this.assertCommandIdle(type);
        const entryId = command.entryId as string;
        const sessionManager = this.inner.sessionManager;
        const currentSessionFile = this.inner.sessionFile;

        if (!sessionManager.isPersisted()) return { cancelled: true };
        if (!currentSessionFile) throw new Error("Persisted session is missing a session file");

        const entry = sessionManager.getEntry(entryId);
        if (!entry) throw new Error("Invalid entry ID for forking");

        const sessionDir = sessionManager.getSessionDir();
        let newSessionFile: string;
        let newSessionId: string;

        const plan = planFork(entry, currentSessionFile);
        if (plan.kind === "empty") {
          // Fork before the first message: create an empty session linked to this one
          const newManager = SessionManager.create(sessionManager.getCwd(), sessionDir);
          newManager.newSession({ parentSession: plan.parentSession });
          // `newSession()` only *assigns* a filename: pi's `_persist()` refuses to
          // write anything until the session holds a user/assistant message
          // (`_hasConversation()`). Materialize the header ourselves — one JSONL
          // line, `flag: "wx"` and the default 0o666&~umask mode, exactly like
          // `_persist()`. Without it `SessionManager.open()` would open a *missing*
          // path, mint a second id, and the id we return would 404 on
          // `GET /api/sessions/<id>` (the file never appears).
          // `newManager` is used for exactly two things (id + header) and then thrown
          // away. Do not cache or reuse it: its `flushed` flag is still false, so its
          // first `_persist()` would `openSync(path, "wx")` and throw EEXIST on the file
          // we just wrote. The next request opens the file fresh (`flushed = true`).
          const header = newManager.getHeader();
          if (!header) throw new Error("Failed to create forked session header");
          newSessionId = newManager.getSessionId();
          newSessionFile = newManager.getSessionFile() as string;
          materializeSessionHeader(newSessionFile, header);
        } else {
          // Fork after some history: copy path up to (but not including) the fork point
          const sourceManager = SessionManager.open(currentSessionFile, sessionDir);
          const forkedPath = sourceManager.createBranchedSession(plan.fromEntryId);
          if (!forkedPath) throw new Error("Failed to create forked session");
          newSessionFile = forkedPath;
          newSessionId = SessionManager.open(newSessionFile, sessionDir).getSessionId();
        }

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
        this.assertCommandIdle(type);
        const result = await this.inner.navigateTree(command.targetId as string, {});
        return { cancelled: result.cancelled };
      }

      case "set_thinking_level": {
        this.assertCommandIdle(type);
        const level = command.level as string;
        this.applyThinkingLevel(level);
        // `persist: true` = 「记住该模型的推理强度」，写的是**按模型**的档位。
        if (command.persist === true) await this.persistThinkingLevel(level);
        return null;
      }

      case "compact": {
        this.assertCommandIdle(type);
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
        const compactResult = result as {
          tokensBefore?: number;
          estimatedTokensAfter?: number;
          usage?: { cost?: { total?: number } };
        } | undefined;
        const compactCost = typeof compactResult?.usage?.cost?.total === "number"
          ? compactResult.usage.cost.total
          : null;
        return {
          tokensBefore: typeof compactResult?.tokensBefore === "number" ? compactResult.tokensBefore : null,
          tokensAfter: typeof compactResult?.estimatedTokensAfter === "number" ? compactResult.estimatedTokensAfter : null,
          reducedBy: typeof compactResult?.tokensBefore === "number" && typeof compactResult?.estimatedTokensAfter === "number"
            ? Math.max(0, compactResult.tokensBefore - compactResult.estimatedTokensAfter)
            : null,
          cost: compactCost,
        };
      }

      case "set_auto_compaction": {
        this.inner.setAutoCompactionEnabled(command.enabled as boolean);
        return null;
      }

      case "steer": {
        // 仅独立手动压缩时拒绝；run 内自动压缩的 steer 照常排队（判据见 isStandaloneCompaction）。
        if (this.isStandaloneCompaction()) throw new SessionBusyError(this.sessionId, "compacting");
        this.preparePromptContext(command.message as string);
        const steerImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        const steerModelInput = (this.inner.model as { input?: string[] } | null)?.input;
        const steerModelSupportsImages = !steerModelInput || steerModelInput.length === 0 || steerModelInput.includes("image");
        const safeSteerImages = steerModelSupportsImages ? steerImages : undefined;
        await this.trackBusy("steer", this.inner.steer(command.message as string, safeSteerImages?.length ? safeSteerImages : undefined));
        return null;
      }

      case "follow_up": {
        if (this.isStandaloneCompaction()) throw new SessionBusyError(this.sessionId, "compacting");
        this.preparePromptContext(command.message as string);
        const followImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        const followModelInput = (this.inner.model as { input?: string[] } | null)?.input;
        const followModelSupportsImages = !followModelInput || followModelInput.length === 0 || followModelInput.includes("image");
        const safeFollowImages = followModelSupportsImages ? followImages : undefined;
        await this.trackBusy("follow_up", this.inner.followUp(command.message as string, safeFollowImages?.length ? safeFollowImages : undefined));
        return null;
      }

      case "extension_ui_response": {
        this.resolveExtensionUiResponse(command);
        return null;
      }

      case "get_commands": {
        const commands: SlashCommandInfo[] = [];
        try {
          for (const registered of this.inner.extensionRunner?.getRegisteredCommands?.() ?? []) {
            commands.push({
              name: registered.invocationName,
              ...(registered.description ? { description: registered.description } : {}),
              source: "extension",
            });
          }
        } catch { /* extension registry unavailable */ }
        try {
          for (const template of this.inner.promptTemplates ?? []) {
            commands.push({
              name: template.name,
              ...(template.description ? { description: template.description } : {}),
              source: "prompt",
            });
          }
        } catch { /* prompt templates unavailable */ }
        try {
          for (const skill of this.inner.resourceLoader?.getSkills?.().skills ?? []) {
            commands.push({
              name: `skill:${skill.name}`,
              ...(skill.description ? { description: skill.description } : {}),
              source: "skill",
              ...(skill.disableModelInvocation ? { disableModelInvocation: true } : {}),
            });
          }
        } catch { /* skills unavailable */ }
        return { commands };
      }

      case "clear_queue": {
        // Full clear only: pi has no single-item dequeue and clear+requeue
        // would race the agent loop pulling messages mid-flight.
        return this.inner.clearQueue ? this.inner.clearQueue() : null;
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
        this.assertCommandIdle(type);
        const toolNames = this.filterAvailableToolNames(command.toolNames);
        this.inner.setActiveToolsByName(toolNames);
        this.applyRuntimePrompts();
        // Tool loadout changed → the child ceiling changed. Fire-and-forget: the
        // next `before_agent_start` sync is the safety net, and a ceiling problem
        // must not fail this command. The `.catch()` is not decoration: `sync()`
        // swallows its own errors today, but if that ever regresses, an unhandled
        // rejection is an `uncaughtException` (Node ≥ 15) — same shape as the
        // `updateSessionMeta(...).catch()` one line down.
        void this.subagentCeiling?.sync().catch(() => {});
        // Sidecar update is best-effort — failure must not block tool activation
        updateSessionMeta(this.sessionId, { lastToolNames: this.inner.getActiveToolNames() }).catch(() => {});
        return null;
      }

      case "set_context_budget": {
        this.assertCommandIdle(type);
        // 只缩不涨，钳制在 `clampContextBudget` 一处。`null` = 跟随模型。
        const modelWindow = (this.inner.model as { contextWindow?: number } | undefined)?.contextWindow ?? 0;
        // 注意：当前模型可能**已经**带着上一次预算（克隆过），所以钳制的基准必须
        // 是模型**声明**的窗口，否则预算只能一路变小、永远改不回去。
        const declared = this.modelRuntime.getModel(
          (this.inner.model as { provider?: string } | undefined)?.provider ?? "",
          (this.inner.model as { id?: string } | undefined)?.id ?? "",
        ) as { contextWindow?: number } | undefined;
        const baseWindow = declared?.contextWindow ?? modelWindow;
        const requested = command.budget;
        if (requested !== null && requested !== undefined && typeof requested !== "number") {
          throw new ContextBudgetError();
        }
        const budget = clampContextBudget(requested ?? null, baseWindow);
        // `updateSessionMeta` no-ops when the session has no meta file yet (a
        // pi-CLI session, a fixture). Creating one here is the difference between
        // "saved" and "I set it and nothing happened".
        if (getSessionMeta(this.sessionId)) {
          await updateSessionMeta(this.sessionId, { contextBudget: budget ?? undefined });
        } else {
          await setSessionMeta(this.sessionId, {
            sessionKind: "chat",
            lastToolNames: this.inner.getActiveToolNames(),
            createdBy: "manual",
            createdAt: new Date().toISOString(),
            contextBudget: budget ?? undefined,
          }, { cwd: this.cwd });
        }
        // 不就地改 model，也不调 setModel：实测 `setModel()` 会
        // `_getThinkingLevelForModelSwitch()` —— 把用户本会话选的推理强度重置回默认。
        // 改预算不应该顺手改掉推理强度，所以走**重建 wrapper**（trust 变更同款先例）。
        return { budget, modelWindow: baseWindow, requiresRestart: true };
      }

      case "abort_compaction": {
        this.inner.abortCompaction();
        return null;
      }

      case "set_session_name": {
        // 空名字是**合法状态**（= 清掉标题），不是错误：SDK 的 `getSessionName()` 对空名字
        // 返回 `undefined`，UI 于是回落到首条消息。原先把空名字当错误拒绝，等于让
        // 「清标题」这条路径必然 500。缺字段仍然拒绝 —— 那是调用方写错了，不是清标题。
        if (typeof command.name !== "string") throw new Error("Session name must be a string");
        const name = command.name.trim();
        (this.inner as unknown as AgentSession).setSessionName(name);
        invalidateCachedSessionContext(this.sessionId);
        void bumpSessionIndexBySessionId(this.sessionId);
        return null;
      }

      case "append_message": {
        // Append a context note (e.g. a fork handoff summary) as a custom message
        // without triggering an LLM turn. It is visible in chat and included in
        // the LLM context on the next prompt (see convertToLlm custom case).
        this.assertCommandIdle(type);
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
    // Control plane first: an in-flight `steer` / `stop` must fail now instead of
    // hanging for its full 15 s budget while the wrapper is already gone. This
    // only releases the box (client + bus subscriptions) — it must NEVER stop a
    // background subagent: destroying a wrapper is not a decision to abandon
    // work that will still write its result.
    try {
      this.subagentControl?.dispose("wrapper-destroyed");
    } catch (error) {
      // A broken transport must not keep `session_detached` from its listeners.
      console.warn("[annovibe] subagent control dispose failed:", error instanceof Error ? error.name : typeof error);
    }
    this.subagentControl = null;
    // Ceiling next to the control plane: order does not matter (they share nothing
    // but the session id), keeping them adjacent is what makes the pair readable.
    // Releasing here is what stops a ceiling from outliving its wrapper in
    // pi-subagents' globalThis registry.
    try {
      this.subagentCeiling?.dispose();
    } catch (error) {
      console.warn("[annovibe] subagent ceiling dispose failed:", error instanceof Error ? error.name : typeof error);
    }
    this.subagentCeiling = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.pendingAgentEndTimer) clearTimeout(this.pendingAgentEndTimer);
    this.pendingAgentEndTimer = null;
    this.unsubscribe?.();
    for (const pending of this.pendingUiResponses.values()) pending.cancel();
    this.pendingUiResponses.clear();
    // The SDK owns resources this wrapper cannot see: pi 1.4's `dispose()` aborts
    // retry/compaction/bash, invalidates the extension runner and runs
    // `cleanupSessionResources()` — whose only registrant today is the Codex
    // WebSocket closer. Without it a destroyed wrapper leaves that socket open.
    // `cleanupSessionResources()` can throw an AggregateError, so a failing
    // cleanup must not keep `session_detached` from its listeners.
    try {
      this.inner.dispose?.();
    } catch (error) {
      console.warn("[annovibe] agent session dispose failed:", error instanceof Error ? error.name : typeof error);
    }
    this.notifyDetached();
    this.onDestroyCallback?.();
    notifyRunningChange();
  }

  /**
   * Announce this wrapper's death to its SSE listeners.
   *
   * Transport lifetime is independent of wrapper lifetime: the idle timer can
   * destroy the wrapper while a browser stream stays open (the route's heartbeat
   * belongs to the stream, not to us). The next prompt then builds a NEW wrapper,
   * so the browser sits on a listener list nobody publishes to — the reply never
   * streams and only appears after a reconcile, with no error shown anywhere.
   *
   * The event is delivered directly (never buffered for replay: a future listener
   * must not replay a death that already happened) and the route treats it as
   * terminal, so the client reconnects and gets a fresh wrapper.
   */
  private notifyDetached(): void {
    const listeners = this.listeners;
    this.listeners = [];
    this.replayEvents = [];
    if (listeners.length === 0) return;
    const detached: AgentEvent = { type: "session_detached", sessionId: this.sessionId } as AgentEvent;
    for (const listener of listeners) {
      try {
        listener(detached);
      } catch {
        // A broken listener must not keep the others from learning about this.
      }
    }
  }

  private bumpSessionCwd(): void {
    const cwd = getSessionCwd(this.inner);
    if (cwd) bumpSessionIndex(cwd);
  }

  private async applyModelSelection(
    provider: string,
    modelId: string,
    options: { persist?: boolean } = {},
  ): Promise<ModelLike> {
    let model = this.modelRuntime.getModel(provider, modelId);
    if (!model) {
      const normalized = provider.toLowerCase().replace(/-/g, "");
      if (normalized !== provider) model = this.modelRuntime.getModel(normalized, modelId);
    }
    if (!model) {
      // The runtime may have been created before auth/models.json settled.
      try {
        await this.modelRuntime.refresh({ allowNetwork: false });
      } catch {
        // Fall through to the final lookup/error below.
      }
      model = this.modelRuntime.getModel(provider, modelId);
      if (!model) {
        const normalized = provider.toLowerCase().replace(/-/g, "");
        if (normalized !== provider) model = this.modelRuntime.getModel(normalized, modelId);
      }
    }
    if (!model) {
      // 领域错误：模型不在 registry 里（models.json 被改过 / enabledModels 排除）
      // 由路由层以 422 + MODEL_NOT_FOUND 返回，用户可以据此去改配置。
      throw new ModelSelectionError(MODEL_ERROR_CODES.notFound, provider, modelId);
    }
    // 切换前的模型只用于 notice（`setModel()` 会就地改写 state.model）。
    const previousModel = this.inner.model;
    const persist = options.persist === true;
    // 会话预算跟着模型走：换模型的瞬间就要按**新模型的窗口**重新钳制，否则一个
    // 为 200K 模型设的 100K 预算会在换到 128K 模型后继续生效（那不是用户要的），
    // 而一个 50K 预算换到 32K 模型上就变成了放大。`withContextBudget` 只缩不涨，
    // 且克隆——`getModel()` 给的是共享目录对象，就地改写会污染别的会话。
    // 图片缩放上限同一条路径：换模型后必须按**新模型**重算（用户为它声明了就按用户的，
    // 没声明就还是我们的默认），否则切模型会悄悄回到目录的 4.5MB 单图上限。
    const budget = getSessionMeta(this.sessionId)?.contextBudget ?? null;
    const scopedModel = withSessionModelOverrides(model as unknown as Model<Api>, {
      budget,
      userImageResize: readUserImageResize(getAgentDir(), model),
    }) as unknown as ModelLike;
    try {
      await (this.inner as unknown as PersistableModelSession).setModel(scopedModel, { persist });
    } catch (error) {
      // pi 在拿不到凭据时抛内部消息；能识别就换成可操作文案，识别不了原样抛。
      // 只记 `name`：上游 message 可能带路径甚至 key 片段（安全审核建议）。
      console.warn("[set_model] model selection failed:", error instanceof Error ? error.name : typeof error);
      const converted = toModelSelectionError(error, provider, modelId);
      if (!converted) throw error;
      // 把原始错误挂到 cause：客户端只会看到 `messageFor()` 生成的固定文案，
      // 而 `apiErrorResponse` 只记录转换后的 message。cause 保留原始错误供进程内排查
      // （当前只在上面的 console.warn 里记录 name；cause 不会被序列化给客户端）。
      if (converted.cause === undefined) converted.cause = error;
      throw converted;
    }
    let persistFailed = false;
    if (persist) {
      // pi 的设置写入是异步队列（`save()` → `enqueueWrite()`）。先等它落盘再清缓存，
      // 否则紧接着的 `/api/models` 会把旧的 defaultModel 重建进 60s 缓存。
      try {
        await this.inner.settingsManager.flush();
      } catch (error) {
        // 只记 `name`：上游 message 可能带路径。
        console.warn("[set_model] settings flush failed:", error instanceof Error ? error.name : typeof error);
        persistFailed = true;
      }
      // 内存里的模型已经换过了，缓存照样清掉（下一次读会重新读磁盘，可能还是旧默认模型）。
      invalidateModelsCache();
    }
    // notice 先写：切模型在会话层面已经生效，落盘失败不应该把这条痕迹也丢掉。
    await this.appendModelSwitchNotice(previousModel, model);
    // 写盘失败不能只 warn：客户端会据 2xx 提示「已设为默认模型」，而重启后又会回到旧模型。
    if (persistFailed) throw new ModelPersistError();
    return model;
  }

  /**
   * 切模型后追加一条持久 notice（`custom_message`），让回看会话的人知道上面那些
   * assistant 消息是旧模型生成的。
   *
   * 只在 provider/modelId 真的变化、且会话已经有消息时写：新会话的第一条 prompt
   * 也会走 `applyModelSelection()`，那里写 notice 只会得到一条纯噪音。
   * 任何失败都只 warn —— notice 是锦上添花，绝不能影响 `set_model` 的结果。
   */
  private async appendModelSwitchNotice(
    from: ModelLike | undefined,
    to: ModelLike,
  ): Promise<void> {
    if (!from) return;
    if (from.provider === to.provider && from.id === to.id) return;
    if (!this.inner.sendCustomMessage) return;
    // 「已有历史」= 已有 message entry（user/assistant/toolResult/bash）。
    // 刚创建的会话可能已经有 model_change / thinking_level_change 之类的元数据
    // entry，用 `getEntries().length > 0` 会把空会话也算成有历史。
    const hasHistory = this.inner.sessionManager
      .getEntries()
      .some((entry) => entry.type === "message");
    if (!hasHistory) return;

    const fromLabel = noticeLabel(from.provider, from.id);
    const toLabel = noticeLabel(to.provider, to.id);
    try {
      await (this.inner.sendCustomMessage as unknown as RichCustomMessageSender)(
        {
          customType: "model-selection",
          content: [{
            type: "text",
            text: `[model changed: assistant turns above this point were generated by ${fromLabel}; the session continues with ${toLabel}]`,
          }],
          display: true,
          details: { from: fromLabel, to: toLabel },
        },
        { triggerTurn: false },
      );
    } catch (error) {
      console.warn("[set_model] model switch notice failed:", error instanceof Error ? error.name : typeof error);
    }
  }

  /**
   * 「记住该模型的推理强度」：写 settings.json 的 `modelThinkingLevels`（key 为
   * `provider/modelId`），与 CLI 共享同一份语义。
   *
   * 刻意**不**用 `setThinkingLevel(level, { persist: true })`：pi 那个 persist 写的是
   * **全局默认档位**，会顺手改掉其它模型/新会话的默认值。
   * 落盘的是会话实际生效的档位（`setThinkingLevel()` 已按模型能力 clamp 过），
   * 这样「记住」的结果与当前会话一致。
   */
  private async persistThinkingLevel(requested: string): Promise<void> {
    const model = this.inner.model;
    if (!model) return;
    const effective = (this.inner.thinkingLevel ?? requested) as Parameters<
      SettingsManager["setModelThinkingLevel"]
    >[2];
    this.inner.settingsManager.setModelThinkingLevel(model.provider, model.id, effective);
    // 写入是异步队列，等它落盘再返回，避免下一次读取看到旧值。
    // 落盘失败同样要能被客户端识别（否则 UI 会提示「已记住」而重启后就变回去了）。
    try {
      await this.inner.settingsManager.flush();
    } catch (error) {
      console.warn("[set_thinking_level] settings flush failed:", error instanceof Error ? error.name : typeof error);
      throw new ModelPersistError("推理强度已切换，但写入设置失败（磁盘只读或权限不足）");
    }
  }

  private applyThinkingLevel(level: string): void {
    // Agent state is getter-only in pi 1.4, so the level goes through the
    // session setter; the DeepSeek xhigh compat mapping lives inside pi.
    this.inner.setThinkingLevel(level);
  }

  /**
   * Re-check the reservation after every await in the admission window. `abort`
   * and `destroy()` can both land between `activePromptRunId = runId` and
   * `inner.prompt()`; without this the reserved run still starts.
   */
  private assertPromptStillAdmitted(promptRunId: number): void {
    const verdict = classifyPromptAdmission({
      runId: promptRunId,
      activeRunId: this.activePromptRunId,
      abortedRunId: this.abortedPromptRunId,
      alive: this._alive,
    });
    if (verdict !== "proceed") throw new PromptAdmissionError(verdict);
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

  /**
   * **瞬态**事件：只推给当前在线的监听者，不进 replay 环、不刷新运行计时。
   *
   * 子 agent 控制面的 `jobs-changed` 在子 agent 输出期可达 ~1 次/秒。若它也走
   * `emit()`：
   *
   * - 200 条 replay 环会在几秒内被挤满，接着一次重连（刷新页面 / 切标签页回来）
   *   就丢掉全部 `message_update` delta → 客户端收到 `replay_gap` → 整段会话重载；
   * - `recordRuntimeEvent()` 会刷新 `lastEventAtMs`，于是 25 s 的流式 stall 自愈
   *   被一条与模型输出无关的指示灯事件永久续命（真的卡死时永远等不到兜底）。
   *
   * 代价是这类事件**不重放**：断线期间的控制面变化由面板自己重新读一次
   * `subagent_status` 补齐（`hooks/useSubagentControl.ts` 打开即可见）。
   * 监听器异常逐个吞掉：一个坏 SSE 客户端不能让扩展的 emit 循环抛错。
   */
  private emitTransient(event: AgentEvent): void {
    for (const l of this.listeners) {
      try {
        l(event);
      } catch (error) {
        console.error("[rpc-manager] transient listener threw:", error);
      }
    }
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
        // 「这次 subagent launch 被允许了什么」——热路径，只排队不写盘。
        if (name === "subagent") this.scheduleSubagentAudit(event);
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

      case "agent_settled":
        // pi 0.84 emits this once retries, compaction and follow-ups are done.
        // `agent_end` may already have moved the UI to idle; this is the
        // authoritative final state.
        this.activeTools.clear();
        this.setRuntimePhase("idle", now);
        this.runStartedAtMs = null;
        this.firstModelEventAtMs = null;
        break;
    }
  }

  /**
   * Prompt composition happens per turn inside `before_agent_start`
   * (lib/system-prompt-extension.ts), using pi's freshly rendered prompt. The
   * old implementation mutated a startup snapshot, so after `set_tools` the
   * tool section still claimed no tools were available and the model emitted
   * native tool-call markup as plain text instead of calling the tool.
   * Here we only record the message for the next composition.
   */
  private preparePromptContext(message?: string): void {
    const box = getSystemPromptBox(this.inner);
    if (box) box.message = message;
  }

  private applyRuntimePrompts(message?: string): void {
    this.preparePromptContext(message);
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


/**
 * Project an agent event onto the wire format the browser consumes.
 *
 * pi 0.80 sends `message_update` with BOTH a cumulative `message` snapshot and
 * an `assistantMessageEvent` whose `partial` is the same full message again.
 * The UI reads `message` only (grep: no assistantMessageEvent consumer), so
 * forwarding `partial` doubles every delta and makes long replies O(n²).
 * The replay buffer used to retain 200 of those oversized events as well.
 *
 * NOTE: pi 0.84 removes the cumulative `message` field entirely and expects
 * clients to assemble `assistantMessageEvent` deltas. When the SDK is upgraded,
 * replace this projection with a delta reducer (see roadmap v2 §1.2 / Phase 4).
 */
function getSessionSystemPrompt(session: AgentSessionLike): string {
  const box = getSystemPromptBox(session);
  if (box) return box.override ?? box.base;
  return (session as { systemPrompt?: string }).systemPrompt ?? "";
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

/**
 * Compose Annovibe's base system prompt and record how many characters each
 * attributable part contributed.
 *
 * The char counts are a **side-channel, not a second source of truth**: the
 * returned text is still the only thing pi sees. They exist because pi reports
 * no per-section token accounting, while we are the ones concatenating these
 * parts — so the sizes are exactly known here and nowhere else. `persona` is
 * taken as the remainder of the base string, which folds in the join
 * separators: the buckets then account for the base exactly, with no characters
 * silently lost or double-counted.
 */
function buildFinalBaseSystemPrompt(input: {
  cwd: string;
  agentDir: string;
  piSystemPrompt: string;
}): { prompt: string; sections: PromptSectionChars } {
  const promptParts: string[] = [];
  const sections = emptyPromptSectionChars();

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
    const block = [
      "## Tool, Skill, and Project Instructions",
      "",
      "The following instructions were generated by AnnoVibe/pi for tools, skills, and project-specific guidance.",
      "Follow them as system instructions, with SOUL/HARNESS above defining identity and global behavior.",
      "",
      piPrompt,
    ].join("\n");
    promptParts.push(block);
    // pi's own <skills> section is structural (its section loop emits the
    // wrapper); an absent marker means 0, never a guess. The Annovibe header
    // above rides along in `tools`.
    const split = measureSkillsSection(block);
    sections.skills = split.skills;
    sections.tools = split.tools;
  }

  const prompt = promptParts.join("\n\n").trim();
  // Charge the join separators to persona so persona + tools + skills equals
  // the base length exactly — a breakdown that silently loses characters is
  // the kind of small lie this codebase does not ship.
  sections.persona = Math.max(0, prompt.length - sections.tools - sections.skills);
  return { prompt, sections };
}

/**
 * The model this session's transcript selects, resolved against the live catalog.
 *
 * Mirrors pi's own `getSessionContextSettings` (last `model_change` **or**
 * assistant message wins — an assistant reply records the model that actually
 * answered, which can differ from the last explicit switch). Used only to apply
 * a session context budget at creation; returning undefined means "let the SDK
 * choose", which is today's behaviour byte for byte.
 */
function resolveBranchModel(
  sessionManager: AgentSessionLike["sessionManager"],
  modelRuntime: { getModel(provider: string, modelId: string): unknown },
): Model<Api> | undefined {
  let selected: { provider: string; modelId: string } | null = null;
  try {
    for (const entry of sessionManager.getBranch() as unknown[]) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as { type?: unknown; provider?: unknown; modelId?: unknown; message?: unknown };
      if (record.type === "model_change" && typeof record.provider === "string" && typeof record.modelId === "string") {
        selected = { provider: record.provider, modelId: record.modelId };
        continue;
      }
      if (record.type !== "message" || !record.message || typeof record.message !== "object") continue;
      const message = record.message as { role?: unknown; provider?: unknown; model?: unknown };
      if (message.role === "assistant" && typeof message.provider === "string" && typeof message.model === "string") {
        selected = { provider: message.provider, modelId: message.model };
      }
    }
  } catch {
    return undefined;
  }
  if (!selected) return undefined;
  return modelRuntime.getModel(selected.provider, selected.modelId) as Model<Api> | undefined;
}

/**
 * 应用会话级的模型覆盖（上下文预算 + 图片缩放上限），一次克隆里给全。
 *
 * 两个覆盖必须走同一条路径：`withContextBudget` 在没有预算时返回原对象，所以「有预算才
 * 克隆」的老写法会让图片上限永远注入不进去。两次克隆合并成一次，代价只是一个浅拷贝，
 * 而 `getModel()` 的共享目录对象一个字段都不动（见 `lib/context-budget.ts` /
 * `lib/image-limits.ts` 各自的「克隆不就地改」说明）。
 *
 * `userImageResize` 必须是调用方从**用户 models.json** 算出来的：模型对象上的
 * `inputLimits.images.resize` 分不出人和库（目录数据给每个视觉模型都预置了 2000/4.5MB），
 * 所以「模型已声明就尊重」等于永远空操作。见 `lib/image-limits.ts` 文件头。
 */
function withSessionModelOverrides<T extends ImageLimitModelShape & { contextWindow?: number }>(
  model: T,
  options: { budget: number | null; userImageResize: Partial<ImageResizeLimits> | null },
): T {
  return withImageResizeLimits(withContextBudget(model, options.budget), {
    userDeclared: options.userImageResize,
  });
}

/**
 * 读用户 models.json 里针对某个模型的图片缩放声明（没声明 = `null`）。
 *
 * **每次 start / 换模型读一次，不进每轮 `before_agent_start`：** 这是为会话**选模型**时
 * 才需要的一个只读快照，放推进热路径只会给每一轮加一次 fs 读 + JSON.parse。
 * `readModelsJsonBestEffort()` 自己不吃异常（读不出来就 `{ providers: {} }`），所以配置
 * 文件坏了只该退回默认值，不该让会话启动失败。
 */
function readUserImageResize(
  agentDir: string,
  model: { provider: string; id: string },
): Partial<ImageResizeLimits> | null {
  return userDeclaredImageResize(
    readModelsJsonBestEffort(join(agentDir, "models.json")),
    model.provider,
    model.id,
  );
}

/**
 * settings 里的默认模型，镜像 pi `findInitialModel` 的第 2 步。
 *
 * 只做第 2 步（saved default），**不做**第 3 步（"first available model"）：第 3 步是
 * 「用户没有指定时随便挑一个」，我们替 SDK 挑只会让行为偏离 `pi` CLI；返回 `undefined`
 * 就等于「这一步没有答案」，SDK 自己会走完整个优先级链。
 */
function resolveDefaultModel(
  settingsManager: SettingsManager,
  modelRuntime: { getModel(provider: string, modelId: string): unknown },
): Model<Api> | undefined {
  const provider = settingsManager.getDefaultProvider();
  const modelId = settingsManager.getDefaultModel();
  if (!provider || !modelId) return undefined;
  return modelRuntime.getModel(provider, modelId) as Model<Api> | undefined;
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

/**
 * Drop idle wrappers for a cwd after its trust decision changed.
 *
 * Trust is resolved when session services are created, so a live wrapper keeps
 * its old resource set. Destroying idle wrappers is safe (the next request
 * reloads from the session file); busy wrappers are reported back and pick up
 * the new decision on their next start.
 */
export function destroyIdleRpcSessionsForCwd(cwd: string): { destroyed: string[]; busy: string[] } {
  const normalized = process.platform === "win32" ? resolve(cwd).toLowerCase() : resolve(cwd);
  const destroyed: string[] = [];
  const busy: string[] = [];
  for (const [sessionId, wrapper] of getRegistry()) {
    if (!wrapper.isAlive()) continue;
    const wrapperCwd = wrapper.cwd ? (process.platform === "win32" ? resolve(wrapper.cwd).toLowerCase() : resolve(wrapper.cwd)) : "";
    if (wrapperCwd !== normalized) continue;
    if (wrapper.isBusy()) {
      busy.push(sessionId);
    } else {
      wrapper.destroy();
      destroyed.push(sessionId);
    }
  }
  return { destroyed, busy };
}

/**
 * 所有 busy wrapper 的 session id。
 *
 * `exclude` 是给**自动化 runner** 用的：automation 自己的运行也占一个 busy wrapper，
 * 不排除的话“有人类在跑”永远为真、并发被锁到 1（plan-v2 F5）。默认无参行为不变 ——
 * 现有 4 个调用点（`/api/sessions`、`/api/agent/running`、其 SSE、`notifyRunningChange()`）
 * 拿到的仍是完整列表。
 */
export function getRunningRpcSessionIds(options?: { exclude?: Iterable<string> }): string[] {
  const excluded = options?.exclude ? new Set(options.exclude) : null;
  const ids = new Set<string>();
  for (const [sessionId, session] of getRegistry()) {
    if (!session.isAlive() || !session.isBusy()) continue;
    const id = session.sessionId || sessionId;
    if (excluded?.has(id)) continue;
    ids.add(id);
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

function openOrCreateSessionManager(
  sessionFile: string,
  cwd: string,
  requestedSessionId: string,
): SessionManager {
  if (sessionFile && existsSync(sessionFile)) {
    return SessionManager.open(sessionFile, undefined);
  }

  const manager = sessionFile
    ? SessionManager.create(cwd, dirname(sessionFile))
    : SessionManager.create(cwd, undefined);

  // A missing explicit path (stale cache after a wrapper restart) keeps the
  // requested id when it is a real session id.
  if (sessionFile && !requestedSessionId.startsWith("__")) {
    try {
      manager.newSession({ id: requestedSessionId });
    } catch {
      // Invalid/foreign id: keep the generated one.
    }
  }

  const target = sessionFile || manager.getSessionFile();
  const header = manager.getHeader();
  if (!target || !header) return manager;

  // `wx` (via the helper), not the default `w`: a session file created between
  // the `existsSync` fast path above and this write must raise `EEXIST` instead
  // of being truncated.
  materializeSessionHeader(target, header);
  return SessionManager.open(target, undefined);
}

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

    // pi defers writing a fresh session until the first assistant reply. Without
    // a header on disk, any wrapper restart (project trust change, plugin
    // reload, idle eviction) reopens a *missing* path, and SessionManager.open
    // falls back to process.cwd() and a new session id. Persist the header now
    // and reopen it: the reopened manager has `flushed = true`, so later
    // appends are written instead of failing with EEXIST on first persistence.
    const sessionManager = openOrCreateSessionManager(sessionFile, cwd, sessionId);

    const settingsManager = SettingsManager.create(cwd, agentDir);
    // Hand-off to the before_agent_start extension; see lib/system-prompt-extension.ts.
    const promptBox = createSystemPromptBox();
    const plotPackageRoot = resolvePackageRoot("@seqyuan/pi-kernel-plot");
    // Project-local extensions/settings/skills stay dormant until the user
    // trusts the project. Inline AnnoVibe factories are always loaded.
    const trustReloadOptions = projectTrustReloadOptions(cwd, agentDir);
    // 每次 start 新建一条 bus：wrapper 被 idle 淘汰 / 项目信任变化 / 插件重载替换时，
    // 旧 bridge 只留在被丢弃的那条 bus 上（SDK 不会替我们 invalidate 它）。
    const subagentBus = createSubagentBus();
    // 能力上限盒子：工具 loadout 在 inner 建好之后才存在，所以先给一个读取器，后面再填。
    // `dry-run`（默认）下它只算 + 打一行日志，绝不注册。
    let ceilingSource: { getActiveToolNames: () => string[] } | null = null;
    const subagentCeiling = createSubagentCeilingBox({
      agentDir,
      getActiveToolNames: () => ceilingSource?.getActiveToolNames() ?? [],
      // 项目信任 = 子 agent 能不能继承项目本地扩展 / `mcp:` 选择器。不信任（含读失败，
      // 由盒子归为 untrusted 并记 `trust-unreadable`）就 `denyExtensions: true`。
      // 闭包读的是 `lib/project-trust.ts` 的既有 API，盒子本身不 import SDK。
      resolveProjectTrusted: () => getProjectTrustStatus(cwd, agentDir).trusted,
    });
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
      resourceLoaderOptions: {
        // pi-subagents 的进程内 RPC bridge 注册在**它拿到的这条 bus** 上，所以这条
        // bus 必须是我们建的、并且交给同一个 wrapper 的 box。一个 wrapper 一条 bus：
        // 复用会让一个请求收到两条应答，并让 A 会话的 ping 被 B 会话的 bridge 应答
        // （见 lib/subagent-integration.ts 的实测记录）。全仓库只有这一处注入。
        ...subagentResourceLoaderOptions(subagentBus),
        additionalSkillPaths: plotPackageRoot ? [join(plotPackageRoot, "skills")] : [],
        extensionFactories: [
          registerAnnoVibePlotKernelExtension,
          registerAnnoVibeMemoryExtension,
          registerAnnoVibeAutomationToolExtension,
          registerAnnovibeSystemPromptExtension(promptBox),
          // 零 prompt footprint：不注册工具、不改 prompt、不写 settings。
          registerSubagentCeilingExtension(subagentCeiling),
          // 同名覆盖内置 bash，只为在 spawnHook 里剥掉宿主密钥 / 宿主运行时 env。
          annoVibeCommandEnvExtension({
            cwd,
            shellPath: settingsManager.getShellPath(),
            commandPrefix: settingsManager.getShellCommandPrefix(),
          }),
        ],
      },
    });
    const metaToolNames = !toolNames && sessionId ? getSessionMeta(sessionId)?.lastToolNames : undefined;
    const startupToolNames = filterAvailableStartupToolNames(toolNames ?? metaToolNames, agentDir);
    const enabledModels = settingsManager.getEnabledModels() ?? [];
    let scopedModels: ScopedModel[] | undefined;
    if (enabledModels.length > 0) {
      const scope = await resolveModelScopeWithDiagnostics(enabledModels, services.modelRuntime);
      for (const diagnostic of scope.diagnostics) {
        console.warn(`[annovibe] enabledModels: ${diagnostic.message}`);
      }
      if (scope.scopedModels.length > 0) scopedModels = scope.scopedModels;
    }

    // Session-level model overrides: the context budget and the image resize limits.
    // **Not** the scopedModels path: measured on pi 1.7.0, `createAgentSession`
    // passes a hard-coded `scopedModels: []` to `findInitialModel`, and that
    // function only honours scoped models when `!isContinuing` — so scopedModels
    // can never change the active model's limits here (tech-debt §52). The
    // supported lever is the explicit `model` option, which takes precedence over
    // the transcript's restored model.
    //
    // Resolving the model ourselves is the price of that lever, so the rule
    // mirrors the SDK's own `getSessionContextSettings` (last model_change or
    // assistant message wins), then pi's `findInitialModel` step 2 (settings
    // default). Nothing resolved ⇒ pass no model at all and the SDK picks exactly
    // as before — we never invent a model the user did not configure.
    //
    // 图片上限必须**总是**注入，所以这里不再用 `sessionBudget !== null` 去判：
    // `withContextBudget` 在没有预算时返回原对象，旧写法下没有预算的会话就根本不会
    // 走到克隆这一步，图片上限永远进不去。
    const sessionBudget = sessionId ? getSessionMeta(sessionId)?.contextBudget ?? null : null;
    const branchModel = resolveBranchModel(sessionManager, services.modelRuntime)
      ?? resolveDefaultModel(settingsManager, services.modelRuntime);
    const overriddenModel = branchModel
      ? withSessionModelOverrides(branchModel, {
          budget: sessionBudget,
          userImageResize: readUserImageResize(agentDir, branchModel),
        })
      : undefined;
    // **安全闸：只有已配置凭据的模型才能显式传给 SDK。**
    // SDK 自己的兜底（sdk.js:90-105）“restored model has no auth → 记一条
    // modelFallbackMessage 并回退到默认模型” 只在 **没有传 `model`** 时才会跑。
    // 把一个没凭据的模型传进去，会把一次优雅回退变成硬失败（每次 prompt 都报缺少凭据，
    // 且用户看不到任何回退提示）——这是本包唯一的回归风险，别删这一行。
    const modelHasAuth = branchModel
      ? services.modelRuntime.hasConfiguredAuth(branchModel.provider)
      : false;
    const injectedModel = modelHasAuth ? overriddenModel : undefined;

    // Create with the full tool set and narrow afterwards. Passing a narrow
    // allowlist at creation also narrows the prompt's tool snippets, and pi
    // never regenerates them — so a later `set_tools(["read"])` would activate
    // the tool for the API while the system prompt still said no tools were
    // available (the model then answered "I can't read files").
    const { session: inner } = await createAgentSessionFromServices({
      services,
      sessionManager,
      ...(scopedModels ? { scopedModels } : {}),
      ...(injectedModel ? { model: injectedModel } : {}),
    });

    attachSystemPromptBox(inner, promptBox);
    promptBox.base = (inner as { systemPrompt?: string }).systemPrompt ?? "";

    const wrapper = new AgentSessionWrapper(inner, services.modelRuntime);
    // 让能力上限盒子读到真实 loadout，并让 wrapper 在 set_tools 后同步、destroy 时释放。
    ceilingSource = inner;
    wrapper.attachSubagentCeiling(subagentCeiling);
    // 控制面接线：box 与扩展共用这一条 bus。绑定要在 bindExtensions 之前 ——
    // 扩展在激活时注册 bridge，`ready` 在 session_start 之后才发，先订才不会漏。
    wrapper.attachSubagentControl(subagentBus);
    // Bind before computing the custom prompt: extension session_start handlers
    // may set statuses/widgets, and resources_discover may add skills/prompts.
    // A broken extension must not make the session unusable.
    try {
      await wrapper.bindExtensions();
    } catch (error) {
      console.error("[annovibe] extension binding failed:", error instanceof Error ? error.message : error);
    }

    // Narrow to the requested tools (or the default preset) before the first
    // composition so the prompt matches the live loadout.
    inner.setActiveToolsByName(startupToolNames ?? DEFAULT_ACTIVE_TOOL_NAMES);

    // One composer for every turn: pi's rendered prompt in, Annovibe's out.
    let kernelCache: { mtime: number; summary: string } | null = null;
    const composePrompt = (piBasePrompt: string): string => {
      // Derive "no tools" from the live loadout, not from the startup snapshot:
      // `set_tools` can turn tools on/off mid-session and pi's prompt is the
      // only place the tool list/skills section comes from.
      const activeToolNames = inner.getActiveToolNames();
      const toolsDisabled = activeToolNames.length === 0;
      const { prompt: base, sections } = buildFinalBaseSystemPrompt({
        cwd,
        agentDir,
        piSystemPrompt: toolsDisabled ? "" : piBasePrompt,
      });
      const plotMode = hasPlotModeTool(activeToolNames);
      // Generative UI is always on (0.8.204): the widget capability + per-message
      // guidelines are part of every composed prompt, with no setting to skip them.
      let prompt = applyPlotModePrompt(withWidgetCapabilityPrompt(base), plotMode);

      if (promptBox.message) {
        prompt = withWidgetGuidelinesForMessage(
          prompt,
          promptBox.message,
          { force: branchHasWidgetOutput(inner.sessionManager) },
        );
      }

      const sessionFile = inner.sessionFile;
      if (plotMode && sessionFile) {
        let mtime = 0;
        try { mtime = statSync(sessionFile).mtimeMs; } catch { mtime = 0; }
        if (kernelCache && kernelCache.mtime === mtime) {
          prompt = `${prompt}\n\n${kernelCache.summary}`;
        } else {
          const parsed = parseWorkbenchKernelState(sessionFile);
          kernelCache = parsed ? { mtime, summary: buildKernelStateSummary(parsed) } : null;
          if (kernelCache) prompt = `${prompt}\n\n${kernelCache.summary}`;
        }
      } else {
        kernelCache = null;
      }

      if (channel === "im") prompt = injectImChannelPrompt(prompt);
      // Everything appended after the base (widget capability/guidelines, plot,
      // kernel summary, IM) is attributable as one "runtime" bucket. Recorded
      // per turn, next to the prompt it describes — never cached from startup,
      // for the same reason the prompt itself is not.
      sections.runtime = Math.max(0, prompt.length - base.length);
      promptBox.sections = sections;
      return prompt;
    };
    promptBox.compose = composePrompt;
    promptBox.getActiveToolNames = () => inner.getActiveToolNames();
    promptBox.base = composePrompt((inner as { systemPrompt?: string }).systemPrompt ?? "");
    promptBox.override = promptBox.base;

    wrapper.start();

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
