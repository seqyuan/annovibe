/**
 * Error-message policy for API responses.
 *
 * Route handlers used to return `String(error)` for every failure, which leaks
 * absolute paths, module names and fs error codes to the client. `5xx` is now
 * always a generic message (the detail goes to the server log), while domain
 * errors that the user genuinely needs (R kernel failed to start, npm exited
 * non-zero) opt in with `expose: true`.
 *
 * Dependency-free so `npm test` can import it directly.
 */

export type ApiErrorMessageOptions = {
  status: number;
  /** Return the original message instead of a generic one. */
  expose?: boolean;
  /** Append the original message in a separate `detail` field (debugging aid). */
  verbose?: boolean;
};

const FALLBACK_BY_STATUS: Record<number, string> = {
  400: "Request could not be processed",
  401: "Authentication required",
  403: "Request was rejected",
  404: "Not found",
  405: "Method not allowed",
  409: "Request conflicts with the current state",
  413: "Payload too large",
  415: "Unsupported media type",
  422: "Request could not be processed",
  429: "Too many requests",
};

export function errorDetail(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

export function resolveApiErrorMessage(
  error: unknown,
  options: ApiErrorMessageOptions,
): { error: string; detail?: string } {
  const detail = errorDetail(error);
  const generic = FALLBACK_BY_STATUS[options.status]
    ?? (options.status >= 500 ? "Internal server error" : "Request failed");

  const message = options.expose ? detail : generic;
  if (options.verbose && detail && detail !== message) {
    return { error: message, detail };
  }
  return { error: message };
}

export const MODEL_TEST_FAILED = "Model test failed";

export const MODEL_TEST_RESPONSES_API_MISMATCH =
  "Stream ended without finish_reason. This usually means the model is configured as openai-completions, but the upstream returns OpenAI Responses API events. Set the provider API or this model's API override to openai-responses.";

export function publicModelTestError(raw: string): string {
  if (raw.includes("Stream ended without finish_reason")) return MODEL_TEST_RESPONSES_API_MISMATCH;
  return MODEL_TEST_FAILED;
}

export function debugModelFailure(kind: "runtime" | "compat"): string {
  if (kind === "compat") return "Model catalog fallback could not be loaded";
  return "Model catalog could not be loaded";
}

export function appProxyUnavailableMessage(): string {
  return "The app is not reachable yet.";
}
