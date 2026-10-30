import assert from "node:assert/strict";
import test from "node:test";

const { formatTokenCount } = await import("./format-tokens.ts");

test("millions keep one decimal so the readout width stays stable", () => {
  assert.equal(formatTokenCount(1_048_576), "1.0M");
  assert.equal(formatTokenCount(1_500_000), "1.5M");
  assert.equal(formatTokenCount(1_000_000), "1.0M");
});

test("thousands round to whole k", () => {
  assert.equal(formatTokenCount(200_000), "200k");
  assert.equal(formatTokenCount(32_000), "32k");
  assert.equal(formatTokenCount(1000), "1k");
});

test("small values pass through unchanged", () => {
  assert.equal(formatTokenCount(999), "999");
  assert.equal(formatTokenCount(0), "0");
});
