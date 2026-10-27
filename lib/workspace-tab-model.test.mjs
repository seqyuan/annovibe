import assert from "node:assert/strict";
import test from "node:test";

const { withTab, withoutTab, activeTabAfterClose, FILES_TAB_ID } = await import("./workspace-tab-model.ts");

const a = { id: "file:/a.ts", filePath: "/a.ts" };
const b = { id: "file:/b.ts", filePath: "/b.ts" };

test("withTab appends a new tab once", () => {
  const once = withTab([], a);
  assert.deepEqual(once.map((t) => t.id), ["file:/a.ts"]);
  const twice = withTab(once, a);
  assert.equal(twice, once, "re-opening the same file keeps the same array");
  assert.deepEqual(withTab(once, b).map((t) => t.id), ["file:/a.ts", "file:/b.ts"]);
});

test("withoutTab removes only the target", () => {
  assert.deepEqual(withoutTab([a, b], a.id).map((t) => t.id), ["file:/b.ts"]);
});

test("closing an inactive tab keeps the active tab", () => {
  assert.equal(activeTabAfterClose([a, b], a.id, b.id), b.id);
});

test("closing the active tab falls back to the previous file tab", () => {
  assert.equal(activeTabAfterClose([a, b], b.id, b.id), a.id);
});

test("closing the last file tab returns to the Files tab", () => {
  assert.equal(activeTabAfterClose([a], a.id, a.id), FILES_TAB_ID);
});

test("an unknown fallback id is still used when nothing remains", () => {
  assert.equal(activeTabAfterClose([a], a.id, a.id, "tools"), "tools");
});
