import assert from "node:assert/strict";
import test from "node:test";

const { classifyApiPath, hasBearerCredential, hasInternalToken, internalTokenFailureStatus } = await import("./api-auth.ts");

function reqWith(headers) {
  return new Request("http://localhost/", { headers });
}

test("classifies public paths", () => {
  assert.equal(classifyApiPath("/login"), "public");
  assert.equal(classifyApiPath("/icon.svg"), "public");
  assert.equal(classifyApiPath("/api/auth/login"), "public");
  assert.equal(classifyApiPath("/api/auth/status"), "public");
});

test("gateway-only paths are exact matches", () => {
  assert.equal(classifyApiPath("/api/im/turn"), "gateway");
  assert.equal(classifyApiPath("/api/im/cancel"), "gateway");
  assert.equal(classifyApiPath("/api/im/projects"), "gateway");
});

test("gateway channel does not leak to lookalike paths", () => {
  assert.equal(classifyApiPath("/api/im/turn-anything"), "session");
  assert.equal(classifyApiPath("/api/im/turn/extra"), "session");
  assert.equal(classifyApiPath("/api/imtx/turn"), "session");
});

test("IM config/routes owned by the browser require a session cookie", () => {
  // Regression lock: this route used to be exempt from authentication.
  assert.equal(classifyApiPath("/api/im/gateway-token"), "session");
  assert.equal(classifyApiPath("/api/im/project"), "session");
  assert.equal(classifyApiPath("/api/im/session-ids"), "session");
  assert.equal(classifyApiPath("/api/im/gateway-status"), "session");
});

test("subagent run listing requires a session cookie", () => {
  // Disk-only listing of a session's subagent runs: never public, never gateway.
  assert.equal(
    classifyApiPath("/api/sessions/0f7e1c1a-1234-4abc-9def-0123456789ab/subagents"),
    "session",
  );
});

test("internal and memory prefixes are scoped", () => {
  assert.equal(classifyApiPath("/api/internal/runtime"), "internal");
  assert.equal(classifyApiPath("/api/internal"), "internal");
  assert.equal(classifyApiPath("/api/internalx/runtime"), "session");
  assert.equal(classifyApiPath("/api/memory/promote"), "memory");
  assert.equal(classifyApiPath("/api/memoryx/promote"), "session");
});

test("unknown API paths fall back to session (fail closed)", () => {
  assert.equal(classifyApiPath("/api/nope"), "session");
  assert.equal(classifyApiPath("/api"), "session");
  assert.equal(classifyApiPath(""), "session");
});

test("trailing slashes do not change the classification", () => {
  assert.equal(classifyApiPath("/api/im/turn/"), "gateway");
  assert.equal(classifyApiPath("/api/auth/status/"), "public");
  assert.equal(classifyApiPath("/api/internal/runtime/"), "internal");
  assert.equal(classifyApiPath("/login///"), "public");
});

test("debug-models is no longer public", () => {
  assert.equal(classifyApiPath("/api/debug-models"), "session");
});

test("bearer credential detection", () => {
  assert.equal(hasBearerCredential(reqWith({ authorization: "Bearer abc123" })), true);
  assert.equal(hasBearerCredential(reqWith({ authorization: "bearer abc123" })), true);
  assert.equal(hasBearerCredential(reqWith({ authorization: "Bearer   abc123  " })), true);
  assert.equal(hasBearerCredential(reqWith({})), false);
  assert.equal(hasBearerCredential(reqWith({ authorization: "Bearer" })), false);
  assert.equal(hasBearerCredential(reqWith({ authorization: "Bearer    " })), false);
  assert.equal(hasBearerCredential(reqWith({ authorization: "Basic abc123" })), false);
  assert.equal(hasBearerCredential(reqWith({ authorization: "abc123" })), false);
});

test("internal token requires a configured environment secret", () => {
  const previous = process.env.ANNOVIBE_INTERNAL_TOKEN;
  try {
    delete process.env.ANNOVIBE_INTERNAL_TOKEN;
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "secret" })), false);
    assert.equal(internalTokenFailureStatus(reqWith({ "x-annovibe-internal-token": "secret" })), 401);
    assert.equal(internalTokenFailureStatus(reqWith({})), 401);

    process.env.ANNOVIBE_INTERNAL_TOKEN = "   ";
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "" })), false);

    process.env.ANNOVIBE_INTERNAL_TOKEN = "secret-token";
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "secret-token" })), true);
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "secret-tokeX" })), false);
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "secret" })), false);
    assert.equal(hasInternalToken(reqWith({})), false);
    assert.equal(internalTokenFailureStatus(reqWith({})), 401);
    assert.equal(internalTokenFailureStatus(reqWith({ "x-annovibe-internal-token": "secret-tokeX" })), 403);
    assert.equal(internalTokenFailureStatus(reqWith({ "x-annovibe-internal-token": "secret-token" })), null);
  } finally {
    if (previous === undefined) delete process.env.ANNOVIBE_INTERNAL_TOKEN;
    else process.env.ANNOVIBE_INTERNAL_TOKEN = previous;
  }
});
