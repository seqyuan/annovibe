import test from "node:test";
import assert from "node:assert/strict";
import { buildCatalogIdFallback } from "./catalog-model-fallback.ts";

const DS_PRO = { minimal: null, low: null, medium: null, high: "high", max: "max" };
const DS_PRO_QWEN = { off: null, ...DS_PRO };

test("unique id is adopted as-is", () => {
  const map = buildCatalogIdFallback([
    { provider: "deepseek", id: "deepseek-flash", reasoning: true, thinkingLevelMap: { low: "low", high: "high" } },
  ]);
  assert.deepEqual(map.get("deepseek-flash"), { reasoning: true, thinkingLevelMap: { low: "low", high: "high" } });
});

test("identical entries across providers are adopted (kimi on moonshotai + moonshotai-cn)", () => {
  const meta = { reasoning: true, thinkingLevelMap: { off: null, high: "high", max: "max" } };
  const map = buildCatalogIdFallback([
    { provider: "moonshotai", id: "kimi-k3", ...meta },
    { provider: "moonshotai-cn", id: "kimi-k3", ...meta },
  ]);
  assert.deepEqual(map.get("kimi-k3"), meta);
});

test("conflicting maps resolve to the home provider by id prefix (deepseek-v4-pro)", () => {
  const map = buildCatalogIdFallback([
    { provider: "qwen-token-plan-cn", id: "deepseek-v4-pro", reasoning: true, thinkingLevelMap: DS_PRO_QWEN },
    { provider: "deepseek", id: "deepseek-v4-pro", reasoning: true, thinkingLevelMap: DS_PRO },
  ]);
  assert.deepEqual(map.get("deepseek-v4-pro").thinkingLevelMap, DS_PRO);
});

test("family alias resolves glm to zai, exact provider beats the coding-plan variant", () => {
  const zai = { off: "none", minimal: null, low: null, medium: null, high: "high", xhigh: null, max: "max" };
  const map = buildCatalogIdFallback([
    { provider: "qwen-token-plan-cn", id: "glm-5.2", reasoning: true, thinkingLevelMap: { ...zai, off: null } },
    { provider: "zai-coding-cn", id: "glm-5.2", reasoning: true, thinkingLevelMap: { ...zai, off: null } },
    { provider: "zai", id: "glm-5.2", reasoning: true, thinkingLevelMap: zai },
  ]);
  assert.deepEqual(map.get("glm-5.2").thinkingLevelMap, zai);
});

test("family alias resolves kimi to moonshotai when variants disagree", () => {
  const map = buildCatalogIdFallback([
    { provider: "moonshotai-cn", id: "kimi-k9", reasoning: true, thinkingLevelMap: { high: "high" } },
    { provider: "moonshotai", id: "kimi-k9", reasoning: true, thinkingLevelMap: { high: "high", max: "max" } },
  ]);
  assert.deepEqual(map.get("kimi-k9").thinkingLevelMap, { high: "high", max: "max" });
});

test("conflict without a home provider is skipped, never guessed", () => {
  const map = buildCatalogIdFallback([
    { provider: "groq", id: "mystery-model", reasoning: true, thinkingLevelMap: { high: "high" } },
    { provider: "cerebras", id: "mystery-model", reasoning: true, thinkingLevelMap: { low: "low" } },
  ]);
  assert.equal(map.has("mystery-model"), false);
});

test("reasoning disagreement counts as a conflict even with equal maps", () => {
  const map = buildCatalogIdFallback([
    { provider: "groq", id: "mystery-model", reasoning: true },
    { provider: "cerebras", id: "mystery-model", reasoning: false },
  ]);
  assert.equal(map.has("mystery-model"), false);
});

test("returned maps are copies — mutating the result cannot corrupt the catalog entry", () => {
  const source = { provider: "deepseek", id: "deepseek-flash", reasoning: true, thinkingLevelMap: { high: "high" } };
  const map = buildCatalogIdFallback([source]);
  map.get("deepseek-flash").thinkingLevelMap.high = "tampered";
  assert.equal(source.thinkingLevelMap.high, "high");
});

test("empty id entries are ignored", () => {
  const map = buildCatalogIdFallback([{ provider: "deepseek", id: "", reasoning: true }]);
  assert.equal(map.size, 0);
});

test("limits and input ride along for wizard prefill (unique id)", () => {
  const map = buildCatalogIdFallback([
    { provider: "deepseek", id: "deepseek-flash", reasoning: true, contextWindow: 1000000, maxTokens: 384000, input: ["text", "image"] },
  ]);
  const meta = map.get("deepseek-flash");
  assert.equal(meta.contextWindow, 1000000);
  assert.equal(meta.maxTokens, 384000);
  assert.deepEqual(meta.input, ["text", "image"]);
});

test("limits disagreement does NOT create a conflict when reasoning/map agree", () => {
  // token-plan 订阅的窗口与官方不同是常态；若计入冲突，本能修复的 id 会被拖进跳过分支。
  const map = buildCatalogIdFallback([
    { provider: "moonshotai", id: "kimi-k2.6", reasoning: true, contextWindow: 262144, maxTokens: 262144 },
    { provider: "moonshotai-cn", id: "kimi-k2.6", reasoning: true, contextWindow: 262144, maxTokens: 98304 },
  ]);
  assert.equal(map.has("kimi-k2.6"), true);
  // 一致分支取第一条（目录顺序），不猜哪个窗口「更对」。
  assert.equal(map.get("kimi-k2.6").maxTokens, 262144);
});

test("on conflict the home provider's limits win too", () => {
  const map = buildCatalogIdFallback([
    { provider: "qwen-token-plan-cn", id: "deepseek-v4-pro", reasoning: true, thinkingLevelMap: { off: null, high: "high", max: "max" }, contextWindow: 1000000, maxTokens: 384000 },
    { provider: "deepseek", id: "deepseek-v4-pro", reasoning: true, thinkingLevelMap: { high: "high", max: "max" }, contextWindow: 1000000, maxTokens: 384000, input: ["text"] },
  ]);
  const meta = map.get("deepseek-v4-pro");
  assert.deepEqual(meta.thinkingLevelMap, { high: "high", max: "max" });
  assert.deepEqual(meta.input, ["text"]);
});

test("returned input arrays are copies", () => {
  const source = { provider: "deepseek", id: "x", input: ["text", "image"] };
  const map = buildCatalogIdFallback([source]);
  map.get("x").input.push("audio");
  assert.deepEqual(source.input, ["text", "image"]);
});