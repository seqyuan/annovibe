/**
 * `/api/models-config/test` 失败分类 —— 纯函数，`npm test` 直接加载。
 *
 * 为什么存在：`publicModelTestError()` 曾把除 Responses 错配外的一切失败折叠成
 * 同一句 "Model test failed"——401（key 错）、404（Model ID 错）、连接拒绝
 * （baseUrl 错）、429（限流）在 UI 上无法区分，用户不知道下一步该做什么。
 * 这里把运行时错误表（`lib/provider-error.ts`）的哲学补到 test 路径：
 * 闭合模板 + 行动提示，**原文永不回传**（undici 的非法 header 异常会把 header
 * 值拼进 message，而 header 值可能是凭据——test 路由 catch 分支的既有裁定）。
 *
 * 与 `classifyProviderError()` 的边界：两张表服务不同 surface。test 是一次性
 * 探测，无重试语义（`retryable` 字段刻意不存在）；provider-error 的 `unknown`
 * 保留清洗过的原文，与本模块「绝不下发原文」的裁定相反，所以**不复用它的本体**，
 * 只复用 `statusFromProviderError()` 这个解析 helper。
 *
 * 判定顺序（与 provider-error.ts 同构，被测试钉住）：
 *   pre-status（protocol-mismatch / quota / no-credentials）→ status 映射
 *   → 消息模式兜底 → unknown。
 * pre-status 的存在理由（provider-error.ts `PRE_STATUS_KINDS` 的实测坑）：
 * 配额耗尽的账户也回 429——只看状态会把「永远不会成功」说成「稍后重试」。
 */

import { statusFromProviderError } from "./provider-error-message.ts";
import { classifyModelsRuntimeError } from "./models-config-diagnostic.ts";

export type ModelTestErrorCode =
  | "config-invalid"
  | "no-credentials"
  | "quota"
  | "protocol-mismatch"
  | "auth"
  | "model-not-found"
  | "endpoint-unreachable"
  | "rate-limited"
  | "server-error"
  | "timeout"
  | "unknown";

export interface ModelTestErrorInfo {
  code: ModelTestErrorCode;
  /** 闭合模板，可直接渲染；绝不含原始错误串。 */
  message: string;
  /** 用户下一步该做什么（可选）。 */
  actionHint?: string;
}

const TEMPLATES: Record<ModelTestErrorCode, { message: string; actionHint?: string }> = {
  "config-invalid": {
    // message 由 classifyModelTestLoadError 用 diagnostic 的闭合句覆盖。
    message: "models.json 读不出来或不合法，整份配置未生效；请修正文件后重试",
  },
  "no-credentials": {
    message: "No API key is configured for this provider",
    actionHint: "Enter an API key, or configure credential headers",
  },
  quota: {
    message: "The account is out of quota or has a billing problem",
    actionHint: "Check the plan or billing — retrying will not help",
  },
  "protocol-mismatch": {
    message:
      "Stream ended without finish_reason. This usually means the model is configured as openai-completions, but the upstream returns OpenAI Responses API events. Set the provider API or this model's API override to openai-responses.",
  },
  auth: {
    message: "The provider rejected the credentials",
    actionHint: "Check the API key (invalid or expired), then test again",
  },
  "model-not-found": {
    message: "The provider does not know this model",
    actionHint: "Check the Model ID and the Base URL path (a missing /v1 also answers 404)",
  },
  "endpoint-unreachable": {
    message: "The provider endpoint could not be reached",
    actionHint: "Check the Base URL, network proxy and TLS certificates",
  },
  "rate-limited": {
    message: "The provider is rate-limiting requests",
    actionHint: "Wait a moment, then test again",
  },
  "server-error": {
    message: "The provider returned a server error",
    actionHint: "The endpoint is temporarily unavailable — try again later",
  },
  timeout: {
    message: "The test request timed out",
    actionHint: "Check the network or the endpoint's load, then test again",
  },
  unknown: {
    message: "Model test failed",
    actionHint: "Check the server log for details (ANNOVIBE_VERBOSE_ERRORS=1 adds a detail field)",
  },
};

/** 按 code 取闭合模板（路由的自产错误分支也用它，保证同一 code 同一句话）。 */
export function modelTestErrorInfo(code: ModelTestErrorCode): ModelTestErrorInfo {
  const t = TEMPLATES[code];
  return { code, message: t.message, ...(t.actionHint ? { actionHint: t.actionHint } : {}) };
}

/** pre-status：body 证据优先于 HTTP 状态（顺序即优先级）。 */
const PRE_STATUS_RULES: Array<{ code: ModelTestErrorCode; pattern: RegExp }> = [
  // 唯一有实测样本的协议错配判据；「400 + responses 事件特征」无样本，不做。
  { code: "protocol-mismatch", pattern: /Stream ended without finish_reason/i },
  // 判据照抄 provider-error.ts 的 quota 规则（那边是实测沉淀）。
  {
    code: "quota",
    pattern: /insufficient_quota|quota exceeded|exceeded your current quota|billing|out of budget|usage limit|credit balance/i,
  },
  // SDK 对无凭据 provider 会同步抛 `No API key for provider: …`（走 catch 分支）。
  { code: "no-credentials", pattern: /No API key (found|for provider)/i },
];

const STATUS_CODE: Record<number, ModelTestErrorCode> = {
  401: "auth",
  403: "auth",
  404: "model-not-found",
  408: "timeout",
  429: "rate-limited",
  500: "server-error",
  502: "server-error",
  503: "server-error",
  504: "server-error",
  520: "server-error",
  522: "server-error",
  524: "server-error",
  529: "server-error",
};

/** 消息模式兜底（无状态或状态不在表里时）。顺序即优先级。 */
const MESSAGE_RULES: Array<{ code: ModelTestErrorCode; pattern: RegExp }> = [
  { code: "auth", pattern: /\b(401|403)\b|invalid[\s_-]?api[\s_-]?key|incorrect[\s_-]?api[\s_-]?key|unauthorized|forbidden|authentication[\s_-]error|invalid token/i },
  { code: "model-not-found", pattern: /\b404\b|model.*not.*(found|exist)|unknown model|no such model/i },
  { code: "timeout", pattern: /\babort(ed)?\b|test timed out|timed?[\s_-]?out/i },
  { code: "rate-limited", pattern: /\b429\b|rate[\s_-]?limit|too many requests/i },
  {
    code: "endpoint-unreachable",
    pattern: /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|certificate|getaddrinfo/i,
  },
];

/**
 * 分类一次探测失败。`raw` 是 SDK / fetch 的原始错误串（可能含凭据回声），
 * `status` 是 `onResponse` 采到的 HTTP 状态（error 响应也会回调，pi-ai 三个
 * API 实现的 `onErrorResponse` 均已实测）。永不 throw。
 */
export function classifyModelTestError(raw: string, status?: number): ModelTestErrorInfo {
  for (const rule of PRE_STATUS_RULES) {
    if (rule.pattern.test(raw)) return modelTestErrorInfo(rule.code);
  }
  const effectiveStatus = status ?? statusFromProviderError(raw) ?? undefined;
  if (effectiveStatus !== undefined && STATUS_CODE[effectiveStatus]) {
    return modelTestErrorInfo(STATUS_CODE[effectiveStatus]);
  }
  for (const rule of MESSAGE_RULES) {
    if (rule.pattern.test(raw)) return modelTestErrorInfo(rule.code);
  }
  return modelTestErrorInfo("unknown");
}

/**
 * `ModelRuntime.getError()`（loadError 分支）的分类——**不**喂给 probe 分类器：
 * pi 的 `Invalid models.json schema: …apiKey…` 会被 `invalid.*key` 误判成 auth。
 * 也不一律 config-invalid：`getError()` 可能带**瞬态** `Availability refresh:`
 * 尾巴（网络 / OAuth 刷新），复用 `models-config-diagnostic` 的既有判据切分——
 * 把网络瞬态说成「配置文件不合法」会把用户引向错误动作（借鉴方案 v2 复审修正 A）。
 */
export function classifyModelTestLoadError(raw: string): ModelTestErrorInfo {
  const verdict = classifyModelsRuntimeError(raw);
  // null = 切掉 availability 尾巴后什么都不剩 → 纯瞬态。
  if (verdict === null) return modelTestErrorInfo("endpoint-unreachable");
  return { code: "config-invalid", message: verdict };
}
