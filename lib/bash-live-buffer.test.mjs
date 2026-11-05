import assert from "node:assert/strict";
import test from "node:test";

const { appendCapped, MAX_LIVE_BASH_CHARS } = await import("./bash-live-buffer.ts");

test("under the cap the text is untouched", () => {
  const result = appendCapped("abc", "def", 100);
  assert.deepEqual(result, { text: "abcdef", truncated: false });
});

test("the tail is kept and the cut is announced", () => {
  const result = appendCapped("a".repeat(80), "b".repeat(80), 100);
  assert.equal(result.truncated, true);
  assert.match(result.text, /truncated/);
  // What survives is the TAIL: only "b" bytes, none of the older "a" output.
  const payload = result.text.split("\n").slice(1).join("\n");
  assert.match(payload, /^b+$/, "the newest output must survive, the oldest must not");
  assert.ok(payload.length > 50);
  assert.ok(result.text.length <= 100, `len=${result.text.length}`);
});

test("one oversized chunk is cut in place", () => {
  const result = appendCapped("", "x".repeat(10_000), 500);
  assert.equal(result.truncated, true);
  assert.ok(result.text.length <= 500);
});

test("repeated appends stay bounded", () => {
  let text = "";
  for (let i = 0; i < 500; i += 1) text = appendCapped(text, "line of output\n".repeat(100)).text;
  assert.ok(text.length <= MAX_LIVE_BASH_CHARS, `len=${text.length}`);
});

test("an empty chunk is a no-op", () => {
  assert.deepEqual(appendCapped("keep", ""), { text: "keep", truncated: false });
});

test("a zero cap degrades to the marker only", () => {
  const result = appendCapped("keep", "more", 0);
  assert.equal(result.truncated, true);
  assert.ok(result.text.length > 0);
});
