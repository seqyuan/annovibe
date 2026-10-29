import assert from "node:assert/strict";
import test from "node:test";

const {
  appendUnseenPageEntries,
  prependOlderPageEntries,
  realEntryId,
  pendingEntryId,
  isPendingEntryId,
  withOptimisticUserEntry,
  withCompletedAssistantEntry,
  dropOptimisticUserEntry,
  fileEntryCount,
} = await import("./session-window.ts");

const {
  decideSessionLoadMerge,
  replaceFetchLimit,
  sessionFetchPath,
} = await import("./session-load-url.ts");

test("authoritative replace always replaces, even after Load earlier", () => {
  assert.equal(decideSessionLoadMerge({
    replace: true, includeState: false, loadedEarlier: true, missingLiveEntry: false,
  }), "replace");
});

test("mount includeState replaces", () => {
  assert.equal(decideSessionLoadMerge({
    replace: false, includeState: true, loadedEarlier: false, missingLiveEntry: false,
  }), "replace");
});

test("idle poll after Load earlier keeps and appends", () => {
  assert.equal(decideSessionLoadMerge({
    replace: false, includeState: false, loadedEarlier: true, missingLiveEntry: false,
  }), "keep-append");
});

test("missing live entry keeps until the file catches up", () => {
  assert.equal(decideSessionLoadMerge({
    replace: false, includeState: false, loadedEarlier: false, missingLiveEntry: true,
  }), "keep-append");
});

test("soft refresh before Load earlier replaces the 50-row window", () => {
  assert.equal(decideSessionLoadMerge({
    replace: false, includeState: false, loadedEarlier: false, missingLiveEntry: false,
  }), "replace");
});

test("replaceFetchLimit covers the loaded window up to the route hard cap", () => {
  assert.equal(replaceFetchLimit(40), 50);
  assert.equal(replaceFetchLimit(105), 105);
  assert.equal(replaceFetchLimit(200), 200);
  assert.equal(replaceFetchLimit(250), 200);
});

test("replace fetch path covers a 105-row window or clamps past the hard cap", () => {
  assert.match(sessionFetchPath("abc", "replace", 105), /limit=105/);
  assert.match(sessionFetchPath("abc", "replace", 105), /offset=0/);
  assert.match(sessionFetchPath("abc", "replace", 250), /limit=200/);
});

test("appendUnseenPageEntries skips ids past the messages array", () => {
  const result = appendUnseenPageEntries(
    ["a"],
    ["1"],
    ["b"],
    ["2", "3"],
  );
  assert.deepEqual(result.entryIds, ["1", "2"]);
  assert.deepEqual(result.messages, ["a", "b"]);
  assert.equal(result.appended, 1);
});

test("appendUnseenPageEntries only adds new tail ids", () => {
  const result = appendUnseenPageEntries(
    ["a", "b"],
    ["1", "2"],
    ["b", "c"],
    ["2", "3"],
  );
  assert.deepEqual(result.entryIds, ["1", "2", "3"]);
  assert.deepEqual(result.messages, ["a", "b", "c"]);
  assert.equal(result.appended, 1);
  assert.equal(result.windowCount, 3);
});

test("prependOlderPageEntries settles count from merged entryIds", () => {
  const result = prependOlderPageEntries(
    ["c", "d"],
    ["3", "4"],
    ["a", "b", "c"],
    ["1", "2", "3"],
  );
  assert.deepEqual(result.entryIds, ["1", "2", "3", "4"]);
  assert.deepEqual(result.messages, ["a", "b", "c", "d"]);
  assert.equal(result.windowCount, 4);
});

test("realEntryId strips projection extras", () => {
  assert.equal(realEntryId("abc"), "abc");
  assert.equal(realEntryId("abc:extra:0"), "abc");
  assert.equal(realEntryId(null), null);
});

test("pending placeholder is not a real entry id and stays index-aligned", () => {
  assert.equal(pendingEntryId("local-1"), "pending:local-1");
  assert.equal(isPendingEntryId("pending:local-1"), true);
  assert.equal(isPendingEntryId("abc"), false);
  assert.equal(realEntryId("pending:local-1"), null);
  assert.equal(realEntryId("abc:extra:0"), "abc");
  assert.equal(realEntryId("abc"), "abc");

  const user = withOptimisticUserEntry(["m0"], ["e0"], "user", "local-1");
  assert.deepEqual(user.messages, ["m0", "user"]);
  assert.deepEqual(user.entryIds, ["e0", "pending:local-1"]);
  assert.equal(user.messages.length, user.entryIds.length);
  assert.equal(fileEntryCount(user.entryIds), 1);

  const done = withCompletedAssistantEntry(user.messages, user.entryIds, "assistant", "asst-1");
  assert.deepEqual(done.messages, ["m0", "user", "assistant"]);
  assert.deepEqual(done.entryIds, ["e0", "pending:local-1", "asst-1"]);
  assert.equal(done.messages.length, done.entryIds.length);
  assert.equal(realEntryId(done.entryIds[1]), null);
  assert.equal(realEntryId(done.entryIds[2]), "asst-1");
  assert.equal(fileEntryCount(done.entryIds), 2);
  assert.equal(fileEntryCount(["a", "a:extra:0", "pending:x"]), 2);

  const dropped = dropOptimisticUserEntry(done.messages, done.entryIds, "user", "local-1");
  assert.deepEqual(dropped.messages, ["m0", "assistant"]);
  assert.deepEqual(dropped.entryIds, ["e0", "asst-1"]);
  assert.equal(dropped.messages.length, dropped.entryIds.length);
});
