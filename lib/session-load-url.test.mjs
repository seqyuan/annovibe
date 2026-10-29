import assert from "node:assert/strict";
import test from "node:test";

const {
  classifySessionRead,
  sessionFetchPath,
  decideSessionLoadMerge,
  replaceFetchLimit,
} = await import("./session-load-url.ts");

test("mount uses the existing limit/offset window plus includeState", () => {
  const path = sessionFetchPath("sess 1", "mount");
  assert.match(path, /^\/api\/sessions\/sess%201\?/);
  assert.match(path, /(?:^|[?&])includeState(?:&|$)/);
  assert.match(path, /(?:^|[?&])limit=50(?:&|$)/);
  assert.match(path, /(?:^|[?&])offset=0(?:&|$)/);
  assert.match(path, /deferThinking=1/);
  assert.match(path, /deferMedia=1/);
  assert.equal(path.includes("tail="), false);
});

test("mount covers an already-expanded window hint", () => {
  assert.match(sessionFetchPath("abc", "mount", 120), /limit=120/);
  assert.match(sessionFetchPath("abc", "mount", 250), /limit=200/);
});

test("classify keeps today's full reads", () => {
  assert.equal(classifySessionRead({ infoOnly: true, includeState: false, treeViewFull: false, limit: 50 }), "info");
  assert.equal(classifySessionRead({ infoOnly: true, includeState: true, treeViewFull: false, limit: 50 }), "tail");
  assert.equal(classifySessionRead({ infoOnly: false, includeState: true, treeViewFull: true, limit: 50 }), "raw-tree");
  assert.equal(classifySessionRead({ infoOnly: false, includeState: true, treeViewFull: false, limit: 50 }), "tail");
  assert.equal(classifySessionRead({ infoOnly: false, includeState: false, treeViewFull: false, limit: 0 }), "full");
  assert.equal(classifySessionRead({ infoOnly: false, includeState: false, treeViewFull: false, limit: Number.NaN }), "full");
});

test("page fetches stay on limit/offset and never invent a tail param", () => {
  const path = sessionFetchPath("abc", "page", 62);
  assert.match(path, /limit=50/);
  assert.match(path, /offset=62/);
  assert.equal(path.includes("includeState"), false);
  assert.equal(path.includes("tail="), false);
});

test("replace mode covers the loaded window and clamps past the hard cap", () => {
  assert.equal(replaceFetchLimit(105), 105);
  assert.equal(replaceFetchLimit(250), 200);
  assert.match(sessionFetchPath("abc", "replace", 105), /limit=105/);
  assert.match(sessionFetchPath("abc", "replace", 250), /limit=200/);
  assert.equal(
    decideSessionLoadMerge({ replace: true, includeState: false, loadedEarlier: true, missingLiveEntry: false }),
    "replace",
  );
});
