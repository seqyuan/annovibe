import assert from "node:assert/strict";
import test from "node:test";

const {
  classifyModelTestError,
  classifyModelTestLoadError,
  modelTestErrorInfo,
} = await import("./model-test-error.ts");

// 真实捕获格式：pi 把 provider 失败格式化为 `${status}: ${body}`
// （pi-ai/dist/utils/error-body.js），连接层失败是 `Connection error.: fetch failed: …`。

test("status evidence: 401/403 -> auth", () => {
  assert.equal(classifyModelTestError('401: {"error":{"message":"Incorrect API key provided"}}', 401).code, "auth");
  assert.equal(classifyModelTestError("403: forbidden", 403).code, "auth");
});

test("status is parsed from the raw string when not passed explicitly", () => {
  assert.equal(classifyModelTestError('401: {"error":{"message":"bad key"}}').code, "auth");
  assert.equal(classifyModelTestError('404: {"error":{"message":"not found"}}').code, "model-not-found");
});

test("404 -> model-not-found with a baseUrl-path hint", () => {
  const info = classifyModelTestError('404: {"error":{"message":"The model `x` does not exist"}}', 404);
  assert.equal(info.code, "model-not-found");
  assert.match(info.actionHint ?? "", /Base URL/);
});

test("message fallback: model does not exist (no status)", () => {
  assert.equal(classifyModelTestError("The model `gpt-x` does not exist").code, "model-not-found");
});

test("429 + insufficient_quota -> quota, NOT rate-limited (pre-status order)", () => {
  const body = '429: {"error":{"type":"insufficient_quota","message":"You exceeded your current quota"}}';
  assert.equal(classifyModelTestError(body, 429).code, "quota");
  assert.match(classifyModelTestError(body, 429).actionHint ?? "", /billing/i);
});

test("429 without quota evidence -> rate-limited", () => {
  assert.equal(classifyModelTestError('429: {"error":{"message":"Rate limit reached"}}', 429).code, "rate-limited");
});

test("protocol mismatch wins over status 400 and over no status", () => {
  const raw = "Stream ended without finish_reason: upstream";
  assert.equal(classifyModelTestError(raw, 400).code, "protocol-mismatch");
  assert.equal(classifyModelTestError(raw).code, "protocol-mismatch");
  assert.match(classifyModelTestError(raw).message, /openai-responses/);
});

test("connection failures -> endpoint-unreachable", () => {
  assert.equal(classifyModelTestError("Connection error.: fetch failed: connect ECONNREFUSED 127.0.0.1:9").code, "endpoint-unreachable");
  assert.equal(classifyModelTestError("getaddrinfo ENOTFOUND api.example.invalid").code, "endpoint-unreachable");
  assert.equal(classifyModelTestError("self-signed certificate in certificate chain").code, "endpoint-unreachable");
});

test("timeout / abort -> timeout", () => {
  assert.equal(classifyModelTestError("Test timed out").code, "timeout");
  assert.equal(classifyModelTestError("The operation was aborted").code, "timeout");
  assert.equal(classifyModelTestError("408: request timeout", 408).code, "timeout");
});

test("5xx -> server-error (503 included, not swallowed by unknown)", () => {
  for (const status of [500, 502, 503, 504, 520, 522, 524, 529]) {
    assert.equal(classifyModelTestError(`${status}: upstream`, status).code, "server-error", `status ${status}`);
  }
});

test("SDK synchronous no-key throw -> no-credentials", () => {
  assert.equal(classifyModelTestError("No API key for provider: my-relay").code, "no-credentials");
  assert.equal(classifyModelTestError('No API key found for "my-relay"').code, "no-credentials");
});

test("auth message fallback without a status", () => {
  assert.equal(classifyModelTestError("Incorrect API key provided: sk-xxx").code, "auth");
  assert.equal(classifyModelTestError("Unauthorized").code, "auth");
});

test("unknown stays a fixed sentence", () => {
  const info = classifyModelTestError("something entirely unexpected happened");
  assert.equal(info.code, "unknown");
  assert.equal(info.message, "Model test failed");
});

test("canary guard: message and actionHint never contain the raw payload", () => {
  const canary = "CANARY-SECRET-9f3e2d";
  const samples = [
    `401: {"error":{"message":"key ${canary} rejected"}}`,
    `Connection error.: fetch failed ${canary}`,
    `something weird ${canary}`,
    `Stream ended without finish_reason ${canary}`,
    `429: {"error":{"type":"insufficient_quota","message":"${canary}"}}`,
    `ENOENT: no such file or directory, open '/secret/${canary}/models.json'`,
  ];
  for (const raw of samples) {
    const info = classifyModelTestError(raw);
    assert.equal(info.message.includes(canary), false, raw);
    assert.equal((info.actionHint ?? "").includes(canary), false, raw);
  }
});

test("schema error mentioning apiKey is NOT auth (probe classifier)", () => {
  const raw = "Invalid models.json schema: providers.relay.apiKey: Expected string";
  assert.notEqual(classifyModelTestError(raw).code, "auth");
});

test("loadError: file-level / provider-composition -> config-invalid with the diagnostic sentence", () => {
  const file = classifyModelTestLoadError("Failed to parse models.json: Unexpected token }");
  assert.equal(file.code, "config-invalid");
  assert.match(file.message, /models\.json/);
  const provider = classifyModelTestLoadError('Provider "relay": baseUrl is required');
  assert.equal(provider.code, "config-invalid");
});

test("loadError: pure transient availability tail -> endpoint-unreachable, NOT config-invalid", () => {
  const info = classifyModelTestLoadError("Availability refresh: fetch failed: connect ECONNREFUSED 127.0.0.1:443");
  assert.equal(info.code, "endpoint-unreachable");
});

test("loadError: availability tail is cut before judging (file error + tail stays config-invalid)", () => {
  const raw = 'Invalid models.json schema: bad\nAvailability refresh: Provider "x": network down';
  assert.equal(classifyModelTestLoadError(raw).code, "config-invalid");
});

test("loadError: unrecognized text fails closed to config-invalid (never silent)", () => {
  assert.equal(classifyModelTestLoadError("some new upstream failure shape").code, "config-invalid");
});

test("modelTestErrorInfo: one code, one closed template", () => {
  for (const code of ["auth", "model-not-found", "no-credentials", "unknown"]) {
    const a = modelTestErrorInfo(code);
    const b = modelTestErrorInfo(code);
    assert.deepEqual(a, b);
    assert.equal(a.code, code);
    assert.ok(a.message.length > 0);
  }
});
