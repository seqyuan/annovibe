import assert from "node:assert/strict";
import test from "node:test";

const { projectTreeForResponse } = await import("./project-tree.ts");
const { buildActivePath, isActiveBranchRow } = await import("./branch-path.ts");

function messageEntry(id, text = `msg ${id}`) {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "user", content: text, timestamp: 1 },
  };
}

function node(id, children = []) {
  return { entry: messageEntry(id), children };
}

function chain(length) {
  let tail = node(`n${length}`);
  for (let i = length - 1; i >= 0; i--) tail = node(`n${i}`, [tail]);
  return tail;
}

test("a leaf contracted into the chain is on the path but is not the active row", () => {
  const projected = projectTreeForResponse([chain(20)]);
  const leaf = projected[0].children[0];
  assert.equal(leaf.entry.id, "n20");
  assert.ok(leaf.compressedEntryIds.includes("n10"));

  const path = buildActivePath(projected, "n10");
  assert.ok(path.has(leaf.entry.id));
  assert.equal(path.has("n10"), false);
  assert.equal(isActiveBranchRow(leaf.entry.id, "n10"), false);
  assert.equal(isActiveBranchRow(leaf.entry.id, "n20"), true);
});

test("the other side of a branch is neither active nor on the path", () => {
  const leafA = node("a2");
  const leafB = node("b2");
  const projected = projectTreeForResponse([node("root", [node("branch", [leafA, leafB])])]);
  const branch = projected[0].children[0];
  const path = buildActivePath(projected, "a2");
  assert.equal(isActiveBranchRow("a2", "a2"), true);
  assert.equal(isActiveBranchRow("b2", "a2"), false);
  assert.equal(path.has("b2"), false);
  assert.ok(path.has(branch.entry.id));
});

test("a missing leaf builds an empty path", () => {
  const path = buildActivePath([node("root")], null);
  assert.equal(path.size, 0);
  assert.equal(isActiveBranchRow("root", null), false);
});
