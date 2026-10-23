import assert from "node:assert/strict";
import test from "node:test";

const { resolveModelScope } = await import("./model-scope.ts");

const models = [
  { provider: "anthropic", id: "claude-sonnet-4" },
  { provider: "anthropic", id: "claude-opus-4" },
  { provider: "openai", id: "gpt-5" },
  { provider: "local", id: "llama-3" },
];

test("no patterns keeps every model", () => {
  const result = resolveModelScope(models, undefined);
  assert.deepEqual(result.visible, models);
  assert.deepEqual(result.warnings, []);
});

test("exact provider/model match", () => {
  const result = resolveModelScope(models, ["openai/gpt-5"]);
  assert.deepEqual(result.visible, [{ provider: "openai", id: "gpt-5" }]);
});

test("bare model id matches across providers", () => {
  const result = resolveModelScope(models, ["gpt-5"]);
  assert.deepEqual(result.visible, [{ provider: "openai", id: "gpt-5" }]);
});

test("glob matches provider namespace", () => {
  const result = resolveModelScope(models, ["anthropic/*"]);
  assert.deepEqual(result.visible.map((m) => m.id), ["claude-sonnet-4", "claude-opus-4"]);
});

test("thinking suffix pins the level without changing the match", () => {
  const result = resolveModelScope(models, ["anthropic/*:high"]);
  assert.deepEqual(result.visible.map((m) => m.id), ["claude-sonnet-4", "claude-opus-4"]);
  assert.deepEqual(result.thinkingLevelPins, {
    "anthropic:claude-sonnet-4": "high",
    "anthropic:claude-opus-4": "high",
  });
});

test("fuzzy subsequence matching follows the CLI behaviour", () => {
  const result = resolveModelScope(models, ["claudesonnet"]);
  assert.deepEqual(result.visible, [{ provider: "anthropic", id: "claude-sonnet-4" }]);
});

test("unmatched patterns fall back to every model and warn", () => {
  const result = resolveModelScope(models, ["does-not-exist"]);
  assert.deepEqual(result.visible, models);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /matched no model/);
});

test("valid and invalid patterns combine", () => {
  const result = resolveModelScope(models, ["openai/*", "typo/*"]);
  assert.deepEqual(result.visible, [{ provider: "openai", id: "gpt-5" }]);
  assert.equal(result.warnings.length, 1);
});
