import assert from "node:assert/strict";
import test from "node:test";

const {
  classifySessionRead,
  sessionFetchPath,
  decideSessionLoadMerge,
  replaceFetchLimit,
  adoptSessionLeaf,
  decideLeafReload,
  leafIdForSessionFetch,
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

test("a pinned leaf that is not the file tip is kept and the page must not replace it", () => {
  assert.equal(leafIdForSessionFetch("side:extra:0"), "side");
  assert.equal(leafIdForSessionFetch(null), null);
  assert.equal(leafIdForSessionFetch(""), null);
  assert.deepEqual(decideLeafReload("side:extra:0"), { requestLeafId: "side" });
  assert.deepEqual(decideLeafReload(null), { requestLeafId: null });

  const kept = adoptSessionLeaf({ pinnedLeafId: "side", responseLeafId: "tip" });
  assert.equal(kept.leafId, "side");
  assert.equal(kept.replaceMessages, false);
  assert.equal(kept.nextPin, "side");

  const same = adoptSessionLeaf({ pinnedLeafId: "side:extra:1", responseLeafId: "side" });
  assert.equal(same.leafId, "side");
  assert.equal(same.replaceMessages, true);
  assert.equal(same.nextPin, "side");
});

test("no pin follows the response leaf, including the tip after a successful send clears the pin", () => {
  const linear = adoptSessionLeaf({ pinnedLeafId: null, responseLeafId: "tip" });
  assert.deepEqual(linear, { leafId: "tip", replaceMessages: true, nextPin: null });

  const afterSend = adoptSessionLeaf({ pinnedLeafId: null, responseLeafId: "tip2" });
  assert.equal(afterSend.replaceMessages, true);
  assert.equal(afterSend.leafId, "tip2");
  assert.equal(afterSend.nextPin, null);

  const empty = adoptSessionLeaf({ pinnedLeafId: null, responseLeafId: null });
  assert.equal(empty.leafId, null);
  assert.equal(empty.replaceMessages, true);
  assert.equal(empty.nextPin, null);
});

test("replaceFetchLimit still clamps to 200", () => {
  assert.equal(replaceFetchLimit(40), 50);
  assert.equal(replaceFetchLimit(105), 105);
  assert.equal(replaceFetchLimit(250), 200);
});

test("session fetch asks for the pinned leaf, strips :extra:, and still clamps replace to 200", () => {
  const pinned = decideLeafReload("side:extra:1");
  assert.equal(pinned.requestLeafId, "side");
  const replaced = sessionFetchPath("abc", "replace", 80, pinned.requestLeafId);
  assert.match(replaced, /limit=80/);
  assert.match(replaced, /offset=0/);
  assert.match(replaced, /leafId=side(?:&|$)/);
  assert.equal(replaced.includes("extra"), false);

  const clamped = sessionFetchPath("abc", "replace", 250, "side");
  assert.match(clamped, /limit=200/);
  assert.match(clamped, /leafId=side(?:&|$)/);

  const mounted = sessionFetchPath("abc", "mount", 40, "side");
  assert.match(mounted, /includeState/);
  assert.match(mounted, /limit=50/);
  assert.match(mounted, /leafId=side(?:&|$)/);

  const page = sessionFetchPath("abc", "page", 60, "side");
  assert.match(page, /limit=50/);
  assert.match(page, /offset=60/);
  assert.match(page, /leafId=side(?:&|$)/);

  const tip = sessionFetchPath("abc", "page", 0, decideLeafReload(null).requestLeafId);
  assert.equal(tip.includes("leafId="), false);
  assert.match(tip, /limit=50/);
  assert.match(tip, /offset=0/);
});

test("a pending placeholder is omitted from the session leaf query", () => {
  assert.equal(leafIdForSessionFetch("pending:local-1"), null);
  const path = sessionFetchPath("abc", "replace", 50, "pending:local-1");
  assert.equal(path.includes("leafId="), false);
  assert.match(path, /limit=50/);
});
