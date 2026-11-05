import assert from "node:assert/strict";
import test from "node:test";

const { isContentBlock, isPaddingBlock } = await import("./content-blocks.ts");

test("isContentBlock accepts any object with a string discriminant", () => {
  assert.equal(isContentBlock({ type: "text", text: "x" }), true);
  assert.equal(isContentBlock({ type: "futureBlockKind" }), true);
});

test("isContentBlock rejects holes, null and non-discriminated values", () => {
  assert.equal(isContentBlock(undefined), false);
  assert.equal(isContentBlock(null), false);
  assert.equal(isContentBlock(42), false);
  assert.equal(isContentBlock("text"), false);
  assert.equal(isContentBlock({}), false);
  assert.equal(isContentBlock({ type: 7 }), false);
});

test("isPaddingBlock only matches the streaming placeholder", () => {
  assert.equal(isPaddingBlock({ type: "text", text: "", padding: true }), true);
  assert.equal(isPaddingBlock({ type: "text", text: "" }), false);
  assert.equal(isPaddingBlock(undefined), false);
});
