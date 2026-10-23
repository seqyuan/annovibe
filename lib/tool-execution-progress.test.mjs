import assert from "node:assert/strict";
import test from "node:test";

const { getToolExecutionProgress } = await import("./tool-execution-progress.ts");

test("returns the last non-empty text line", () => {
  const progress = getToolExecutionProgress({
    content: [
      { type: "text", text: "loading sample\nreading 1200 cells\n\ndone chunk" },
      { type: "image", data: "…" },
    ],
  });
  assert.equal(progress, "done chunk");
});

test("normalizes whitespace and ignores non-text blocks", () => {
  assert.equal(
    getToolExecutionProgress({ content: [{ type: "text", text: "  a\t b   c  " }] }),
    "a b c",
  );
  assert.equal(getToolExecutionProgress({ content: [{ type: "image" }] }), null);
});

test("truncates very long progress from the tail", () => {
  const long = "x".repeat(900);
  const progress = getToolExecutionProgress({ content: [{ type: "text", text: long }] });
  assert.equal(progress.length, 500);
  assert.ok(progress.startsWith("..."));
  assert.ok(progress.endsWith("x"));
});

test("malformed partial results yield null", () => {
  assert.equal(getToolExecutionProgress(null), null);
  assert.equal(getToolExecutionProgress("text"), null);
  assert.equal(getToolExecutionProgress({ content: "text" }), null);
});
