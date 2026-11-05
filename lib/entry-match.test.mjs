import assert from "node:assert/strict";
import test from "node:test";

const { ENTRY_MATCH_WINDOW, findAppendedEntry } = await import("./entry-match.ts");
function entries(count) {
  return Array.from({ length: count }, (_, index) => ({ type: "message", id: `e${index}`, seq: index }));
}

test("the newest match wins", () => {
  const found = findAppendedEntry(entries(50), (entry) => entry.seq % 2 === 0);
  assert.equal(found.seq, 48);
});

test("the search is bounded to the tail window", () => {
  const list = entries(1000);
  // Only e0 matches, and it is far outside the window: must NOT be found.
  assert.equal(findAppendedEntry(list, (entry) => entry.seq === 0), undefined);
  // The last window entries still are.
  assert.equal(findAppendedEntry(list, (entry) => entry.seq === 1000 - ENTRY_MATCH_WINDOW)?.seq, 1000 - ENTRY_MATCH_WINDOW);
});

test("a caller can widen or narrow the window", () => {
  const list = entries(100);
  assert.equal(findAppendedEntry(list, (entry) => entry.seq === 0, 200)?.seq, 0);
  assert.equal(findAppendedEntry(list, (entry) => entry.seq === 99, 1)?.seq, 99);
  assert.equal(findAppendedEntry(list, (entry) => entry.seq === 98, 1), undefined);
  assert.equal(findAppendedEntry(list, () => true, 0), undefined);
});

test("holes and throwing predicates do not hide a later match", () => {
  const list = [{ type: "message", id: "a" }, undefined, { type: "message", id: "b" }];
  assert.equal(findAppendedEntry(list, (entry) => entry?.id === "a")?.id, "a");
  assert.equal(
    findAppendedEntry(list, (entry) => {
      if (entry?.id === "b") throw new Error("boom");
      return entry?.id === "a";
    })?.id,
    "a",
  );
});

test("empty input and a non-array are safe", () => {
  assert.equal(findAppendedEntry([], () => true), undefined);
  assert.equal(findAppendedEntry(null, () => true), undefined);
});
