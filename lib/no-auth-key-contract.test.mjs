/**
 * 免鉴权占位 key 的**契约测试**（P4a，tech-debt §64）。
 *
 * 单测（`lib/model-wizard.test.mjs`）只证明 `resolveWizardApiKey()` 会换出占位 key；
 * 这里用**装好的 SDK** 证明 pi 真的接受这份落盘形状：
 * - 带占位 key 的 provider → `ModelRuntime.create()` 无错、模型可见、`getAuth()` 解析出字面量 key；
 * - 完全不给 key → `getAuth()` 为 undefined（这就是复选框要绕过的坑：pi 没有免鉴权模式）。
 *
 * 若某天 pi 改了鉴权规则（比如允许真的空 key），第二例会先红，提醒把这层包装收掉。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { NO_AUTH_PLACEHOLDER_KEY } = await import("./model-wizard.ts");

function withModelsJson(providers, run) {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-no-auth-"));
  const modelsPath = join(dir, "models.json");
  writeFileSync(modelsPath, JSON.stringify({ providers }), "utf8");
  return (async () => {
    try {
      return await run(modelsPath);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
}

const modelDef = {
  id: "local-model",
  contextWindow: 128000,
  maxTokens: 16384,
  input: ["text"],
  reasoning: false,
};

test("pi loads a local provider whose apiKey is the no-auth placeholder and resolves it", async () => {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  await withModelsJson({
    "local-noauth": {
      baseUrl: "http://127.0.0.1:11434/v1",
      api: "openai-completions",
      apiKey: NO_AUTH_PLACEHOLDER_KEY,
      models: [modelDef],
    },
  }, async (modelsPath) => {
    const runtime = await ModelRuntime.create({ modelsPath });
    assert.equal(runtime.getError(), undefined, "placeholder key must load cleanly");
    const model = runtime.getModel("local-noauth", "local-model");
    assert.ok(model, "model must be visible to pi");
    const auth = await runtime.getAuth(model);
    assert.equal(auth?.auth?.apiKey, NO_AUTH_PLACEHOLDER_KEY, "placeholder resolves as a literal key");
  });
});

test("without a key or headers pi resolves no auth — the gap the checkbox works around", async () => {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  await withModelsJson({
    "local-keyless": {
      baseUrl: "http://127.0.0.1:11434/v1",
      api: "openai-completions",
      models: [modelDef],
    },
  }, async (modelsPath) => {
    const runtime = await ModelRuntime.create({ modelsPath });
    assert.equal(runtime.getError(), undefined, "keyless still loads; the failure is at request time");
    const model = runtime.getModel("local-keyless", "local-model");
    assert.ok(model);
    const auth = await runtime.getAuth(model);
    assert.equal(auth, undefined, "pi cannot authenticate a keyless provider — a non-empty key is required");
  });
});
