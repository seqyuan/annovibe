import assert from "node:assert/strict";
import test from "node:test";

const { filterModelGroups } = await import("./model-menu-filter.ts");

const groups = [
  {
    provider: "anthropic",
    options: [
      { name: "Claude Sonnet 4", modelId: "claude-sonnet-4" },
      { name: "Claude Opus 4", modelId: "claude-opus-4" },
    ],
  },
  {
    provider: "openai",
    options: [{ name: "GPT-5", modelId: "gpt-5" }],
  },
];

test("matches the display name", () => {
  const result = filterModelGroups(groups, "sonnet");
  assert.equal(result.length, 1);
  assert.equal(result[0].provider, "anthropic");
  assert.deepEqual(result[0].options.map((o) => o.modelId), ["claude-sonnet-4"]);
});

test("matches the model id case-insensitively", () => {
  const result = filterModelGroups(groups, "GPT");
  assert.deepEqual(result, [
    { provider: "openai", options: [{ name: "GPT-5", modelId: "gpt-5" }] },
  ]);
});

test("does not match the provider name", () => {
  assert.deepEqual(filterModelGroups(groups, "anthropic"), []);
});

test("empty query returns the input array untouched", () => {
  assert.equal(filterModelGroups(groups, ""), groups);
  assert.equal(filterModelGroups(groups, "   "), groups);
});

test("no match drops every group", () => {
  assert.deepEqual(filterModelGroups(groups, "llama"), []);
});

test("groups keep their own options only", () => {
  const result = filterModelGroups(groups, "claude");
  assert.equal(result.length, 1);
  assert.equal(result[0].options.length, 2);
});
