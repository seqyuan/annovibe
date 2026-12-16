import test from "node:test";
import assert from "node:assert/strict";
import {
  draftFromCatalog,
  draftToModelEntry,
  normalizeModelIdRows,
  resolveWizardTarget,
  resolveWizardApiKey,
  NO_AUTH_PLACEHOLDER_KEY,
  mergeWizardModels,
  formatTokenCount,
  wizardSummaryLine,
  PI_DEFAULT_CONTEXT_WINDOW,
  PI_DEFAULT_MAX_TOKENS,
} from "./model-wizard.ts";

const DS_META = {
  reasoning: true,
  thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
  contextWindow: 1000000,
  maxTokens: 384000,
  input: ["text", "image"],
};

test("catalog draft carries explicit values — the summary can never lie about defaults", () => {
  const draft = draftFromCatalog("deepseek-v4-flash", DS_META);
  assert.equal(draft.contextWindow, 1000000);
  assert.equal(draft.maxTokens, 384000);
  assert.equal(draft.reasoning, true);
  assert.equal(draft.image, true);
  assert.equal(draft.fromCatalog, true);
  assert.deepEqual(draft.thinkingLevelMap, DS_META.thinkingLevelMap);
});

test("unknown model falls back to pi's REAL defaults (128000/16384), not a guessed 1M", () => {
  const draft = draftFromCatalog("mystery", undefined);
  assert.equal(draft.contextWindow, PI_DEFAULT_CONTEXT_WINDOW);
  assert.equal(draft.maxTokens, PI_DEFAULT_MAX_TOKENS);
  assert.equal(draft.reasoning, false);
  assert.equal(draft.image, false);
  assert.equal(draft.fromCatalog, false);
  assert.equal(draft.thinkingLevelMap, undefined);
});

test("preset compat lands on the draft; catalog map is copied, not shared", () => {
  const compat = { thinkingFormat: "deepseek" };
  const draft = draftFromCatalog("x", DS_META, compat);
  assert.deepEqual(draft.compat, compat);
  draft.thinkingLevelMap.high = "tampered";
  assert.equal(DS_META.thinkingLevelMap.high, "high");
  draft.compat.thinkingFormat = "tampered";
  assert.equal(compat.thinkingFormat, "deepseek");
});

test("draftToModelEntry writes explicit reasoning:false and omits name when equal to id", () => {
  const entry = draftToModelEntry(draftFromCatalog("mystery", undefined));
  assert.equal(entry.reasoning, false);
  assert.deepEqual(entry.input, ["text"]);
  assert.equal(entry.name, undefined);
  assert.equal(entry.contextWindow, 128000);
  const named = draftToModelEntry({ ...draftFromCatalog("x", DS_META), name: "显示名", image: true });
  assert.equal(named.name, "显示名");
  assert.deepEqual(named.input, ["text", "image"]);
});

test("id rows are trimmed, empties dropped, duplicates removed in order", () => {
  assert.deepEqual(
    normalizeModelIdRows([" a ", "", "b", "a", "  ", "c"]),
    ["a", "b", "c"],
  );
});

test("explicit target name wins; otherwise same baseUrl adopts the existing provider", () => {
  const existing = { "my-relay": { baseUrl: "https://relay.example/v1/" } };
  assert.equal(resolveWizardTarget("my-relay", "https://other.example", existing), "my-relay");
  assert.equal(resolveWizardTarget("fresh", "https://relay.example/v1", existing), "my-relay");
  assert.equal(resolveWizardTarget("fresh", "https://new.example", existing), "fresh");
  // 空 baseUrl 不参与认亲。
  assert.equal(resolveWizardTarget("fresh", "", { a: {} }), "fresh");
});

test("merge skips existing ids instead of overwriting user entries", () => {
  const existing = [{ id: "a", contextWindow: 4096 }];
  const result = mergeWizardModels(existing, [{ id: "a", contextWindow: 1000000 }, { id: "b" }, { id: "" }]);
  assert.equal(result.added, 1);
  assert.deepEqual(result.skippedIds, ["a"]);
  assert.equal(result.models.find((m) => m.id === "a").contextWindow, 4096);
  assert.equal(result.models.length, 2);
});

test("token formatting recognizes binary and decimal K/M, never fakes precision", () => {
  assert.equal(formatTokenCount(1000000), "1M");
  assert.equal(formatTokenCount(1048576), "1M");
  assert.equal(formatTokenCount(200000), "200K");
  assert.equal(formatTokenCount(262144), "256K");
  assert.equal(formatTokenCount(202752), "198K");
});

test("summary line describes exactly what will be written", () => {
  const draft = draftFromCatalog("deepseek-v4-flash", DS_META);
  assert.equal(wizardSummaryLine(draft), "视觉：开 · 思考：开 · 上下文 1M · 最大输出 384K");
  const unknown = draftFromCatalog("mystery", undefined);
  assert.equal(wizardSummaryLine(unknown), "视觉：关 · 思考：关 · 上下文 128K · 最大输出 16K");
});

test("no-auth checkbox swaps in a non-empty placeholder key; otherwise the typed key is trimmed", () => {
  assert.equal(resolveWizardApiKey("  sk-abc  ", false), "sk-abc");
  assert.equal(resolveWizardApiKey("   ", false), "");
  assert.equal(resolveWizardApiKey("sk-typed", true), NO_AUTH_PLACEHOLDER_KEY);
  assert.equal(resolveWizardApiKey("", true), NO_AUTH_PLACEHOLDER_KEY);
  // pi 要求非空 key：占位必须非空且是字面量（不含 $ / ! 这些配置解析前缀）。
  assert.ok(NO_AUTH_PLACEHOLDER_KEY.length > 0);
  assert.doesNotMatch(NO_AUTH_PLACEHOLDER_KEY, /^[$!]/);
});