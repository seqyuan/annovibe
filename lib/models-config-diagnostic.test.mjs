import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const {
  classifyModelsRuntimeError,
  MODELS_JSON_UNREADABLE,
  MODELS_PROVIDER_UNUSABLE,
  MODELS_CONFIG_UNUSABLE,
} = await import("./models-config-diagnostic.ts");

const here = dirname(fileURLToPath(import.meta.url));

// 实测样本（pi-coding-agent 1.7.0，`ModelRuntime.getError()` 原文）。
const SCHEMA_ERROR =
  'Invalid models.json schema:\n  - providers.deepseek.models.0.contextWindow: must be number\n\nFile: /tmp/agent/models.json';
const PARSE_ERROR =
  'Failed to parse models.json: Expected property name or \'}\' in JSON at position 16\n\nFile: /tmp/agent/models.json';
const LOAD_ERROR = "Failed to load models.json: EACCES: permission denied\n\nFile: /tmp/agent/models.json";
const PROVIDER_ERROR =
  'Provider "solo": Provider solo: must specify "baseUrl", "headers", "compat", "modelOverrides", or "models".';
const AVAILABILITY_ERROR = "Availability refresh: fetch failed";

test("没有错误就没有提示", () => {
  assert.equal(classifyModelsRuntimeError(undefined), null);
  assert.equal(classifyModelsRuntimeError(null), null);
  assert.equal(classifyModelsRuntimeError(""), null);
  assert.equal(classifyModelsRuntimeError("   \n "), null);
});

test("整份 models.json 作废的三种形态都归到文件级提示", () => {
  for (const text of [SCHEMA_ERROR, PARSE_ERROR, LOAD_ERROR]) {
    assert.equal(classifyModelsRuntimeError(text), MODELS_JSON_UNREADABLE);
  }
});

test("provider 合成失败是另一句话（文件本身读得出来）", () => {
  assert.equal(classifyModelsRuntimeError(PROVIDER_ERROR), MODELS_PROVIDER_UNUSABLE);
});

test("文件级与 provider 级同时存在时先说文件级", () => {
  assert.equal(
    classifyModelsRuntimeError(`${SCHEMA_ERROR}\n\n${PROVIDER_ERROR}`),
    MODELS_JSON_UNREADABLE,
  );
});

test("只有 availability 抖动时不出提示（列表是好的，不是配置问题）", () => {
  assert.equal(classifyModelsRuntimeError(AVAILABILITY_ERROR), null);
});

test("availability 段落被切掉，不影响前面的配置判定", () => {
  assert.equal(
    classifyModelsRuntimeError(`${SCHEMA_ERROR}\n\n${AVAILABILITY_ERROR}`),
    MODELS_JSON_UNREADABLE,
  );
  assert.equal(
    classifyModelsRuntimeError(`${PROVIDER_ERROR}\n\n${AVAILABILITY_ERROR}`),
    MODELS_PROVIDER_UNUSABLE,
  );
});

test("availability 的错误文本里带 Provider 行也不算配置问题", () => {
  assert.equal(
    classifyModelsRuntimeError(`${AVAILABILITY_ERROR}\nProvider "x": socket hang up`),
    null,
  );
});

test("认不出来的非 availability 错误也要说话（fail-closed）", () => {
  assert.equal(classifyModelsRuntimeError("Something new went wrong"), MODELS_CONFIG_UNUSABLE);
});

test("提示是固定文案：不回显路径，也不回显 SDK 原文", () => {
  for (const message of [MODELS_JSON_UNREADABLE, MODELS_PROVIDER_UNUSABLE, MODELS_CONFIG_UNUSABLE]) {
    assert.ok(message.length > 0);
    assert.ok(!message.includes("/tmp/agent"), message);
    assert.ok(!message.includes("contextWindow"), message);
  }
  const classified = classifyModelsRuntimeError(SCHEMA_ERROR);
  assert.ok(!classified.includes("File:"), classified);
});

/**
 * 分类表靠 SDK 的错误文案前缀识别，而那些文案没有从包根导出。这里对着**装着的**
 * SDK 源码钉住它们：上游改了措辞，这条先红，而不是线上悄悄退回「空菜单 + 无解释」。
 */
test("分类用的前缀仍与装着的 SDK 一致", () => {
  const core = join(here, "..", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "core");
  const modelConfig = readFileSync(join(core, "model-config.js"), "utf8");
  const modelRuntime = readFileSync(join(core, "model-runtime.js"), "utf8");
  for (const marker of ["Failed to load models.json:", "Failed to parse models.json:", "Invalid models.json schema:"]) {
    assert.ok(modelConfig.includes(marker), `SDK model-config.js 不再有「${marker}」——重新核对分类表`);
  }
  assert.ok(modelRuntime.includes('`Provider "${providerId}": ${error}`'), "SDK 的 provider 合成错误措辞变了");
  assert.ok(modelRuntime.includes("`Availability refresh: ${this.availabilityError}`"), "SDK 的 availability 错误措辞变了");
});