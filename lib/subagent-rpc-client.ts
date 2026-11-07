/**
 * pi-subagents 进程内 RPC 的**纯传输层**（协议常量 + 一问一答的结算纪律）。
 *
 * pi-subagents 0.84.0 在扩展里注册一个 bridge（`src/extension/rpc.js:700`
 * `registerSubagentRpcBridge`），用法见 `pi-subagents/docs/extension-api.md:96`
 * 「In-process event-bus RPC」：
 *
 * ```
 * 宿主 --emit--> subagents:rpc:v1:request  { version:1, requestId, method, params }
 * 扩展 --emit--> subagents:rpc:v1:reply:<requestId>
 *                { version:1, requestId, method?, success:true,  data }
 *              | { version:1, requestId, method?, success:false, error:{ code, message } }
 * 扩展 --emit--> subagents:rpc:v1:ready    (ping 的 data，session_start 后才有)
 * ```
 *
 * 这个文件只做「发一个请求、拿到第一条合法应答」这一件事，不做能力推断、
 * 不做参数校验、不碰 SSE —— 那些属于 `lib/subagent-control-box.ts`（P1-2）。
 *
 * 结算纪律（每一条都有对应单测，改这里先看 `subagent-rpc-client.test.mjs`）：
 * - 一条请求一个随机 `requestId`，channel 就是 `reply:<requestId>` —— 串线因此依赖
 *   两件事：**`randomUUID()` 的唯一性** 加上 **在飞 id 集合的显式检查**（同一个
 *   id 第二次出现立刻 reject，而不是挂第二个监听去抢第一条应答）。只有前者的
 *   话，测试注入点 / 未来的计数器实现会让「一条应答结算两条请求」真的发生；
 * - **首条合法应答即结算并退订**：重复应答（同一 bus 上有两个 bridge 时真的会发生，
 *   实测 1 个请求 2 条应答）只会被第一条兑现，后面的连 handler 都不在了；
 * - `version !== 1` 或 `requestId` 不匹配的应答视为**畸形**，不结算、继续等 ——
 *   宁可超时也不要拿一个来路不明的 payload 当结果；
 * - `success:false` → reject 一个带 `code` 的 `SubagentRpcRemoteError`；
 * - `dispose()` 之后：in-flight 立刻 reject 为 `Unavailable`，后续 `request()`
 *   也立刻 reject（不留一个永远 pending 的 promise）。
 *
 * 依赖纪律：除 `node:crypto` 的 `randomUUID()` 外**零值导入**（也不 import SDK），
 * 所以 `npm test` 能直接加载本文件。
 */

import { randomUUID } from "node:crypto";

export const SUBAGENT_RPC_VERSION = 1;
export const SUBAGENT_RPC_READY_EVENT = "subagents:rpc:v1:ready";
export const SUBAGENT_RPC_REQUEST_EVENT = "subagents:rpc:v1:request";
export const SUBAGENT_RPC_REPLY_PREFIX = "subagents:rpc:v1:reply:";

/** 宿主能拿到的最小事件总线面（pi 的 `EventBus` 结构上满足它）。 */
export interface SubagentEventBus {
  on(channel: string, handler: (data: unknown) => void): () => void;
  emit(channel: string, data: unknown): void;
}

export type SubagentRpcReply<T = unknown> =
  | { version: 1; requestId: string; method?: string; success: true; data: T }
  | {
      version: 1;
      requestId: string;
      method?: string;
      success: false;
      error: { code: string; message: string };
    };

/**
 * 默认超时。按方法给出更细的预算（ping 1.5 s / status 4 s / cost 6 s /
 * steer·stop 15 s）是调用方的事 —— 传输层给一个兜底值就够了。
 */
export const DEFAULT_SUBAGENT_RPC_TIMEOUT_MS = 4_000;
/** 上限：再长的预算说明这条链路本身不健康，不该无限挂起。 */
export const MAX_SUBAGENT_RPC_TIMEOUT_MS = 120_000;

/** 延长了但没有应答（扩展没注册 bridge / 版本不是 v1 / bridge 忙到超时）。 */
export class SubagentRpcTimeoutError extends Error {
  readonly method: string;
  readonly timeoutMs: number;

  constructor(method: string, timeoutMs: number) {
    super(`subagent RPC "${method}" 在 ${timeoutMs}ms 内没有合法应答`);
    this.name = "SubagentRpcTimeoutError";
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * `requestId` 撞车：同一个 id 第二次进 `request()`。生产路径上 `randomUUID()` 不会
 * 产生这种输入，所以这是**调用方/注入点坏了**的信号 —— 立刻 reject，既不覆盖旧
 * 请求的 cancel，也不让两条 promise 抢同一条应答（审计 R4-F8）。
 *
 * 故意**不**继承任何"通道不可用"类错误：它不该把能力降级成 501，也不该被
 * 当成网络故障重试。
 */
export class SubagentRpcDuplicateRequestIdError extends Error {
  readonly requestId: string;

  constructor(requestId: string) {
    super(`subagent RPC requestId 重复（${requestId}）：拒绝挂第二个监听去抢同一条应答`);
    this.name = "SubagentRpcDuplicateRequestIdError";
    this.requestId = requestId;
  }
}

/** 通道不可用：客户端已 dispose、或注入的 bus 在 emit 时抛错。 */
export class SubagentRpcUnavailableError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "SubagentRpcUnavailableError";
    this.reason = reason;
  }
}

/** 扩展明确回的 `success:false`；`code` 是扩展的闭合枚举（不含自由文本）。 */
export class SubagentRpcRemoteError extends Error {
  readonly method: string;
  readonly code: string;

  constructor(method: string, code: string, message: string) {
    super(message);
    this.name = "SubagentRpcRemoteError";
    this.method = method;
    this.code = code;
  }
}

export interface SubagentRpcRequestOptions {
  timeoutMs?: number;
}

export interface SubagentRpcClient {
  request<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    options?: SubagentRpcRequestOptions,
  ): Promise<T>;
  dispose(reason?: string): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeTimeout(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_SUBAGENT_RPC_TIMEOUT_MS;
  }
  return Math.min(Math.floor(value), MAX_SUBAGENT_RPC_TIMEOUT_MS);
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  return "unknown error";
}

/**
 * 建一个绑定在某条 bus 上的客户端。
 *
 * `makeRequestId` 是测试注入点；生产路径用 `randomUUID()`。**不要**换成计数器：
 * 两个进程/hot-reload 前后共用一个 bus 时计数器会撞车。
 */
export function createSubagentRpcClient(input: {
  bus: SubagentEventBus;
  makeRequestId?: () => string;
}): SubagentRpcClient {
  const { bus } = input;
  const makeRequestId = input.makeRequestId ?? (() => randomUUID());
  /** 供 dispose() 一次性断掉所有 in-flight 请求。 */
  const pending = new Set<(reason: string) => void>();
  /**
   * 在飞 id。`pending` 只存 cancel，按 id 查不到东西；这一份让「同一个 id 第二次
   * `request()`」变成一个立刻失败的调用，而不是一个永远等不到的 promise。
   */
  const inFlightIds = new Set<string>();
  let disposedReason: string | null = null;

  return {
    request<T = unknown>(
      method: string,
      params: Record<string, unknown>,
      options?: SubagentRpcRequestOptions,
    ): Promise<T> {
      if (disposedReason !== null) {
        return Promise.reject(new SubagentRpcUnavailableError(disposedReason));
      }

      const timeoutMs = normalizeTimeout(options?.timeoutMs);
      const requestId = makeRequestId();
      if (inFlightIds.has(requestId)) {
        // 显式检查，不覆盖旧的 cancel：旧请求仍然自己结算（应答或超时）。
        return Promise.reject(new SubagentRpcDuplicateRequestIdError(requestId));
      }
      inFlightIds.add(requestId);
      const channel = SUBAGENT_RPC_REPLY_PREFIX + requestId;

      return new Promise<T>((resolve, reject) => {
        let settled = false;
        let unsubscribe: (() => void) | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;

        /** 唯一的结算点：先清定时器 + 先退订，再兑现 promise。 */
        const settle = (finish: () => void): void => {
          if (settled) return;
          settled = true;
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (unsubscribe !== null) {
            const off = unsubscribe;
            unsubscribe = null;
            off();
          }
          pending.delete(cancel);
          inFlightIds.delete(requestId);
          finish();
        };

        const cancel = (reason: string): void => {
          settle(() => reject(new SubagentRpcUnavailableError(reason)));
        };

        unsubscribe = bus.on(channel, (raw) => {
          // 畸形应答（别的协议版本 / 不是发给我们的 / 没有 success）不结算：
          // 继续等一条合法的，等不到就超时 —— 不猜。
          if (!isRecord(raw)) return;
          if (raw.version !== SUBAGENT_RPC_VERSION) return;
          if (raw.requestId !== requestId) return;
          if (raw.success === true) {
            settle(() => resolve(raw.data as T));
            return;
          }
          if (raw.success !== false) return;
          const error = isRecord(raw.error) ? raw.error : null;
          const code = typeof error?.code === "string" ? error.code : "";
          if (!code) return;
          const message = typeof error?.message === "string" && error.message
            ? error.message
            : `subagent RPC "${method}" 失败（${code}）`;
          settle(() => reject(new SubagentRpcRemoteError(method, code, message)));
        });

        timer = setTimeout(() => {
          settle(() => reject(new SubagentRpcTimeoutError(method, timeoutMs)));
        }, timeoutMs);
        pending.add(cancel);

        try {
          bus.emit(SUBAGENT_RPC_REQUEST_EVENT, {
            version: SUBAGENT_RPC_VERSION,
            requestId,
            method,
            params,
          });
        } catch (error) {
          // bus 坏了：别留一个挂到超时的 promise，也别留订阅。
          settle(() => reject(
            new SubagentRpcUnavailableError(`事件总线 emit 失败：${describeError(error)}`),
          ));
        }
      });
    },

    dispose(reason = "subagent RPC 客户端已释放"): void {
      if (disposedReason !== null) return;
      disposedReason = reason;
      for (const cancel of [...pending]) cancel(reason);
      pending.clear();
      inFlightIds.clear();
    },
  };
}
