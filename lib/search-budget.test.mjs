import assert from "node:assert/strict";
import test from "node:test";

const { MAX_SEARCH_MS, MAX_SEARCH_SESSIONS, shouldStopSearch } = await import("./search-budget.ts");

test("search stops at the session cap and the time cap", () => {
  const startedAt = 1_000;
  assert.equal(shouldStopSearch({
    startedAt,
    now: startedAt + MAX_SEARCH_MS - 1,
    scannedSessions: MAX_SEARCH_SESSIONS - 1,
  }), false);
  assert.equal(shouldStopSearch({
    startedAt,
    now: startedAt + MAX_SEARCH_MS - 1,
    scannedSessions: MAX_SEARCH_SESSIONS,
  }), true);
  assert.equal(shouldStopSearch({
    startedAt,
    now: startedAt + MAX_SEARCH_MS,
    scannedSessions: 0,
  }), true);
  assert.equal(shouldStopSearch({
    startedAt,
    now: startedAt + 10,
    scannedSessions: 3,
    maxMs: 10,
    maxSessions: 3,
  }), true);
  assert.equal(shouldStopSearch({
    startedAt,
    now: startedAt + 9,
    scannedSessions: 2,
    maxMs: 10,
    maxSessions: 3,
  }), false);
});
