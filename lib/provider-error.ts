/**
 * Provider failure classification — pure, no SDK imports.
 *
 * pi's providers format an HTTP failure as a *diagnostic* string
 * (`${status}: ${body}`, see `pi-ai/dist/utils/error-body.js`), and the SDK
 * re-emits it as `auto_retry_start.errorMessage` / `auto_retry_end.finalError`.
 * Annovibe used to paste that string straight into the composer:
 *
 *     Retrying (3/3)… — 503: {"message":"Service is too busy...","type":"service_unavailable_error"}
 *
 * Truncating it would throw away the only useful signal (`503`, "too busy"), so
 * the fix is classification, not shortening: every user-visible string here is a
 * closed template, and the raw bytes are demoted to `detail` behind a collapsed
 * affordance.
 *
 * **Policy boundary — read this before changing the table.** The SDK owns retry
 * policy (`pi-ai/dist/utils/retry.js` `isRetryableAssistantError()` gates
 * `agent-session.js`'s retry loop), so `retryable` below is a *rendering hint*
 * only: it decides whether the UI says "retrying" or "stopped". Never use it to
 * add a client-side retry loop — two policy tables would drift apart and the UI
 * would promise retries the agent never schedules.
 *
 * Dependency-free so `npm test` can import it directly.
 */

import { humanizeProviderError, statusFromProviderError } from "./provider-error-message.ts";

export type ProviderErrorKind =
  | "cancelled-retry"
  | "aborted"
  | "context-overflow"
  | "quota"
  | "auth"
  | "rate-limited"
  | "overloaded"
  | "service-unavailable"
  | "server-error"
  | "network"
  | "unknown";

export interface ProviderErrorInfo {
  kind: ProviderErrorKind;
  /** Rendering hint only — see the policy boundary above. */
  retryable: boolean;
  /** One-line, closed template. Safe to show as-is. */
  message: string;
  /** What the operator can do about it. */
  actionHint?: string;
  /** Raw payload with the `status:` prefix stripped and JSON reduced; capped. */
  detail?: string;
}

interface Rule {
  kind: ProviderErrorKind;
  retryable: boolean;
  message: string;
  actionHint?: string;
  pattern: RegExp;
}

/**
 * Ordered: the first match wins, so keep the specific patterns above the broad
 * ones (a 503 body says "too busy" *and* matches the generic 5xx pattern).
 */
const RULES: Rule[] = [
  {
    kind: "cancelled-retry",
    retryable: false,
    message: "Retry cancelled",
    pattern: /retry cancelled/i,
  },
  {
    kind: "aborted",
    retryable: false,
    message: "The request was interrupted",
    pattern: /\babort(ed|error)?\b|request was cancelled|operation was cancelled/i,
  },
  {
    kind: "context-overflow",
    retryable: false,
    message: "The conversation exceeds this model's context window",
    actionHint: "Compact the session, or start a new one",
    pattern: /context[\s_-]*(length|window|overflow)|prompt is too long|maximum context|too many tokens|input is too long/i,
  },
  {
    kind: "quota",
    retryable: false,
    message: "The account is out of quota or has a billing problem",
    actionHint: "Check the plan or billing, then switch model if needed",
    pattern: /insufficient_quota|quota exceeded|exceeded your current quota|billing|out of budget|usage limit|credit balance/i,
  },
  {
    kind: "auth",
    retryable: false,
    message: "The provider rejected the credentials",
    actionHint: "Reconfigure the API key or sign in again",
    pattern: /\b(401|403)\b|invalid[\s_-]?api[\s_-]?key|unauthorized|forbidden|authentication[\s_-]error|permission[\s_-]denied|invalid token/i,
  },
  {
    kind: "rate-limited",
    retryable: true,
    message: "The provider is rate-limiting requests",
    actionHint: "Retrying automatically",
    pattern: /\b429\b|rate[\s_-]?limit|too many requests/i,
  },
  {
    kind: "overloaded",
    retryable: true,
    message: "The model service is overloaded",
    actionHint: "Retrying automatically",
    pattern: /\b529\b|overloaded|at capacity|high demand|service is too busy/i,
  },
  {
    kind: "service-unavailable",
    retryable: true,
    message: "The model service is temporarily unavailable",
    actionHint: "Retrying automatically — switch model if this persists",
    pattern: /\b503\b|service[\s_-]*(is\s*)?unavailable|server[\s_-]?busy|temporarily unavailable/i,
  },
  {
    kind: "server-error",
    retryable: true,
    message: "The upstream service returned an error",
    actionHint: "Retrying automatically",
    pattern: /\b(500|502|504|520|522|524)\b|internal[\s_-]?(server[\s_-]?)?error|bad gateway|gateway time-?out|upstream/i,
  },
  {
    kind: "network",
    retryable: true,
    message: "The connection to the provider was interrupted",
    actionHint: "Retrying automatically",
    pattern: /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|fetch failed|network|connection (reset|closed|refused)|stream was interrupted|other side closed/i,
  },
];

/**
 * An explicit HTTP status is stronger evidence than the prose in the body: a 503
 * body can literally say "service is too busy" while the status (and the
 * `service_unavailable_error` type) is what the provider actually means. Statuses
 * that need body context (400 / 422 context-overflow, 402 quota) are deliberately
 * absent so the prose rules can decide.
 */
const STATUS_KIND: Record<number, ProviderErrorKind> = {
  401: "auth",
  403: "auth",
  429: "rate-limited",
  500: "server-error",
  502: "server-error",
  503: "service-unavailable",
  504: "server-error",
  520: "server-error",
  522: "server-error",
  524: "server-error",
  529: "overloaded",
};

const RULE_BY_KIND = new Map(RULES.map((rule) => [rule.kind, rule]));

/**
 * Body evidence that outranks the HTTP status.
 *
 * An account that ran out of quota also answers 429, and a too-long prompt also
 * answers 400: mapping those by status alone would report "rate limited, retrying
 * automatically" for a condition that will never succeed. These two kinds are
 * check-before-status; everything else trusts the status first.
 */
const PRE_STATUS_KINDS: ProviderErrorKind[] = ["quota", "context-overflow"];

const PRE_STATUS_RULES: Rule[] = PRE_STATUS_KINDS
  .map((kind) => RULE_BY_KIND.get(kind))
  .filter((rule): rule is Rule => !!rule);

function toInfo(rule: Rule, detail: string): ProviderErrorInfo {
  return {
    kind: rule.kind,
    retryable: rule.retryable,
    message: rule.message,
    ...(rule.actionHint ? { actionHint: rule.actionHint } : {}),
    ...(detail ? { detail } : {}),
  };
}

/**
 * Classify one provider failure string. Never throws; `unknown` still returns a
 * readable, sanitized message (an HTTP error from our own API must stay legible).
 */
export function classifyProviderError(raw: unknown): ProviderErrorInfo {
  const text = typeof raw === "string"
    ? raw.trim()
    : raw instanceof Error
      ? (raw.message || raw.name).trim()
      : "";
  const detail = humanizeProviderError(text);
  if (!text) {
    return { kind: "unknown", retryable: false, message: "The model request failed" };
  }

  for (const rule of PRE_STATUS_RULES) {
    if (rule.pattern.test(text)) return toInfo(rule, detail);
  }

  const status = statusFromProviderError(text);
  if (status !== null) {
    const rule = RULE_BY_KIND.get(STATUS_KIND[status]);
    if (rule) return toInfo(rule, detail);
  }

  for (const rule of RULES) {
    if (!rule.pattern.test(text)) continue;
    return toInfo(rule, detail);
  }
  // Unrecognized: keep the operator's own text (sanitized) instead of flattening
  // it into a template — that is how "Session is running in another tab" style
  // errors stay readable.
  const cleaned = humanizeProviderError(text);
  return {
    kind: "unknown",
    retryable: false,
    message: cleaned || "The model request failed",
    ...(cleaned && cleaned !== text ? { detail } : {}),
  };
}

/** `Retrying (2/3)… — The model service is temporarily unavailable` */
export function providerRetryLabel(
  info: ProviderErrorInfo,
  attempt: number,
  maxAttempts: number,
): string {
  const counter = Number.isFinite(attempt) && Number.isFinite(maxAttempts) && maxAttempts > 0
    ? ` (${attempt}/${maxAttempts})`
    : "";
  return `Retrying${counter}… — ${info.message}`;
}
