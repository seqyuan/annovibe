import assert from "node:assert/strict";
import test from "node:test";

const { planFork } = await import("./fork-plan.ts");

const SOURCE = "/home/u/.pi/agent/sessions/--proj--/2026-01-01T00-00-00_aaa.jsonl";

test("planFork branches from the parent of the selected entry", () => {
  assert.deepEqual(
    planFork({ id: "entry-2", parentId: "entry-1" }, SOURCE),
    { kind: "branched", fromEntryId: "entry-1" },
  );
});

test("planFork ignores the selected entry id when branching", () => {
  // The fork point is the *parent*: the selected message itself is excluded.
  const plan = planFork({ id: "entry-9", parentId: "entry-8" }, SOURCE);
  assert.equal(plan.kind, "branched");
  assert.equal(plan.fromEntryId, "entry-8");
  assert.notEqual(plan.fromEntryId, "entry-9");
});

test("planFork creates an empty session when parentId is null", () => {
  assert.deepEqual(
    planFork({ id: "entry-1", parentId: null }, SOURCE),
    { kind: "empty", parentSession: SOURCE },
  );
});

test("planFork creates an empty session when parentId is undefined", () => {
  assert.deepEqual(
    planFork({ id: "entry-1" }, SOURCE),
    { kind: "empty", parentSession: SOURCE },
  );
  assert.deepEqual(
    planFork({ id: "entry-1", parentId: undefined }, SOURCE),
    { kind: "empty", parentSession: SOURCE },
  );
});

test("planFork treats an empty parentId as no parent (matches the original `!entry.parentId`)", () => {
  assert.deepEqual(
    planFork({ id: "entry-1", parentId: "" }, SOURCE),
    { kind: "empty", parentSession: SOURCE },
  );
});

test("planFork passes the given source file through verbatim", () => {
  const plan = planFork({ id: "root", parentId: null }, "/tmp/other.jsonl");
  assert.equal(plan.kind, "empty");
  assert.equal(plan.parentSession, "/tmp/other.jsonl");
});
