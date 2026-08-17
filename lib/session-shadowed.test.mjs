import assert from "node:assert/strict";
import test from "node:test";

const { buildShadowedGroups } = await import("./session-shadowed.ts");

const messageEntry = (id, parentId, role, content) => ({
  type: "message",
  id,
  parentId,
  timestamp: "2026-01-01T00:00:00.000Z",
  message: { role, content },
});

// One compaction: m1,m2 are folded away (before firstKeptEntryId=m3),
// m3,m4 are kept, then compaction c1, then m5,m6 after.
const entries = [
  messageEntry("m1", null, "user", "first question"),
  messageEntry("m2", "m1", "assistant", [{ type: "text", text: "first answer" }]),
  messageEntry("m3", "m2", "user", "second question"),
  messageEntry("m4", "m3", "assistant", [{ type: "text", text: "second answer" }]),
  { type: "compaction", id: "c1", parentId: "m4", timestamp: "2026-01-01T00:00:04.000Z", summary: "compacted summary", firstKeptEntryId: "m3", tokensBefore: 100 },
  messageEntry("m5", "c1", "user", "third question"),
  messageEntry("m6", "m5", "assistant", [{ type: "text", text: "third answer" }]),
];

test("returns messages folded away before firstKeptEntryId", () => {
  const groups = buildShadowedGroups(entries, "m6");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].compactionEntryId, "c1");
  assert.equal(groups[0].firstKeptEntryId, "m3");
  assert.deepEqual(groups[0].entryIds, ["m1", "m2"]);
  assert.equal(groups[0].messages.length, 2);
  assert.equal(groups[0].messages[0].role, "user");
});

test("returns empty when there is no compaction", () => {
  const noCompaction = entries.filter((e) => e.type !== "compaction");
  assert.deepEqual(buildShadowedGroups(noCompaction, "m4"), []);
});

test("folds ALL pre-compaction messages when firstKeptEntryId is absent", () => {
  const noFirstKept = entries.map((e) =>
    e.type === "compaction" ? { ...e, firstKeptEntryId: undefined } : e,
  );
  const groups = buildShadowedGroups(noFirstKept, "m6");
  assert.equal(groups.length, 1);
  // m1..m4 are all before the compaction, so all are folded away.
  assert.deepEqual(groups[0].entryIds, ["m1", "m2", "m3", "m4"]);
});
