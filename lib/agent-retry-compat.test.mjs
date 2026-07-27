import assert from "node:assert/strict";
import test from "node:test";

const {
  installStreamReadErrorRetryCompat,
  isRetryableStreamReadError,
} = await import("./agent-retry-compat.ts");

test("recognizes stream read transport errors", () => {
  for (const errorMessage of ["stream_read_error", "stream read error", "STREAM-READ-ERROR"]) {
    assert.equal(isRetryableStreamReadError({ stopReason: "error", errorMessage }), true);
  }
});

test("does not classify successful or unrelated responses", () => {
  assert.equal(isRetryableStreamReadError({ stopReason: "stop", errorMessage: "stream_read_error" }), false);
  assert.equal(isRetryableStreamReadError({ stopReason: "error", errorMessage: "invalid_request_error" }), false);
});

test("extends and preserves pi's existing retry classifier", () => {
  let originalCalls = 0;
  const session = {
    _isRetryableError(message) {
      originalCalls += 1;
      return message?.errorMessage === "existing retryable error";
    },
  };

  assert.equal(installStreamReadErrorRetryCompat(session), true);
  assert.equal(session._isRetryableError({ stopReason: "error", errorMessage: "stream_read_error" }), true);
  assert.equal(originalCalls, 0);
  assert.equal(session._isRetryableError({ stopReason: "error", errorMessage: "existing retryable error" }), true);
  assert.equal(originalCalls, 1);

  assert.equal(installStreamReadErrorRetryCompat(session), true);
  assert.equal(session._isRetryableError({ stopReason: "error", errorMessage: "unrelated" }), false);
  assert.equal(originalCalls, 2);
});
