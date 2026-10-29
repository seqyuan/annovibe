import assert from "node:assert/strict";
import test from "node:test";

const { MAX_PROJECTED_TREE_DEPTH, projectTreeForResponse } = await import("./project-tree.ts");

function messageEntry(id, text = `msg ${id}`, role = "user") {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role, content: text, timestamp: 1 },
  };
}

function node(id, children = [], text) {
  return { entry: messageEntry(id, text), children };
}

function infoEntry(id, name) {
  return { type: "session_info", id, parentId: null, timestamp: "2026-01-01T00:00:00.000Z", name };
}

function chain(length) {
  let tail = node(`n${length}`);
  for (let i = length - 1; i >= 0; i--) tail = node(`n${i}`, [tail]);
  return tail;
}

function maxDepth(nodes) {
  let depth = 0;
  const stack = nodes.map((n) => ({ n, d: 1 }));
  while (stack.length > 0) {
    const { n, d } = stack.pop();
    depth = Math.max(depth, d);
    for (const child of n.children) stack.push({ n: child, d: d + 1 });
  }
  return depth;
}

test("empty input stays empty", () => {
  assert.deepEqual(projectTreeForResponse([]), []);
});

test("a 1001-node linear chain collapses to two levels with the same +N", () => {
  const root = chain(1000); // 1001 nodes: root + 1000 descendants
  const projected = projectTreeForResponse([root]);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].children.length, 1);
  const child = projected[0].children[0];
  // BranchNavigator.compress(root) reported this same count before the change.
  assert.equal(child.compressedEntryIds.length + 1, 1000);
  assert.equal(child.children.length, 0);
  assert.equal(child.entry.id, "n1000");
  assert.equal(maxDepth(projected), 2);
});

test("a 5000-entry linear chain serializes instead of overflowing", () => {
  const projected = projectTreeForResponse([chain(4999)]);
  const json = JSON.stringify(projected); // must not throw RangeError
  assert.ok(json.length > 0);
  assert.equal(maxDepth(projected), 2);
  assert.equal(projected[0].children[0].compressedEntryIds.length, 4998);
});

test("the active leaf inside a contracted chain stays reachable", () => {
  const root = chain(20);
  const projected = projectTreeForResponse([root]);
  const ids = new Set();
  const stack = [...projected];
  while (stack.length > 0) {
    const current = stack.pop();
    ids.add(current.entry.id);
    for (const id of current.compressedEntryIds ?? []) ids.add(id);
    stack.push(...current.children);
  }
  for (let i = 0; i <= 20; i++) assert.ok(ids.has(`n${i}`), `n${i} must stay reachable`);
});

test("branch points and every leaf are preserved", () => {
  const leafA = node("a2");
  const leafB = node("b2");
  const branch = node("branch", [leafA, leafB]);
  const root = node("root", [node("pre", [branch])]);
  const projected = projectTreeForResponse([root]);
  const projectedBranch = projected[0].children[0];
  assert.equal(projectedBranch.entry.id, "branch");
  assert.deepEqual(projectedBranch.compressedEntryIds, ["pre"]);
  assert.deepEqual(projectedBranch.children.map((n) => n.entry.id).sort(), ["a2", "b2"]);
});

test("the input tree is never mutated", () => {
  const root = chain(10);
  const beforeRootChildren = root.children;
  const beforeIds = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    beforeIds.push(current.entry.id);
    assert.equal(current.compressedEntryIds, undefined);
    assert.equal(current.branchPreview, undefined);
    stack.push(...current.children);
  }
  const projected = projectTreeForResponse([root]);
  assert.equal(root.children, beforeRootChildren);
  assert.equal(root.children.length, 1);
  assert.equal(root.compressedEntryIds, undefined);
  assert.equal(projected[0].entry, root.entry); // entry objects are shared, not copied
  const afterIds = [];
  const walk = [root];
  while (walk.length > 0) {
    const current = walk.pop();
    afterIds.push(current.entry.id);
    walk.push(...current.children);
  }
  assert.deepEqual(afterIds, beforeIds);
});

test("pathological nesting is flattened at the depth cap", () => {
  // A staircase: every node has two children, so nothing is contracted.
  let current = node("deep-leaf");
  for (let i = 400; i >= 0; i--) current = node(`s${i}`, [current, node(`leaf${i}`)]);
  const projected = projectTreeForResponse([current]);
  const depth = maxDepth(projected);
  // Everything below the cap is flattened onto one extra level, so the bound is
  // MAX + 2 (the node at the cap plus its flattened row).
  assert.ok(depth <= MAX_PROJECTED_TREE_DEPTH + 2, `depth ${depth} must stay bounded`);
  assert.ok(JSON.stringify(projected).length > 0);
});

test("previews are truncated and only carried by contracted chains", () => {
  const long = "x".repeat(200);
  const rep = { entry: infoEntry("info", "title"), children: [] };
  const root = node("root", [node("mid", [rep], long)]);
  const projected = projectTreeForResponse([root]);
  const projectedRep = projected[0].children[0];
  assert.equal(projectedRep.entry.id, "info");
  assert.deepEqual(projectedRep.compressedEntryIds, ["mid"]);
  assert.equal(projectedRep.branchPreview.role, "user");
  assert.equal(projectedRep.branchPreview.text.length, 41); // 40 chars + ellipsis
  assert.ok(projectedRep.branchPreview.text.endsWith("…"));
  // A node that is its own representative carries no preview.
  assert.equal(projected[0].branchPreview, undefined);
});

test("image-only messages get a placeholder preview", () => {
  const imageEntry = {
    type: "message",
    id: "img",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "user", content: [{ type: "image", data: "x" }], timestamp: 1 },
  };
  const rep = { entry: infoEntry("info2", "t"), children: [] };
  const projected = projectTreeForResponse([node("root", [{ entry: imageEntry, children: [rep] }])]);
  assert.equal(projected[0].children[0].branchPreview.text, "[image]");
});

test("multiple roots are all kept", () => {
  const projected = projectTreeForResponse([node("r1"), node("r2")]);
  assert.deepEqual(projected.map((n) => n.entry.id), ["r1", "r2"]);
});

test("a single-child cycle is dropped instead of hanging", () => {
  const a = node("a");
  const b = node("b", [a]);
  a.children = [b];
  const root = node("root", [a]);
  const beforeChildren = root.children;
  const projected = projectTreeForResponse([root]);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].entry.id, "root");
  assert.equal(projected[0].children.length, 0);
  assert.equal(root.children, beforeChildren);
  assert.equal(a.children[0], b);
  assert.equal(b.children[0], a);
});

test("a non-message leaf previews the branch tip, not its first message", () => {
  // Auto-titled sessions append a `session_info` entry after the last reply, so
  // the surviving node of the contracted chain is not a message.
  const info = { entry: infoEntry("info", "Title"), children: [] };
  const root = node("root", [node("mid", [info], "middle message")], "oldest message");
  const projected = projectTreeForResponse([root]);
  const rep = projected[0].children[0];
  assert.equal(rep.entry.type, "session_info");
  assert.equal(rep.branchPreview.text, "middle message");
});
