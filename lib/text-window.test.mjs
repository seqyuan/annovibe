import assert from "node:assert/strict";
import test from "node:test";

const { countLines, scanWindows, sliceHead, sliceTail } = await import("./text-window.ts");

test("countLines treats an empty string as one line", () => {
  assert.equal(countLines(""), 1);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\nb"), 2);
  assert.equal(countLines("a\nb\n"), 3);
});

test("sliceHead keeps whole lines", () => {
  assert.equal(sliceHead("a\nb\nc\n", 2, 1000), "a\nb\n");
  assert.equal(sliceHead("a\nb\nc", 2, 1000), "a\nb\n");
  assert.equal(sliceHead("a\nb", 5, 1000), "a\nb");
  assert.equal(sliceHead("a\nb\nc", 0, 1000), "");
});

test("sliceHead caps by characters even mid-line", () => {
  assert.equal(sliceHead("abcdef\nghij", 2, 4), "abcd");
  assert.equal(sliceHead("abcdef\nghij", 2, 100), "abcdef\nghij");
});

test("scanWindows keeps a short string whole", () => {
  assert.deepEqual(scanWindows("abcdef", 10), ["abcdef"]);
  assert.deepEqual(scanWindows("", 10, { tail: true, overlap: 4 }), [""]);
});

test("scanWindows without a tail is the head only", () => {
  assert.deepEqual(scanWindows("abcdefghij", 4), ["abcd"]);
});

test("scanWindows scans the whole string when the windows meet", () => {
  assert.deepEqual(scanWindows("abcdefghij", 4, { tail: true, overlap: 2 }), ["abcdefghij"]);
});

test("scanWindows returns a head and an overlapping tail when a gap remains", () => {
  const text = "abcdefghijklmnopqrstuvwxyz"; // 26
  assert.deepEqual(scanWindows(text, 4, { tail: true, overlap: 2 }), ["abcd", text.slice(20)]);
});

test("sliceTail returns the tail and handles the boundary", () => {
  assert.equal(sliceTail("abcdef", 3), "def");
  assert.equal(sliceTail("abc", 3), "abc");
  assert.equal(sliceTail("abc", 10), "abc");
  assert.equal(sliceTail("", 5), "");
});
