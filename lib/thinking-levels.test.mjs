import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { THINKING_LEVELS, COMPOSER_THINKING_LEVELS, THINKING_LEVEL_DESC, isThinkingLevel, composerLevelsFor, fallbackThinkingLevelsFor } =
  await import("./thinking-levels.ts");

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The SDK keeps the canonical list in `dist/core/defaults.js` and does not
 * re-export it from the package root, so parse that file. If the layout moves,
 * fail loudly: this test exists to force a review when the SDK changes levels.
 */
function readSdkLevels() {
  const source = readFileSync(
    join(here, "..", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "core", "defaults.js"),
    "utf8",
  );
  const block = /THINKING_LEVEL_OPTIONS\s*=\s*\[([\s\S]*?)\]/.exec(source);
  assert.ok(block, "THINKING_LEVEL_OPTIONS not found in the SDK defaults.js — re-check the SDK layout");
  return [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

test("level list matches the SDK exactly", () => {
  assert.deepEqual([...THINKING_LEVELS], readSdkLevels());
});

test("composer levels are the SDK levels plus auto", () => {
  assert.deepEqual([...COMPOSER_THINKING_LEVELS], ["auto", ...THINKING_LEVELS]);
});

test("every composer level has a description", () => {
  for (const level of COMPOSER_THINKING_LEVELS) {
    assert.equal(typeof THINKING_LEVEL_DESC[level], "string", `missing description for ${level}`);
    assert.ok(THINKING_LEVEL_DESC[level].length > 0);
  }
});

test("isThinkingLevel rejects the composer-only pseudo level", () => {
  assert.equal(isThinkingLevel("max"), true);
  assert.equal(isThinkingLevel("auto"), false);
  assert.equal(isThinkingLevel("nope"), false);
});

test("composerLevelsFor keeps auto and filters unsupported levels", () => {
  assert.deepEqual(composerLevelsFor(["off", "high", "max"]), ["auto", "off", "high", "max"]);
  assert.deepEqual(composerLevelsFor([]), ["auto"]);
});

test("composerLevelsFor offers everything when the model is unknown", () => {
  assert.deepEqual(composerLevelsFor(null), [...COMPOSER_THINKING_LEVELS]);
  assert.deepEqual(composerLevelsFor(undefined), [...COMPOSER_THINKING_LEVELS]);
});

// ── fallbackThinkingLevelsFor：`/api/models` compat 兜底路径的档位推导 ──
// 语义必须与 pi 的 getSupportedThinkingLevels() 一致（见 lib/thinking-levels.ts）。

test("fallbackThinkingLevelsFor: 非 reasoning 模型只有 off", () => {
  assert.deepEqual(fallbackThinkingLevelsFor({}), ["off"]);
  assert.deepEqual(fallbackThinkingLevelsFor({ reasoning: false }), ["off"]);
  // 非 reasoning 时连 thinkingLevelMap 也不看
  assert.deepEqual(fallbackThinkingLevelsFor({ reasoning: false, thinkingLevelMap: { high: "high" } }), ["off"]);
});

test("fallbackThinkingLevelsFor: reasoning 模型无 thinkingLevelMap 时不给 xhigh / max", () => {
  assert.deepEqual(fallbackThinkingLevelsFor({ reasoning: true }), [
    "off",
    "minimal",
    "low",
    "medium",
    "high",
  ]);
  assert.deepEqual(fallbackThinkingLevelsFor({ reasoning: true, thinkingLevelMap: null }), [
    "off",
    "minimal",
    "low",
    "medium",
    "high",
  ]);
});

test("fallbackThinkingLevelsFor: xhigh 只有存在映射时才出现", () => {
  const without = fallbackThinkingLevelsFor({ reasoning: true, thinkingLevelMap: { high: "high" } });
  assert.equal(without.includes("xhigh"), false);

  const withXhigh = fallbackThinkingLevelsFor({ reasoning: true, thinkingLevelMap: { xhigh: "xhigh" } });
  assert.equal(withXhigh.includes("xhigh"), true);
  assert.equal(withXhigh.includes("max"), false);
});

test("fallbackThinkingLevelsFor: max 有映射时出现（旧实现会永久丢掉 max）", () => {
  const levels = fallbackThinkingLevelsFor({ reasoning: true, thinkingLevelMap: { max: "max" } });
  assert.equal(levels.includes("max"), true);
  assert.deepEqual(levels, ["off", "minimal", "low", "medium", "high", "max"]);
});

test("fallbackThinkingLevelsFor: 映射为 null 的档位被排除", () => {
  const levels = fallbackThinkingLevelsFor({
    reasoning: true,
    thinkingLevelMap: { high: null, max: "max" },
  });
  assert.equal(levels.includes("high"), false);
  assert.equal(levels.includes("max"), true);
  assert.deepEqual(levels, ["off", "minimal", "low", "medium", "max"]);
});
