import assert from "node:assert/strict";
import test from "node:test";

const { safeStringify } = await import("./safe-json.ts");

function nestObject(depth, leaf) {
  let value = leaf;
  for (let i = 0; i < depth; i += 1) value = { a: value };
  return value;
}

function expectObject(depth, leafJson) {
  return `${'{"a":'.repeat(depth)}${leafJson}${"}".repeat(depth)}`;
}

test("mixed values match JSON.stringify", () => {
  const value = {
    a: [1, { b: [true, null, "hi\"\\"] }],
    c: "line\n",
    d: { empty: {}, none: [] },
    f: Number.NaN,
  };
  assert.equal(safeStringify(value), JSON.stringify(value));
});

test("deep trees match JSON.stringify and still finish past its stack limit", () => {
  for (const depth of [2000, 5000]) {
    const leaf = { n: 1, s: "x" };
    const value = nestObject(depth, leaf);
    const expected = expectObject(depth, JSON.stringify(leaf));
    const started = Date.now();
    const out = safeStringify(value);
    assert.ok(Date.now() - started < 2000, `depth ${depth} took too long`);
    assert.equal(out, expected);
    try {
      assert.equal(out, JSON.stringify(value));
    } catch (error) {
      assert.ok(error instanceof RangeError, `depth ${depth}`);
    }
  }

  const arrayDepth = 5000;
  let arrayValue = 1;
  for (let i = 0; i < arrayDepth; i += 1) arrayValue = [arrayValue];
  const arrayExpected = `${"[".repeat(arrayDepth)}1${"]".repeat(arrayDepth)}`;
  assert.equal(safeStringify(arrayValue), arrayExpected);
});
