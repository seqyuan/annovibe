import assert from "node:assert/strict";
import test from "node:test";

const {
  applyVisibilityToggle,
  materializeVisibilityPatterns,
  visibilityModelKey,
  isExplicitPatternList,
} = await import("./model-visibility.ts");

const MODELS = [
  { provider: "alpha", id: "alpha-fast" },
  { provider: "alpha", id: "alpha-pro" },
  { provider: "beta", id: "beta-fast" },
];

const allKeys = () => new Set(MODELS.map(visibilityModelKey));

test("visibilityModelKey uses provider/id", () => {
  assert.equal(visibilityModelKey({ provider: "alpha", id: "alpha-fast" }), "alpha/alpha-fast");
});

test("materialize: visible set becomes explicit provider/id patterns in model order", () => {
  const visible = new Set(["alpha/alpha-fast", "beta/beta-fast"]);
  assert.deepEqual(
    materializeVisibilityPatterns(MODELS, visible, {}),
    ["alpha/alpha-fast", "beta/beta-fast"],
  );
});

test("materialize keeps thinking-level pins as provider/id:level", () => {
  const visible = allKeys();
  const patterns = materializeVisibilityPatterns(MODELS, visible, { "alpha:alpha-pro": "high" });
  assert.deepEqual(patterns, ["alpha/alpha-fast", "alpha/alpha-pro:high", "beta/beta-fast"]);
});

test("materialize never emits a pin for a hidden model", () => {
  const visible = new Set(["alpha/alpha-fast"]);
  const patterns = materializeVisibilityPatterns(MODELS, visible, { "alpha:alpha-pro": "high" });
  assert.deepEqual(patterns, ["alpha/alpha-fast"]);
});

test("toggle off: hides one model (explicit list, other models kept)", () => {
  const result = applyVisibilityToggle({
    models: MODELS,
    visibleKeys: allKeys(),
    pins: {},
    key: "alpha/alpha-pro",
    visible: false,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.patterns, ["alpha/alpha-fast", "beta/beta-fast"]);
});

test("toggle on: adds a hidden model back", () => {
  const visible = new Set(["alpha/alpha-fast", "beta/beta-fast"]);
  const result = applyVisibilityToggle({
    models: MODELS,
    visibleKeys: visible,
    pins: {},
    key: "alpha/alpha-pro",
    visible: true,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.patterns, ["alpha/alpha-fast", "alpha/alpha-pro", "beta/beta-fast"]);
});

test("hiding the last visible model is refused (last-visible)", () => {
  const visible = new Set(["alpha/alpha-fast"]);
  const result = applyVisibilityToggle({
    models: MODELS,
    visibleKeys: visible,
    pins: {},
    key: "alpha/alpha-fast",
    visible: false,
  });
  assert.deepEqual(result, { ok: false, code: "last-visible" });
});

test("unknown key is refused for both directions", () => {
  for (const visible of [true, false]) {
    const result = applyVisibilityToggle({
      models: MODELS,
      visibleKeys: allKeys(),
      pins: {},
      key: "gamma/nope",
      visible,
    });
    assert.deepEqual(result, { ok: false, code: "unknown-model" });
  }
});

test("materialize from the unscoped state (undefined enabledModels -> all visible) enumerates every other model", () => {
  // 无 scope 时可见 = 全部；隐藏一个模型必须开始写显式列表。
  const result = applyVisibilityToggle({
    models: MODELS,
    visibleKeys: allKeys(),
    pins: { "beta:beta-fast": "low" },
    key: "alpha/alpha-fast",
    visible: false,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.patterns, ["alpha/alpha-pro", "beta/beta-fast:low"]);
});

test("toggling an already-hidden model off keeps the explicit list (idempotent)", () => {
  const visible = new Set(["alpha/alpha-fast", "beta/beta-fast"]);
  const result = applyVisibilityToggle({
    models: MODELS,
    visibleKeys: visible,
    pins: {},
    key: "alpha/alpha-pro",
    visible: false,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.patterns, ["alpha/alpha-fast", "beta/beta-fast"]);
});

test("isExplicitPatternList: globs and fuzzy patterns are not explicit", () => {
  assert.equal(isExplicitPatternList(["alpha/alpha-fast", "beta/beta-fast:high"]), true);
  assert.equal(isExplicitPatternList(["anthropic/*", "deepseek/deepseek-v4-pro"]), false);
  assert.equal(isExplicitPatternList(["deepseek"]), false, "bare fuzzy pattern");
  assert.equal(isExplicitPatternList([]), false);
  assert.equal(isExplicitPatternList(null), false);
});
