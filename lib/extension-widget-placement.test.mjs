import assert from "node:assert/strict";
import test from "node:test";

const { splitByPlacement } = await import("./extension-widget-placement.ts");

test("an absent placement stays above the composer", () => {
  assert.deepEqual(splitByPlacement([{ key: "a", lines: ["x"] }]).above.length, 1);
  assert.equal(splitByPlacement([{ key: "a", lines: ["x"] }]).below.length, 0);
});

test("belowEditor widgets are split out, order preserved", () => {
  const split = splitByPlacement([
    { key: "a", lines: ["a"] },
    { key: "b", lines: ["b"], placement: "belowEditor" },
    { key: "c", lines: ["c"], placement: "aboveEditor" },
    { key: "d", lines: ["d"], placement: "belowEditor" },
  ]);
  assert.deepEqual(split.above.map((w) => w.key), ["a", "c"]);
  assert.deepEqual(split.below.map((w) => w.key), ["b", "d"]);
});

test("an unknown placement is treated as above, never dropped", () => {
  const split = splitByPlacement([{ key: "a", lines: ["a"], placement: "sidebar" }]);
  assert.deepEqual(split.above.map((w) => w.key), ["a"]);
  assert.equal(split.below.length, 0);
});

test("empty input yields two empty lists", () => {
  assert.deepEqual(splitByPlacement([]), { above: [], below: [] });
});
