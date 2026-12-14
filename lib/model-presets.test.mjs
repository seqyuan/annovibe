import test from "node:test";
import assert from "node:assert/strict";
import {
  MODEL_PRESETS,
  WIZARD_API_OPTIONS,
  presetById,
  isValidProviderName,
  defaultProviderName,
} from "./model-presets.ts";
import { BAILIAN_PRESET } from "./provider-picker.ts";

test("preset ids are unique and every api is in the editor's option set", () => {
  const ids = MODEL_PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const preset of MODEL_PRESETS) {
    assert.ok(WIZARD_API_OPTIONS.includes(preset.api), `${preset.id}: ${preset.api}`);
  }
  assert.deepEqual([...WIZARD_API_OPTIONS], [
    "openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai",
  ]);
});

test("official baseUrls mirror the SDK catalog shapes (deepseek without /v1, moonshot-cn with)", () => {
  assert.equal(presetById("deepseek").baseUrl, "https://api.deepseek.com");
  assert.equal(presetById("kimi").baseUrl, "https://api.moonshot.cn/v1");
  assert.equal(presetById("glm").baseUrl, "https://open.bigmodel.cn/api/paas/v4");
  assert.equal(presetById("google").baseUrl, "https://generativelanguage.googleapis.com/v1beta");
  assert.equal(presetById("google").api, "google-generative-ai");
});

test("official presets carry no compat — pi auto-detects those endpoints", () => {
  for (const id of ["deepseek", "kimi", "glm", "google"]) {
    assert.equal(presetById(id).compat, undefined, id);
  }
});

test("relay presets have empty baseUrl and explicit thinkingFormat compat", () => {
  const ds = presetById("deepseek-relay");
  assert.equal(ds.baseUrl, "");
  assert.equal(ds.compat.thinkingFormat, "deepseek");
  assert.equal(ds.compat.requiresReasoningContentOnAssistantMessages, true);
  // Moonshot 的思考格式就是 deepseek 格式（目录实测）。
  assert.equal(presetById("kimi-relay").compat.thinkingFormat, "deepseek");
  assert.equal(presetById("glm-relay").compat.thinkingFormat, "zai");
  assert.equal(presetById("anthropic-relay").api, "anthropic-messages");
  assert.equal(presetById("anthropic-relay").baseUrl, "");
});

test("bailian preset is the same dashscope endpoint as the picker card", () => {
  assert.equal(presetById("bailian").baseUrl, BAILIAN_PRESET.baseUrl);
  assert.equal(presetById("bailian").api, "openai-completions");
});

test("preset compat objects are not shared between presets (no cross-mutation)", () => {
  const ds = presetById("deepseek-relay");
  const kimi = presetById("kimi-relay");
  assert.notEqual(ds.compat, kimi.compat);
  const copy = { ...ds.compat, thinkingFormat: "tampered" };
  assert.equal(copy.thinkingFormat, "tampered");
  assert.equal(kimi.compat.thinkingFormat, "deepseek");
  assert.equal(ds.compat.thinkingFormat, "deepseek");
});

test("provider name charset matches the rename rule", () => {
  assert.equal(isValidProviderName("my-relay_01"), true);
  assert.equal(isValidProviderName("我的中转"), false);
  assert.equal(isValidProviderName("a b"), false);
  assert.equal(isValidProviderName(""), false);
});

test("defaultProviderName avoids collisions deterministically", () => {
  assert.equal(defaultProviderName("deepseek", []), "deepseek");
  assert.equal(defaultProviderName("deepseek", ["deepseek"]), "deepseek-1");
  assert.equal(defaultProviderName("deepseek", ["deepseek", "deepseek-1"]), "deepseek-2");
});