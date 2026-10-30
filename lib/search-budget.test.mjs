import assert from "node:assert/strict";
import test from "node:test";

const {
  MAX_SEARCH_MS,
  MAX_SEARCH_SESSIONS,
  MAX_SEARCH_FILE_BYTES,
  shouldStopSearch,
  shouldSkipSearchFile,
  takeEntriesWithinSearchBudget,
} = await import("./search-budget.ts");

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

test("current scope uses the same byte cap as all-scope", () => {
  const over = MAX_SEARCH_FILE_BYTES + 1;
  assert.equal(shouldSkipSearchFile({ scope: "current", sizeBytes: over }), true);
  assert.equal(shouldSkipSearchFile({ scope: "all", sizeBytes: over }), true);
  assert.equal(shouldSkipSearchFile({ scope: "current", sizeBytes: MAX_SEARCH_FILE_BYTES }), false);
  assert.equal(shouldSkipSearchFile({ scope: "all", sizeBytes: 0 }), false);
});

test("the session cap counts sessions already scanned, not the one in flight", () => {
  // `scannedSessions` is the number read *before* the current file, so with a
  // cap of 2 the boundary session (1 already scanned) still runs.
  assert.equal(shouldStopSearch({ startedAt: 1_000, now: 1_000, scannedSessions: 1, maxSessions: 2 }), false);
  assert.equal(shouldStopSearch({ startedAt: 1_000, now: 1_000, scannedSessions: 2, maxSessions: 2 }), true);
});

test("the time budget is checked per entry, not only before the next session", () => {
  let calls = 0;
  const stopped = takeEntriesWithinSearchBudget(["a", "b", "c"], {
    startedAt: 1_000,
    now: () => (calls++ === 0 ? 1_000 : 1_000 + MAX_SEARCH_MS),
    scannedSessions: 0,
  });
  assert.deepEqual(stopped.entries, ["a"]);
  assert.equal(stopped.stopped, true);

  const all = takeEntriesWithinSearchBudget(["a", "b"], {
    startedAt: 1_000,
    now: () => 1_000,
    scannedSessions: 0,
  });
  assert.deepEqual(all.entries, ["a", "b"]);
  assert.equal(all.stopped, false);
});
