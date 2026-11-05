import assert from "node:assert/strict";
import test from "node:test";

const { classifyProviderError, providerRetryLabel } = await import("./provider-error.ts");
const { MAX_DETAIL_CHARS, humanizeProviderError, statusFromProviderError } = await import(
  "./provider-error-message.ts"
);

/** The literal an operator saw in the composer. */
const REAL_503 = '503: {"message":"Service is too busy. We advise users to temporarily switch to alternative LLM API service providers. (request_id: d7b9bf66-9170-44a2-beb6-cc392b01ab5d)","type":"service_unavailable_error","param":null,"code":"service_unavailable_error"}';

const FIXTURES = {
  rateLimit: '429: {"type":"error","error":{"type":"rate_limit_error","message":"Number of requests has exceeded your rate limit."}}',
  overloaded: '529: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
  badGateway: "502: upstream connect error or disconnect/reset before headers",
  contextOverflow: "400: prompt is too long: 210000 tokens > 200000 maximum",
  auth: '401: {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
  quota: '429: {"error":{"type":"insufficient_quota","message":"You exceeded your current quota"}}',
  network: "TypeError: fetch failed",
  reset: "read ECONNRESET",
  interrupted: "The stream was interrupted before completion",
  cancelled: "Retry cancelled",
  aborted: "The operation was aborted",
  unknown: "Session is running in another tab.",
};

test("the real 503 becomes a closed template, with the payload demoted to detail", () => {
  const info = classifyProviderError(REAL_503);
  assert.equal(info.kind, "service-unavailable");
  assert.equal(info.retryable, true);
  assert.equal(info.message, "The model service is temporarily unavailable");
  assert.ok(info.actionHint);
  // What the operator sees first must not contain any raw payload syntax.
  assert.equal(/[{}]/.test(info.message), false);
  assert.equal(info.message.includes('"type":'), false);
  assert.equal(info.message.includes("503:"), false);
  // The useful part survives, behind "details".
  assert.match(info.detail, /Service is too busy/);
  assert.equal(info.detail.includes("service_unavailable_error"), false);
});

test("retry banner text carries the template, not the payload", () => {
  const label = providerRetryLabel(classifyProviderError(REAL_503), 3, 3);
  assert.equal(label, "Retrying (3/3)… — The model service is temporarily unavailable");
  assert.equal(/[{}]/.test(label), false);
  assert.equal(label.includes("503"), false);
  // Degenerate counters must not print `undefined/undefined`.
  assert.equal(providerRetryLabel(classifyProviderError("429: rate_limit"), Number.NaN, 0).startsWith("Retrying…"), true);
});

test("an explicit HTTP status outranks the prose in the body", () => {
  // The body says "too busy" (overloaded wording) but the status is 503.
  assert.equal(classifyProviderError(REAL_503).kind, "service-unavailable");
  assert.equal(classifyProviderError(FIXTURES.rateLimit).kind, "rate-limited");
  assert.equal(classifyProviderError(FIXTURES.overloaded).kind, "overloaded");
  assert.equal(classifyProviderError(FIXTURES.badGateway).kind, "server-error");
});

test("statuses that need body context fall through to the prose rules", () => {
  const overflow = classifyProviderError(FIXTURES.contextOverflow);
  assert.equal(overflow.kind, "context-overflow");
  assert.equal(overflow.retryable, false, "a context overflow must never look retryable");
  assert.match(overflow.actionHint, /Compact/);

  assert.equal(classifyProviderError(FIXTURES.auth).kind, "auth");
  // A quota-exhausted account also answers 429: calling that "rate limited,
  // retrying" would loop forever, so body evidence outranks the status here.
  assert.equal(classifyProviderError(FIXTURES.quota).kind, "quota");
  assert.equal(classifyProviderError(FIXTURES.quota).retryable, false);
});

test("transport failures are retryable, cancellations are not", () => {
  assert.equal(classifyProviderError(FIXTURES.network).kind, "network");
  assert.equal(classifyProviderError(FIXTURES.network).retryable, true);
  assert.equal(classifyProviderError(FIXTURES.reset).kind, "network");
  assert.equal(classifyProviderError(FIXTURES.interrupted).kind, "network");

  assert.equal(classifyProviderError(FIXTURES.cancelled).kind, "cancelled-retry");
  assert.equal(classifyProviderError(FIXTURES.cancelled).retryable, false);
  assert.equal(classifyProviderError(FIXTURES.aborted).kind, "aborted");
  assert.equal(classifyProviderError(FIXTURES.aborted).retryable, false);
});

test("an unrecognized message stays readable instead of flattening to a template", () => {
  const info = classifyProviderError(FIXTURES.unknown);
  assert.equal(info.kind, "unknown");
  assert.equal(info.message, "Session is running in another tab.");
  assert.equal(info.retryable, false);
});

test("empty and non-string input never throws", () => {
  for (const value of [undefined, null, "", "   ", 42, {}]) {
    const info = classifyProviderError(value);
    assert.equal(info.kind, "unknown");
    assert.ok(info.message.length > 0);
  }
  assert.equal(classifyProviderError(new Error("429: slow down")).kind, "rate-limited");
});

test("no rule may leak JSON syntax into any user-visible string", () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    const info = classifyProviderError(fixture);
    for (const visible of [info.message, info.actionHint ?? ""]) {
      assert.equal(/[{}]/.test(visible), false, `${name}: ${visible}`);
      assert.equal(visible.includes('"type":'), false, name);
      assert.equal(visible.includes("503:"), false, name);
      assert.ok(visible.length <= 200, `${name}: ${visible.length}`);
    }
  }
});

test("humanizeProviderError strips the status prefix and reduces a JSON body", () => {
  assert.equal(humanizeProviderError("503: plain text reason"), "plain text reason");
  assert.equal(humanizeProviderError('503: {"message":"boiled down"}'), "boiled down");
  assert.equal(humanizeProviderError('500: {"error":{"message":"nested"}}'), "nested");
  // A JSON body truncated by a cap cannot be parsed: cut it instead of showing braces.
  assert.equal(humanizeProviderError('500: {"message":"truncat'), "");
  assert.equal(humanizeProviderError("   spaced \n\n out   message "), "spaced out message");
  assert.equal(humanizeProviderError("{}"), "");
  assert.equal(humanizeProviderError(""), "");
});

test("statusFromProviderError reads the pi format and nothing else", () => {
  assert.equal(statusFromProviderError("503: body"), 503);
  assert.equal(statusFromProviderError("Provider error (429): body"), 429);
  assert.equal(statusFromProviderError("invalid x-api-key"), null);
  assert.equal(statusFromProviderError("status 999"), null);
});

test("detail is capped but stays in a single line", () => {
  const long = `503: ${"x".repeat(10_000)}`;
  const info = classifyProviderError(long);
  assert.equal(info.detail.length, MAX_DETAIL_CHARS);
  assert.ok(info.detail.endsWith("…"));
  assert.equal(info.detail.includes("\n"), false);
});
