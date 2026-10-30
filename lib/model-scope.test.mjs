import assert from "node:assert/strict";
import test from "node:test";

// 断言按 **SDK** 的匹配语义写（`resolveModelScopeFromModels`）：
// 非 glob 模式先精确匹配 id / `provider/id`，再按 **子串** 模糊匹配
// （`id.includes` / `name.includes`），不是旧实现的 subsequence。
const { resolveModelScope } = await import("./model-scope.ts");

const models = [
  { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" },
  { provider: "anthropic", id: "claude-opus-4", name: "Claude Opus 4" },
  { provider: "openai", id: "gpt-5", name: "GPT-5" },
  { provider: "local", id: "llama-3", name: "Llama 3" },
];

const ids = (visible) => visible.map((m) => `${m.provider}/${m.id}`);

test("no patterns keeps every model", async () => {
  const result = await resolveModelScope(models, undefined);
  assert.deepEqual(result.visible, models);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.thinkingLevelPins, {});
});

test("exact provider/model match", async () => {
  const result = await resolveModelScope(models, ["openai/gpt-5"]);
  assert.deepEqual(ids(result.visible), ["openai/gpt-5"]);
});

test("bare model id matches across providers", async () => {
  const result = await resolveModelScope(models, ["gpt-5"]);
  assert.deepEqual(ids(result.visible), ["openai/gpt-5"]);
});

test("glob matches provider namespace", async () => {
  const result = await resolveModelScope(models, ["anthropic/*"]);
  assert.deepEqual(ids(result.visible), ["anthropic/claude-sonnet-4", "anthropic/claude-opus-4"]);
});

test("glob keeps the input order instead of the pattern order", async () => {
  const result = await resolveModelScope(models, ["local/*", "anthropic/*"]);
  assert.deepEqual(ids(result.visible), [
    "anthropic/claude-sonnet-4",
    "anthropic/claude-opus-4",
    "local/llama-3",
  ]);
});

test("thinking suffix pins the level without changing the match", async () => {
  const result = await resolveModelScope(models, ["anthropic/*:high"]);
  assert.deepEqual(ids(result.visible), ["anthropic/claude-sonnet-4", "anthropic/claude-opus-4"]);
  assert.deepEqual(result.thinkingLevelPins, {
    "anthropic:claude-sonnet-4": "high",
    "anthropic:claude-opus-4": "high",
  });
});

test("thinking suffix on a bare id is collected as a pin", async () => {
  const result = await resolveModelScope(models, ["claude-sonnet-4:high"]);
  assert.deepEqual(ids(result.visible), ["anthropic/claude-sonnet-4"]);
  assert.deepEqual(result.thinkingLevelPins, { "anthropic:claude-sonnet-4": "high" });
});

test("fuzzy matching is a substring match on id or name (SDK semantics)", async () => {
  // 旧实现用 subsequence，"claudesonnet" 能命中；SDK 只做子串，命不中。
  const miss = await resolveModelScope(models, ["claudesonnet"]);
  assert.deepEqual(ids(miss.visible), ids(models));
  assert.equal(miss.warnings.length, 1);
  assert.match(miss.warnings[0], /No models match pattern/);

  const byId = await resolveModelScope(models, ["sonnet"]);
  assert.deepEqual(ids(byId.visible), ["anthropic/claude-sonnet-4"]);

  const byName = await resolveModelScope(models, ["Claude Opus"]);
  assert.deepEqual(ids(byName.visible), ["anthropic/claude-opus-4"]);
});

test("ambiguous bare id warns and keeps every candidate visible", async () => {
  const duplicated = [
    { provider: "anthropic", id: "gpt-5", name: "GPT-5" },
    { provider: "openai", id: "gpt-5", name: "GPT-5" },
    { provider: "local", id: "llama-3", name: "Llama 3" },
  ];
  const result = await resolveModelScope(duplicated, ["gpt-5"]);
  assert.deepEqual(ids(result.visible), ["anthropic/gpt-5", "openai/gpt-5"]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /matches several providers/);
  // provider/id 消歧后不再有 warning
  const scoped = await resolveModelScope(duplicated, ["openai/gpt-5"]);
  assert.deepEqual(ids(scoped.visible), ["openai/gpt-5"]);
  assert.deepEqual(scoped.warnings, []);
});

test("unmatched patterns fall back to every model and warn", async () => {
  const result = await resolveModelScope(models, ["does-not-exist"]);
  assert.deepEqual(result.visible, models);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /matched no model|No models match pattern/);
});

test("valid and invalid patterns combine", async () => {
  const result = await resolveModelScope(models, ["openai/*", "typo/*"]);
  assert.deepEqual(ids(result.visible), ["openai/gpt-5"]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /typo\/\*/);
});

test("invalid thinking level is reported but the model still resolves", async () => {
  const result = await resolveModelScope(models, ["gpt-5:haute"]);
  assert.deepEqual(ids(result.visible), ["openai/gpt-5"]);
  assert.deepEqual(result.thinkingLevelPins, {});
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /Invalid thinking level/);
});
