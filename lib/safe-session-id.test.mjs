import assert from "node:assert/strict";
import test from "node:test";

const { isSafeSessionId } = await import("./safe-session-id.ts");

test("accepts the ids pi writes", () => {
  assert.equal(isSafeSessionId("3f2a1b4c-8d5e-4f6a-9b7c-1d2e3f4a5b6c"), true);
  assert.equal(isSafeSessionId("a1b2c3d4"), true);
  assert.equal(isSafeSessionId("__new__3f2a1b4c"), true);
});

test("rejects traversal and separators", () => {
  assert.equal(isSafeSessionId("../config"), false);
  assert.equal(isSafeSessionId(".."), false);
  assert.equal(isSafeSessionId("a/../../b"), false);
  assert.equal(isSafeSessionId("a\\b"), false);
  assert.equal(isSafeSessionId("/etc/passwd"), false);
  assert.equal(isSafeSessionId("a b"), false);
  assert.equal(isSafeSessionId("a\0b"), false);
});

test("rejects non-strings and empty input", () => {
  assert.equal(isSafeSessionId(""), false);
  assert.equal(isSafeSessionId(null), false);
  assert.equal(isSafeSessionId(undefined), false);
  assert.equal(isSafeSessionId(42), false);
  assert.equal(isSafeSessionId({}), false);
});

test("rejects over-long ids", () => {
  assert.equal(isSafeSessionId("a".repeat(128)), true);
  assert.equal(isSafeSessionId("a".repeat(129)), false);
});
