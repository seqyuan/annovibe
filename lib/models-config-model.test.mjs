import assert from "node:assert/strict";
import test from "node:test";

const {
  normalizeModelToken, looksLikeGpt5Series, hasEncodedThinkingLevel,
  modelPrefersOpenAIResponses, modelUsesNameEncodedThinking,
  withGpt5ResponsesDefaults, hasDeepseekCompat, setDeepseekCompat,
  GPT5_RESPONSES_THINKING_MAP,
} = await import("./models-config-model.ts");

test("token normalisation and GPT-5 detection", () => {
  assert.equal(normalizeModelToken("GPT 5 Pro"), "gpt-5-pro");
  assert.equal(looksLikeGpt5Series("gpt-5"), true);
  assert.equal(looksLikeGpt5Series("openai/gpt-5-codex"), true);
  assert.equal(looksLikeGpt5Series("gpt-5.1-mini"), true);
  assert.equal(looksLikeGpt5Series("gpt-4o"), false);
  assert.equal(looksLikeGpt5Series("mygpt-5"), false);
  assert.equal(looksLikeGpt5Series(undefined), false);
});

test("name-encoded thinking levels", () => {
  assert.equal(hasEncodedThinkingLevel("gpt-5-high"), true);
  assert.equal(hasEncodedThinkingLevel("gpt-5.xhigh"), true);
  assert.equal(hasEncodedThinkingLevel("gpt-5-minimal"), true);
  assert.equal(hasEncodedThinkingLevel("gpt-5"), false);
  assert.equal(hasEncodedThinkingLevel("gpt-5-highish"), false);
});

test("prefers-responses and name-encoded predicates agree with the defaults", () => {
  assert.equal(modelPrefersOpenAIResponses({ id: "gpt-5" }), true);
  assert.equal(modelPrefersOpenAIResponses({ id: "x", name: "GPT-5 Pro" }), true);
  assert.equal(modelUsesNameEncodedThinking({ id: "gpt-5-high" }), true);
  assert.equal(modelUsesNameEncodedThinking({ id: "gpt-5" }), false);
});

test("gpt-5 gets the responses api plus reasoning defaults", () => {
  const out = withGpt5ResponsesDefaults({ id: "gpt-5" });
  assert.equal(out.api, "openai-responses");
  assert.equal(out.reasoning, true);
  assert.deepEqual(out.thinkingLevelMap, GPT5_RESPONSES_THINKING_MAP);
});

test("provider api already responses -> api stays undefined", () => {
  const out = withGpt5ResponsesDefaults({ id: "gpt-5" }, "openai-responses");
  assert.equal(out.api, undefined);
});

test("name-encoded thinking drops reasoning + level map", () => {
  const out = withGpt5ResponsesDefaults({
    id: "gpt-5-high",
    reasoning: true,
    thinkingLevelMap: { high: "high" },
  });
  assert.equal(out.api, "openai-responses");
  assert.equal("reasoning" in out, false);
  assert.equal("thinkingLevelMap" in out, false);
});

test("non gpt-5 models are untouched", () => {
  const model = { id: "claude-sonnet-4", api: "anthropic-messages" };
  assert.deepEqual(withGpt5ResponsesDefaults(model), model);
});

test("deepseek compat toggles without leaking keys", () => {
  const withCompat = setDeepseekCompat({ id: "deepseek-flash" }, true);
  assert.equal(hasDeepseekCompat(withCompat), true);
  assert.equal(withCompat.compat.requiresReasoningContentOnAssistantMessages, true);

  const cleared = setDeepseekCompat({ ...withCompat, compat: { ...withCompat.compat, strict: true } }, false);
  assert.equal(hasDeepseekCompat(cleared), false);
  assert.deepEqual(cleared.compat, { strict: true });

  const emptied = setDeepseekCompat(withCompat, false);
  assert.equal(emptied.compat, undefined);
  assert.equal(setDeepseekCompat({ id: "x" }, false).compat, undefined);
});
