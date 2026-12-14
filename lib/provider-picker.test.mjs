import test from "node:test";
import assert from "node:assert/strict";
import {
  FEATURED_PROVIDER_IDS,
  BAILIAN_PRESET,
  filterPickerProviders,
  bailianCardMatches,
} from "./provider-picker.ts";

const p = (id, displayName = id) => ({ id, displayName });

// 全量列表模拟 SDK 目录的一个子集：精选 + 大量长尾。
const ALL = [
  p("groq"), p("anthropic", "Anthropic"), p("cerebras"), p("deepseek", "DeepSeek"),
  p("openai", "OpenAI"), p("mistral"), p("google", "Google"), p("moonshotai", "Moonshot AI"),
  p("moonshotai-cn", "Moonshot AI (CN)"), p("zai", "Z.ai"), p("together"), p("xai"),
];

test("default view shows only featured providers, in the curated order", () => {
  const got = filterPickerProviders(ALL);
  assert.deepEqual(got.map((x) => x.id), [...FEATURED_PROVIDER_IDS]);
});

test("featured ids absent from the capability list are skipped, never invented", () => {
  const got = filterPickerProviders([p("deepseek"), p("groq")]);
  assert.deepEqual(got.map((x) => x.id), ["deepseek"]);
});

test("search reaches the FULL list, not just the featured subset", () => {
  const got = filterPickerProviders(ALL, { query: "groq" });
  assert.deepEqual(got.map((x) => x.id), ["groq"]);
  // displayName 匹配（大小写不敏感）
  assert.deepEqual(filterPickerProviders(ALL, { query: "MOONSHOT" }).map((x) => x.id), ["moonshotai", "moonshotai-cn"]);
});

test("showAll returns every provider without a query", () => {
  const got = filterPickerProviders(ALL, { showAll: true });
  assert.equal(got.length, ALL.length);
});

test("search wins over showAll and stays a filter, not the full list", () => {
  const got = filterPickerProviders(ALL, { query: "zai", showAll: true });
  assert.deepEqual(got.map((x) => x.id), ["zai"]);
});

test("blank / whitespace query behaves like no query", () => {
  assert.deepEqual(filterPickerProviders(ALL, { query: "   " }).map((x) => x.id), [...FEATURED_PROVIDER_IDS]);
});

test("bailian preset is the dashscope compatible-mode endpoint, not a qwen token plan", () => {
  assert.equal(BAILIAN_PRESET.providerName, "bailian");
  assert.equal(BAILIAN_PRESET.baseUrl, "https://dashscope.aliyuncs.com/compatible-mode/v1");
});

test("bailian card matches Chinese and English queries, rejects unrelated ones", () => {
  for (const q of ["", "bai", "百炼", "百炼平台", "dash", "阿里云", "aliyun"]) {
    assert.equal(bailianCardMatches(q), true, `query ${q}`);
  }
  for (const q of ["groq", "openai", "moonshot"]) {
    assert.equal(bailianCardMatches(q), false, `query ${q}`);
  }
});