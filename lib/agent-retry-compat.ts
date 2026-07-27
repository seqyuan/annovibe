const STREAM_READ_ERROR_PATTERN = /\bstream(?:[_\s-]+)read(?:[_\s-]+)error\b/i;

type RetryClassifierHost = {
  _isRetryableError?: (message: unknown) => boolean;
};

type AssistantErrorLike = {
  stopReason?: unknown;
  errorMessage?: unknown;
};

const patchedHosts = new WeakSet<object>();

export function isRetryableStreamReadError(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const assistant = message as AssistantErrorLike;
  return assistant.stopReason === "error"
    && typeof assistant.errorMessage === "string"
    && STREAM_READ_ERROR_PATTERN.test(assistant.errorMessage);
}

/**
 * Extends pi's retry classifier until the upstream package recognizes gateway
 * stream_read_error responses itself. The existing retry budget and backoff
 * remain authoritative.
 */
export function installStreamReadErrorRetryCompat(session: object): boolean {
  if (patchedHosts.has(session)) return true;

  const host = session as RetryClassifierHost;
  const originalClassifier = host._isRetryableError;
  if (typeof originalClassifier !== "function") return false;

  host._isRetryableError = function retryClassifierWithStreamReadError(message: unknown): boolean {
    return isRetryableStreamReadError(message) || originalClassifier.call(this, message);
  };
  patchedHosts.add(session);
  return true;
}
