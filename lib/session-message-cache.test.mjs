import assert from "node:assert/strict";
import test from "node:test";

const {
  getCachedSession,
  invalidateCachedSession,
  prependCachedMessages,
  setCachedSession,
} = await import("./session-message-cache.ts");

test("prependCachedMessages dedupes ids already stored and repeated in the page", () => {
  const sessionId = "prepend-dedupe";
  setCachedSession(sessionId, {
    sessionId,
    leafId: null,
    messages: [{ role: "user", content: "newer", timestamp: 2 }],
    entryIds: ["b"],
    totalMessages: 3,
    hasMore: true,
    loadedMessagesCount: 1,
    loadedEarlier: false,
  });

  prependCachedMessages(
    sessionId,
    [
      { role: "user", content: "older", timestamp: 1 },
      { role: "user", content: "same-page-dup", timestamp: 1 },
      { role: "user", content: "already-cached", timestamp: 1 },
    ],
    ["a", "a", "b"],
    false,
    99,
  );

  const cached = getCachedSession(sessionId);
  assert.ok(cached);
  assert.deepEqual(cached.entryIds, ["a", "b"]);
  assert.deepEqual(cached.messages.map((message) => message.content), ["older", "newer"]);
  assert.equal(cached.loadedMessagesCount, 2);
  assert.equal(cached.loadedEarlier, true);
  assert.equal(cached.hasMore, false);
  invalidateCachedSession(sessionId);
});

test("prependCachedMessages keeps branchLeafPin on the same entry", () => {
  const sessionId = "prepend-keeps-pin";
  setCachedSession(sessionId, {
    sessionId,
    leafId: "side",
    branchLeafPin: "side",
    followsFileTip: false,
    messages: [{ role: "user", content: "newer", timestamp: 2 }],
    entryIds: ["b"],
    totalMessages: 2,
    hasMore: true,
    loadedMessagesCount: 1,
    loadedEarlier: false,
  });
  prependCachedMessages(
    sessionId,
    [{ role: "user", content: "older", timestamp: 1 }],
    ["a"],
    false,
    2,
  );
  const cached = getCachedSession(sessionId);
  assert.ok(cached);
  assert.equal(cached.branchLeafPin, "side");
  assert.equal(cached.followsFileTip, false);
  assert.deepEqual(cached.entryIds, ["a", "b"]);
  invalidateCachedSession(sessionId);
});
