import assert from "node:assert/strict";
import test from "node:test";

const { getSessionNameFromEntries } = await import("./session-name.ts");

function info(id, name) {
  return { type: "session_info", id, parentId: null, timestamp: "2026-01-01T00:00:00.000Z", name };
}

function message(id) {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "user", content: "hi", timestamp: 1 },
  };
}

test("no session_info entry yields undefined", () => {
  assert.equal(getSessionNameFromEntries([]), undefined);
  assert.equal(getSessionNameFromEntries([message("a")]), undefined);
});

test("the last session_info entry wins", () => {
  assert.equal(getSessionNameFromEntries([info("a", "first"), message("b"), info("c", "second")]), "second");
});

test("a blank name explicitly clears the title", () => {
  assert.equal(getSessionNameFromEntries([info("a", "first"), info("b", "")]), undefined);
  assert.equal(getSessionNameFromEntries([info("a", "first"), info("b", "   ")]), undefined);
});

test("names are trimmed", () => {
  assert.equal(getSessionNameFromEntries([info("a", "  spaced  ")]), "spaced");
});

test("non-string names count as cleared", () => {
  assert.equal(getSessionNameFromEntries([info("a", "first"), info("b", undefined)]), undefined);
  assert.equal(getSessionNameFromEntries([info("a", "first"), info("b", 42)]), undefined);
});
