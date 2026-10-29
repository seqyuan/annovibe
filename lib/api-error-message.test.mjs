import assert from "node:assert/strict";
import test from "node:test";

const {
  resolveApiErrorMessage,
  errorDetail,
  publicModelTestError,
  MODEL_TEST_FAILED,
  MODEL_TEST_RESPONSES_API_MISMATCH,
  debugModelFailure,
  appProxyUnavailableMessage,
} = await import("./api-error-message.ts");

test("5xx never exposes the raw message", () => {
  const error = new Error("ENOENT: no such file or directory, open '/Users/me/.pi/agent/models.json'");
  assert.deepEqual(resolveApiErrorMessage(error, { status: 500 }), { error: "Internal server error" });
  assert.deepEqual(resolveApiErrorMessage(error, { status: 502 }), { error: "Internal server error" });
});

test("4xx uses a status-specific generic message", () => {
  const error = new Error("EACCES: permission denied, open '/etc/passwd'");
  assert.deepEqual(resolveApiErrorMessage(error, { status: 403 }), { error: "Request was rejected" });
  assert.deepEqual(resolveApiErrorMessage(error, { status: 404 }), { error: "Not found" });
  assert.deepEqual(resolveApiErrorMessage(error, { status: 409 }), { error: "Request conflicts with the current state" });
  assert.deepEqual(resolveApiErrorMessage(error, { status: 418 }), { error: "Request failed" });
});

test("expose:true keeps domain messages (kernel/npm failures)", () => {
  const error = new Error("Rscript not found on PATH");
  assert.deepEqual(resolveApiErrorMessage(error, { status: 500, expose: true }), { error: "Rscript not found on PATH" });
});

test("verbose adds detail without replacing the public message", () => {
  const error = new Error("ENOENT: open '/secret/path'");
  assert.deepEqual(
    resolveApiErrorMessage(error, { status: 500, verbose: true }),
    { error: "Internal server error", detail: "ENOENT: open '/secret/path'" },
  );
  assert.deepEqual(
    resolveApiErrorMessage(new Error("already generic"), { status: 500, verbose: true }),
    { error: "Internal server error", detail: "already generic" },
  );
});

test("detail extraction handles non-Error values", () => {
  assert.equal(errorDetail("boom"), "boom");
  assert.equal(errorDetail(null), "null");
  assert.equal(errorDetail({ code: "X" }), '{"code":"X"}');
  assert.equal(errorDetail(new Error("")), "Error");
  const circular = {};
  circular.self = circular;
  assert.equal(typeof errorDetail(circular), "string");
});

test("model test and debug catalog errors are fixed sentences", () => {
  const leaked = "ENOENT: no such file or directory, open '/secret/models.json'";
  assert.equal(publicModelTestError(leaked), MODEL_TEST_FAILED);
  assert.equal(publicModelTestError(leaked).includes("/secret"), false);
  assert.equal(
    publicModelTestError("Stream ended without finish_reason: upstream"),
    MODEL_TEST_RESPONSES_API_MISMATCH,
  );
  assert.equal(debugModelFailure("runtime"), "Model catalog could not be loaded");
  assert.equal(debugModelFailure("compat"), "Model catalog fallback could not be loaded");
  assert.equal(debugModelFailure("runtime").includes("Error"), false);
  assert.equal(appProxyUnavailableMessage(), "The app is not reachable yet.");
});
