/**
 * 六条 `subagent_*` 命令的**参数校验 + 能力门控 + 错误映射**（纯逻辑，`npm test` 直接
 * 加载：除传输层的错误类和投影层的 `redactSubagentText` 外不碰任何东西）。
 *
 * 分工刻意划在这里：
 * - `lib/subagent-control-box.ts` 只管 RPC（不构造 HTTP 状态）；
 * - `lib/rpc-manager.ts` 只做「命令 → 这里」一跳；
 * - 本文件把「浏览器给的东西」先校验成上游认识的参数，再把 RPC 错误类映射成闭合的
 *   `{ status, code }`。
 *
 * **顺序是校验 → 能力 → RPC**，每次都按这个顺序：
 * 1. 校验：不碰网络、不依赖 pi-subagents 是否安装。所以「空 id / 空白 message /
 *    负数 index / 未知 mode / 多余 dir」在任何环境下都是 422，且一次 RPC 都不发
 *    （单测用假 box 的调用计数断言这一点）。
 * 2. 能力：`available: false` 或该方法没广告 → 501，同样不发 RPC。
 * 3. RPC：错误码映射见 `mapRpcError()`。
 *
 * 为什么拒绝多余参数：`status` / `steer` / `stop` 在上游都接受 `dir`（「这个 async
 * 运行目录」）。接受它就等于让浏览器指定服务端的一个路径去读 —— 那是文件系统边界，
 * 不是控制面参数。白名单之外一律 422。
 *
 * 六条命令**全部不在** `IDLE_GATED_COMMANDS` 里（`lib/agent-command-gate.ts`）：
 * `steer` / `interrupt` / `stop` 正是运行中才需要，忙时拒绝它们是本末倒置。
 */

import {
  SubagentRpcRemoteError,
  SubagentRpcTimeoutError,
  SubagentRpcUnavailableError,
} from "./subagent-rpc-client.ts";
import { redactSubagentText } from "./subagent-control-projection.ts";
import { ABSENT_SUBAGENT_CAPABILITIES } from "./subagent-control-box.ts";
import type {
  SubagentControlAction,
  SubagentControlCapabilities,
  SubagentControlReceipt,
  SubagentCostSnapshot,
  SubagentStatusResult,
  SubagentStopReceipt,
} from "./types.ts";

export const SUBAGENT_CONTROL_COMMANDS = [
  "subagent_capabilities",
  "subagent_status",
  "subagent_steer",
  "subagent_interrupt",
  "subagent_stop",
  "subagent_cost",
] as const;

export type SubagentControlCommandName = (typeof SUBAGENT_CONTROL_COMMANDS)[number];

const COMMAND_SET = new Set<string>(SUBAGENT_CONTROL_COMMANDS);

export function isSubagentControlCommand(command: string): boolean {
  return COMMAND_SET.has(command);
}

/** 闭合的错误码。改这里要同步 `scripts/api-smoke.mjs`（30e–30j）的断言。 */
export const SUBAGENT_CONTROL_ERROR_CODES = {
  /** 501：pi-subagents 没装 / 没有 bridge / bridge 属于别的会话。 */
  unavailable: "SUBAGENT_UNAVAILABLE",
  /** 504：bridge 在，但这次调用超时。 */
  timeout: "SUBAGENT_RPC_TIMEOUT",
  /** 404：那个 run / child 不在当前会话里。 */
  runNotFound: "SUBAGENT_RUN_NOT_FOUND",
  /** 422：参数不合法（本层校验或上游 `invalid_params`）。 */
  invalidParams: "SUBAGENT_INVALID_PARAMS",
  /** 409：run 在，但当前状态不接受这个动作（已终结 / 不可 stop 的 paused run）。 */
  notControllable: "SUBAGENT_RUN_NOT_CONTROLLABLE",
  /** 501：能力广告里没有这个方法。 */
  capabilityMissing: "SUBAGENT_CAPABILITY_MISSING",
  /** 502：扩展明确回了业务失败（`execution_failed`），不是呼叫方的问题。 */
  executionFailed: "SUBAGENT_EXECUTION_FAILED",
} as const;

export type SubagentControlErrorCode =
  (typeof SUBAGENT_CONTROL_ERROR_CODES)[keyof typeof SUBAGENT_CONTROL_ERROR_CODES];

/**
 * 带 HTTP 状态的领域错误。路由层只做一次 `isSubagentControlError()` 判断，然后
 * `apiErrorResponse(error, { status, code, expose: true })`。
 *
 * `message` 已过 `redactSubagentText()`（剥绝对路径 + 2 KB 截断），所以可以 expose。
 */
export class SubagentControlError extends Error {
  readonly status: number;
  readonly code: SubagentControlErrorCode;
  /** 只有领域错误走这里；本类只承载领域错误。 */
  readonly expose = true;

  constructor(status: number, code: SubagentControlErrorCode, message: string) {
    super(redactSubagentText(message));
    this.name = "SubagentControlError";
    this.status = status;
    this.code = code;
  }
}

export function isSubagentControlError(error: unknown): error is SubagentControlError {
  return error instanceof SubagentControlError
    || (!!error && typeof error === "object"
      && (error as { name?: unknown }).name === "SubagentControlError"
      && typeof (error as { status?: unknown }).status === "number"
      && typeof (error as { code?: unknown }).code === "string");
}

// ── 校验 ──────────────────────────────────────────────────────────────────────

const MAX_ID_LENGTH = 200;
const MAX_CHILD_ID_LENGTH = 256;
const MAX_MESSAGE_LENGTH = 4_000;
const MAX_INDEX = 1_000_000;
export const STEER_MODES = ["steer", "follow_up", "auto"] as const;

function invalid(message: string): never {
  throw new SubagentControlError(422, SUBAGENT_CONTROL_ERROR_CODES.invalidParams, message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * 拒绝白名单之外的参数。`type` 是命令分发本身带的（`POST` body 的形状），
 * 不属于「多余参数」，单独放行。
 */
function assertNoExtraParams(
  command: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(command)) {
    if (key === "type") continue;
    if (!allowed.includes(key)) {
      // 键名来自请求体：截短，避免一个 10 KB 的键名变成 10 KB 的错误文案。
      const shown = key.length > 64 ? `${key.slice(0, 64)}…` : key;
      invalid(`${label} 不接受参数 "${shown}"`);
    }
  }
}

function requireId(value: unknown, label: string, maxLength = MAX_ID_LENGTH): string {
  if (typeof value !== "string") invalid(`${label} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) invalid(`${label} 不能为空`);
  if (/[\r\n]/.test(trimmed)) invalid(`${label} 不能包含换行`);
  if (trimmed.length > maxLength) invalid(`${label} 最多 ${maxLength} 个字符`);
  return trimmed;
}

function optionalIndex(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) invalid("index 必须是整数");
  if (value < 0 || value > MAX_INDEX) invalid(`index 必须在 0 到 ${MAX_INDEX} 之间`);
  return value;
}

/** `subagent_status`：`{ id?, index? }`，两者都可省略（= 不带目标的整体 status）。 */
export function parseSubagentStatusParams(
  command: Record<string, unknown>,
): { id?: string; index?: number } {
  assertNoExtraParams(command, ["id", "index"], "subagent_status");
  const index = optionalIndex(command.index);
  const id = command.id === undefined ? undefined : requireId(command.id, "id");
  return {
    ...(id !== undefined ? { id } : {}),
    ...(index !== undefined ? { index } : {}),
  };
}

/** `subagent_steer`：`{ id, message, index?, mode? }`。 */
export function parseSubagentSteerParams(command: Record<string, unknown>): {
  id: string;
  message: string;
  index?: number;
  mode?: (typeof STEER_MODES)[number];
} {
  assertNoExtraParams(command, ["id", "message", "index", "mode"], "subagent_steer");
  const id = requireId(command.id, "id");
  if (typeof command.message !== "string") invalid("message 必须是字符串");
  const message = command.message.trim();
  if (!message) invalid("message 不能为空");
  if (message.length > MAX_MESSAGE_LENGTH) invalid(`message 最多 ${MAX_MESSAGE_LENGTH} 个字符`);
  const index = optionalIndex(command.index);
  let mode: (typeof STEER_MODES)[number] | undefined;
  if (command.mode !== undefined) {
    if (typeof command.mode !== "string"
      || !(STEER_MODES as readonly string[]).includes(command.mode)) {
      invalid(`mode 只能是 ${STEER_MODES.join(" / ")}`);
    }
    mode = command.mode as (typeof STEER_MODES)[number];
  }
  return {
    id,
    message,
    ...(index !== undefined ? { index } : {}),
    ...(mode !== undefined ? { mode } : {}),
  };
}

/** `subagent_interrupt`：`{ id, index? }`。 */
export function parseSubagentInterruptParams(
  command: Record<string, unknown>,
): { id: string; index?: number } {
  assertNoExtraParams(command, ["id", "index"], "subagent_interrupt");
  const id = requireId(command.id, "id");
  const index = optionalIndex(command.index);
  return { id, ...(index !== undefined ? { index } : {}) };
}

/** `subagent_stop`：`{ id, childId?, index? }`。 */
export function parseSubagentStopParams(
  command: Record<string, unknown>,
): { id: string; childId?: string; index?: number } {
  assertNoExtraParams(command, ["id", "childId", "index"], "subagent_stop");
  const id = requireId(command.id, "id");
  const childId = command.childId === undefined
    ? undefined
    : requireId(command.childId, "childId", MAX_CHILD_ID_LENGTH);
  const index = optionalIndex(command.index);
  return {
    id,
    ...(childId !== undefined ? { childId } : {}),
    ...(index !== undefined ? { index } : {}),
  };
}

/** `subagent_cost` / `subagent_capabilities`：无参数（除 `type` 之外的一切都是 422）。 */
export function parseSubagentNoParams(
  command: Record<string, unknown>,
  label: string,
): Record<string, never> {
  assertNoExtraParams(command, [], label);
  return {};
}

// ── 能力门控 + 错误映射 ───────────────────────────────────────────────────────

/** box 的最小面（便于单测注入假实现并数 RPC 次数）。 */
export interface SubagentControlBoxLike {
  capabilities(): Promise<SubagentControlCapabilities>;
  status(target?: { id?: string; index?: number }): Promise<SubagentStatusResult>;
  steer(input: {
    id: string;
    message: string;
    index?: number;
    mode?: (typeof STEER_MODES)[number];
  }): Promise<SubagentControlReceipt>;
  interrupt(input: { id: string; index?: number }): Promise<SubagentControlReceipt>;
  stop(input: { id: string; childId?: string; index?: number }): Promise<SubagentStopReceipt>;
  cost(): Promise<SubagentCostSnapshot>;
}

/**
 * 能力门控。两种情况都是 501，但 `code` 不同：整个通道不可用 vs 这个方法没广告。
 * 调用方必须在**发 RPC 之前**用它，否则「没装」会变成一次 4 s 的挂起。
 */
export function requireSubagentAction(
  capabilities: SubagentControlCapabilities,
  action: SubagentControlAction,
): void {
  if (!capabilities.available) {
    throw new SubagentControlError(
      501,
      SUBAGENT_CONTROL_ERROR_CODES.unavailable,
      capabilities.reason === "stale-context"
        ? "子 agent 控制通道属于另一个会话（pi-subagents 的扩展上下文已过期），请重新打开会话"
        : "当前环境没有可用的子 agent 控制通道（未安装 pi-subagents，或扩展没有注册 RPC）",
    );
  }
  if (!capabilities.actions.includes(action)) {
    throw new SubagentControlError(
      501,
      SUBAGENT_CONTROL_ERROR_CODES.capabilityMissing,
      `已安装的 pi-subagents 没有广告 "${action}" 能力`,
    );
  }
}

/**
 * RPC 错误 → 闭合的 `{ status, code }`。
 *
 * 上游 `code` 是 `SubagentRpcErrorCode` 的闭合枚举
 * （`pi-subagents/src/extension/rpc.d.ts`）：`invalid_request | invalid_params |
 * unsupported_version | unsupported_method | no_active_session | execution_failed |
 * not_found | invalid_state`。未列出的码按 `execution_failed` 处理（502），
 * 而不是猜一个 4xx —— 呼叫方没做错，是上游组件失败。
 */
function mapRpcError(error: unknown, label: string): SubagentControlError | null {
  if (error instanceof SubagentControlError) return error;
  if (error instanceof SubagentRpcTimeoutError) {
    return new SubagentControlError(
      504,
      SUBAGENT_CONTROL_ERROR_CODES.timeout,
      `${label}：pi-subagents 在 ${error.timeoutMs}ms 内没有应答`,
    );
  }
  if (error instanceof SubagentRpcUnavailableError) {
    return new SubagentControlError(
      501,
      SUBAGENT_CONTROL_ERROR_CODES.unavailable,
      `${label}：子 agent 控制通道不可用（${error.reason}）`,
    );
  }
  if (error instanceof SubagentRpcRemoteError) {
    const message = error.message || `pi-subagents 返回 ${error.code}`;
    switch (error.code) {
      case "invalid_request":
      case "invalid_params":
      case "unsupported_version":
      case "unsupported_method":
        return new SubagentControlError(422, SUBAGENT_CONTROL_ERROR_CODES.invalidParams, message);
      case "not_found":
        return new SubagentControlError(404, SUBAGENT_CONTROL_ERROR_CODES.runNotFound, message);
      case "invalid_state":
        return new SubagentControlError(409, SUBAGENT_CONTROL_ERROR_CODES.notControllable, message);
      case "no_active_session":
        return new SubagentControlError(501, SUBAGENT_CONTROL_ERROR_CODES.unavailable, message);
      case "execution_failed":
      default:
        return new SubagentControlError(
          502,
          SUBAGENT_CONTROL_ERROR_CODES.executionFailed,
          message,
        );
    }
  }
  return null;
}

async function withMappedErrors<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const mapped = mapRpcError(error, label);
    if (mapped) throw mapped;
    throw error;
  }
}

/**
 * 命令分发入口。
 *
 * `box === null`（还没接线 / 已 dispose）与「不可用」同表现：`subagent_capabilities`
 * 回 `available: false`，其余 501。
 *
 * 每个 case 都是「先 parse、后 run」：`parse` 抛 422 时 `run` 根本不会被调用，
 * 所以校验失败**一定**零 RPC（单测据此断言）。
 */
export async function runSubagentControlCommand(
  box: SubagentControlBoxLike | null,
  command: Record<string, unknown>,
): Promise<unknown> {
  const type = command.type;
  if (typeof type !== "string" || !isSubagentControlCommand(type)) {
    throw new Error(`Unsupported subagent control command: ${String(type)}`);
  }
  const record = asRecord(command);
  if (!record) invalid("命令体必须是对象");

  const gateThenRun = async <T>(
    action: SubagentControlAction,
    label: string,
    run: () => Promise<T>,
  ): Promise<T> => {
    // `box === null` 走同一道门：能力快照是「一切都不可用」，于是 501 且不发 RPC。
    const capabilities = box
      ? await box.capabilities()
      : ABSENT_SUBAGENT_CAPABILITIES;
    requireSubagentAction(capabilities, action);
    return withMappedErrors(label, run);
  };

  switch (type) {
    case "subagent_capabilities": {
      parseSubagentNoParams(record, "subagent_capabilities");
      // 不可用也是 200：这是「问能不能用」，不是「要求它做」。
      return box ? box.capabilities() : ABSENT_SUBAGENT_CAPABILITIES;
    }
    case "subagent_status": {
      const target = parseSubagentStatusParams(record);
      return gateThenRun("status", "subagent_status", () => box!.status(target));
    }
    case "subagent_steer": {
      const params = parseSubagentSteerParams(record);
      return gateThenRun("steer", "subagent_steer", () => box!.steer(params));
    }
    case "subagent_interrupt": {
      const params = parseSubagentInterruptParams(record);
      return gateThenRun("interrupt", "subagent_interrupt", () => box!.interrupt(params));
    }
    case "subagent_stop": {
      const params = parseSubagentStopParams(record);
      return gateThenRun("stop", "subagent_stop", () => box!.stop(params));
    }
    case "subagent_cost":
    default: {
      parseSubagentNoParams(record, "subagent_cost");
      return gateThenRun("cost", "subagent_cost", () => box!.cost());
    }
  }
}
