import assert from "node:assert/strict";
import test from "node:test";

const {
  formatRelativeTime, shortenCwd, projectNameFromCwd, jitterMs, backoffMs,
  maxIso, buildSessionTree, containsSession,
} = await import("./session-sidebar-model.ts");

const NOW = Date.parse("2026-10-25T12:00:00Z");
const at = (minsAgo) => new Date(NOW - minsAgo * 60000).toISOString();

test("relative timestamps", () => {
  assert.equal(formatRelativeTime(at(0), NOW), "just now");
  assert.equal(formatRelativeTime(at(5), NOW), "5m ago");
  assert.equal(formatRelativeTime(at(60 * 3), NOW), "3h ago");
  assert.equal(formatRelativeTime(at(60 * 24 * 2), NOW), "2d ago");
  assert.equal(formatRelativeTime("not-a-date", NOW), "");
});

test("cwd shortening keeps the last two segments", () => {
  assert.equal(shortenCwd("/a/b/c/d"), "…/c/d");
  assert.equal(shortenCwd("/a/b"), "/a/b");
  assert.equal(shortenCwd("/home/u/work/repo", "/home/u"), "…/work/repo");
});

test("project name comes from the last segment", () => {
  assert.equal(projectNameFromCwd("/Volumes/data/github/seqyuan/annovibe"), "annovibe");
  assert.equal(projectNameFromCwd("/Volumes/data/github/seqyuan/annovibe/"), "annovibe");
  assert.equal(projectNameFromCwd("C:\\work\\proj"), "proj");
  assert.equal(projectNameFromCwd(""), "No Project");
});

test("jitter stays within ±20% and backoff is bounded", () => {
  assert.equal(jitterMs(1000, () => 0), 800);
  assert.equal(jitterMs(1000, () => 1), 1200);
  assert.equal(jitterMs(1000, () => 0.5), 1000);
  assert.equal(backoffMs(0, () => 1), 250);
  assert.equal(backoffMs(9, () => 1), 2000);
});

test("maxIso ignores nulls", () => {
  assert.equal(maxIso(null, null), null);
  assert.equal(maxIso("2026-01-01T00:00:00Z", null), "2026-01-01T00:00:00Z");
  assert.equal(maxIso("2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"), "2026-02-01T00:00:00Z");
});

// `origin` is mandatory on SessionInfo because `buildSessionTree` only draws an
// edge for a real fork (a subagent child may carry `parentSessionId` too).
const session = (id, parentSessionId, modified) => ({
  id,
  parentSessionId,
  modified,
  origin: parentSessionId ? "fork" : "root",
});

test("builds a fork tree and sorts by modified desc", () => {
  const tree = buildSessionTree([
    session("root", undefined, "2026-10-01T00:00:00Z"),
    session("a", "root", "2026-10-02T00:00:00Z"),
    session("b", "root", "2026-10-03T00:00:00Z"),
    session("a1", "a", "2026-10-04T00:00:00Z"),
  ]);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].session.id, "root");
  assert.deepEqual(tree[0].children.map((c) => c.session.id), ["b", "a"]);
  assert.deepEqual(tree[0].children[1].children.map((c) => c.session.id), ["a1"]);
});

test("missing ancestors promote children to roots", () => {
  const tree = buildSessionTree([session("orphan", "gone", "2026-10-05T00:00:00Z")]);
  assert.deepEqual(tree.map((n) => n.session.id), ["orphan"]);
});

test("parent cycles do not loop forever", () => {
  const tree = buildSessionTree([
    session("x", "y", "2026-10-01T00:00:00Z"),
    session("y", "x", "2026-10-02T00:00:00Z"),
  ]);
  assert.equal(tree.length, 2);
});

test("containsSession walks the subtree", () => {
  const tree = buildSessionTree([
    session("root", undefined, "2026-10-01T00:00:00Z"),
    session("child", "root", "2026-10-02T00:00:00Z"),
  ]);
  assert.equal(containsSession(tree[0], "child"), true);
  assert.equal(containsSession(tree[0], "nope"), false);
  assert.equal(containsSession(tree[0], null), false);
});
