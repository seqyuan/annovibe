import assert from "node:assert/strict";
import test from "node:test";

const {
  MODELS_CONFIG_INVALID_CODE,
  MODELS_CONFIG_MAX_ISSUES,
  MODELS_CONFIG_SHAPE_CODE,
  MODELS_CONFIG_SHAPE_SUMMARY,
  providerDraftErrors,
  validateModelsConfigFields,
  validateModelsConfigShape,
} = await import("./models-config-validate.ts");
// `modelOverrides.input` 的合法枚举取自这里（该常量已被 `models-config-model.test.mjs` 直接对着
// pi-ai 的 `MODEL_INPUT_MODALITIES` 钉住），因此本模块手抄的那份抄错会在这里变红。
const { INPUT_CAPABILITIES } = await import("./models-config-model.ts");

/** 字段闸门的 issues 路径列表（断言只关心路径，不关心文案措辞）。 */
const pathsOf = (result) => (result.ok ? [] : result.issues.map((issue) => issue.path));

test("a body with a providers object passes the shape gate", () => {
  assert.deepEqual(
    validateModelsConfigShape({ providers: { alpha: { models: [{ id: "alpha-fast" }] } } }),
    { ok: true },
  );
});

test("top-level keys other than providers ($schema, UI-only flags) are tolerated", () => {
  // GET 的响应体（含 `apiKeyConfigured` 等 UI 专用键）原样 PUT 回来必须能过 —— 编辑器就是
  // 这么用的，摘键只发生在 `mergeModelsConfigSecrets()` 落盘前。
  assert.deepEqual(
    validateModelsConfigShape({
      $schema: "https://example.invalid/models.schema.json",
      providers: {},
      apiKeyConfigured: {},
      headersConfiguredProvider: {},
    }),
    { ok: true },
  );
});

test("a missing providers key is rejected with the shape code", () => {
  const result = validateModelsConfigShape({});
  assert.equal(result.ok, false);
  assert.equal(result.code, MODELS_CONFIG_SHAPE_CODE);
  assert.equal(result.summary, MODELS_CONFIG_SHAPE_SUMMARY);
  assert.deepEqual(result.issues, [{ path: "providers", message: "缺少 providers 对象" }]);
});

test("providers: null is rejected", () => {
  const result = validateModelsConfigShape({ providers: null });
  assert.equal(result.ok, false);
  assert.equal(result.code, MODELS_CONFIG_SHAPE_CODE);
});

test("providers as an array is rejected", () => {
  const result = validateModelsConfigShape({ providers: [{ alpha: {} }] });
  assert.equal(result.ok, false);
  assert.equal(result.code, MODELS_CONFIG_SHAPE_CODE);
});

test("providers as a non-empty string is rejected", () => {
  const result = validateModelsConfigShape({ providers: "alpha" });
  assert.equal(result.ok, false);
  assert.equal(result.code, MODELS_CONFIG_SHAPE_CODE);
});

test("a body that is not a JSON object is rejected on the root path", () => {
  for (const body of [null, [], "{}", 42, undefined]) {
    const result = validateModelsConfigShape(body);
    assert.equal(result.ok, false, `body=${String(body)}`);
    assert.equal(result.summary, "models.json 必须是一个 JSON 对象");
    assert.deepEqual(result.issues.map((issue) => issue.path), ["root"]);
  }
});

test("provider values are not inspected here (a non-object provider is the fields gate's job)", () => {
  // 形状闸门只管 `providers` 这一层：provider 条目的合法性（必填、唯一 id、数值范围）由
  // 字段闸门负责，且报错路径必须是具体字段，不能在这里笼统拒掉整份配置。
  assert.deepEqual(validateModelsConfigShape({ providers: { alpha: null, beta: [] } }), { ok: true });
});

// ── 字段闸门（`validateModelsConfigFields`） ──────────────────────────────────

test("a fully specified provider passes the fields gate", () => {
  // 半填的 cost（只写了 input）与半填的 override（只有 contextWindow）都是编辑器的正常状态，
  // 缺的键由 sanitize 补 0 / 由 SDK 按 Partial 处理，这里不得报错。
  const result = validateModelsConfigFields({
    alpha: {
      baseUrl: "https://example.invalid/v1",
      models: [{
        id: "alpha-fast",
        contextWindow: 128000,
        maxTokens: 16384,
        cost: { input: 1, tiers: [{ inputTokensAbove: 200000, input: 2, output: 3, cacheRead: 0, cacheWrite: 0 }] },
        promptCache: { short: 300, long: 3600 },
        inputLimits: { maxRequestBytes: 1024, images: { maxPerMessage: 4, resize: { maxWidth: 1024, jpegQuality: 80 } } },
      }],
      modelOverrides: { "alpha-fast": { contextWindow: 64000, cost: { input: 0.5 } } },
    },
  });
  assert.deepEqual(result, { ok: true });
});

test("a model without a usable id is rejected on its own path", () => {
  const result = validateModelsConfigFields({
    alpha: { models: [{ name: "no id" }, { id: "   " }] },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, MODELS_CONFIG_INVALID_CODE);
  assert.deepEqual(pathsOf(result), ["providers.alpha.models.0.id", "providers.alpha.models.1.id"]);
});

test("duplicate model ids inside one provider are rejected (same id in another provider is fine)", () => {
  const duplicate = validateModelsConfigFields({
    alpha: { models: [{ id: "same" }, { id: "same" }] },
  });
  assert.equal(duplicate.ok, false);
  assert.deepEqual(pathsOf(duplicate), ["providers.alpha.models.1.id"]);
  assert.match(duplicate.issues[0].message, /重复/);

  assert.deepEqual(
    validateModelsConfigFields({ alpha: { models: [{ id: "same" }] }, beta: { models: [{ id: "same" }] } }),
    { ok: true },
  );
});

test("contextWindow and maxTokens must be positive integers", () => {
  const result = validateModelsConfigFields({
    alpha: { models: [{ id: "m", contextWindow: 0, maxTokens: 1.5 }] },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(pathsOf(result), ["providers.alpha.models.0.contextWindow", "providers.alpha.models.0.maxTokens"]);
});

test("modelOverride contextWindow and maxTokens follow the same rule", () => {
  const result = validateModelsConfigFields({
    alpha: { modelOverrides: { "gpt-4o": { contextWindow: -1, maxTokens: 0 } } },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(pathsOf(result), [
    "providers.alpha.modelOverrides.gpt-4o.contextWindow",
    "providers.alpha.modelOverrides.gpt-4o.maxTokens",
  ]);
});

test("cost rates must be non-negative numbers, but missing rates are not an error", () => {
  // 缺失的 rate 由 sanitize 补 0：只填一个价格框不该让保存失败。
  assert.deepEqual(
    validateModelsConfigFields({ alpha: { models: [{ id: "m", cost: { input: 3 } }] } }),
    { ok: true },
  );
  const result = validateModelsConfigFields({
    alpha: { models: [{ id: "m", cost: { input: -1, output: Number.NaN, cacheWrite: Infinity } }] },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(pathsOf(result), [
    "providers.alpha.models.0.cost.input",
    "providers.alpha.models.0.cost.output",
    "providers.alpha.models.0.cost.cacheWrite",
  ]);
});

test("cost tiers are checked per entry and stop the save on invalid ticks", () => {
  // tier 里的 `inputTokensAbove` 只是普通数字（schema 没有 minimum）；负数仍是错。
  const result = validateModelsConfigFields({
    alpha: { models: [{ id: "m", cost: { input: 1, tiers: [{ inputTokensAbove: -5, input: -0.1 }, "not-an-object"] } }] },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(pathsOf(result), [
    "providers.alpha.models.0.cost.tiers.0.inputTokensAbove",
    "providers.alpha.models.0.cost.tiers.0.input",
  ]);
});

test("promptCache lifetimes and inputLimits bounds are range-checked", () => {
  // 缓存寿命是 `Type.Number({ exclusiveMinimum: 0 })`：小数合法（tier 阈值同理）。
  assert.deepEqual(
    validateModelsConfigFields({ alpha: { models: [{ id: "m", promptCache: { short: 0.5 } }] } }),
    { ok: true },
  );
  const result = validateModelsConfigFields({
    alpha: {
      models: [{
        id: "m",
        promptCache: { short: 0 },
        inputLimits: {
          maxRequestBytes: 0,
          images: { maxPerMessage: 1.5, resize: { maxWidth: 0, jpegQuality: 101 } },
        },
      }],
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(pathsOf(result), [
    "providers.alpha.models.0.promptCache.short",
    "providers.alpha.models.0.inputLimits.maxRequestBytes",
    "providers.alpha.models.0.inputLimits.images.maxPerMessage",
    "providers.alpha.models.0.inputLimits.images.resize.maxWidth",
    "providers.alpha.models.0.inputLimits.images.resize.jpegQuality",
  ]);
});

test("modelOverride cost only needs the rates it overrides", () => {
  // `ModelOverrideSchema.cost` 是 `Type.Partial(ModelCostSchema)`：只写一个 input 价格是最正常的用法。
  assert.deepEqual(
    validateModelsConfigFields({ alpha: { modelOverrides: { m: { cost: { input: 1 } } } } }),
    { ok: true },
  );
  // 顶层四个 rate 全缺、只有完整 tiers 也合法。
  assert.deepEqual(
    validateModelsConfigFields({
      alpha: {
        modelOverrides: {
          m: { cost: { tiers: [{ inputTokensAbove: 5, input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }] } },
        },
      },
    }),
    { ok: true },
  );
});

test("a half-filled modelOverride tier is rejected on the missing field", () => {
  // `Type.Partial` 只放宽了 cost 的顶层 rate；`tiers[]` 的元素仍是完整的 `ModelCostTierSchema`，
  // 而 sanitize 对 override 不补不丢 —— 少一个 rate 就是整份 models.json 作废。
  const result = validateModelsConfigFields({
    alpha: { modelOverrides: { m: { cost: { tiers: [{ inputTokensAbove: 5, input: 1, output: 2, cacheRead: 0 }] } } } },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, MODELS_CONFIG_INVALID_CODE);
  assert.deepEqual(pathsOf(result), ["providers.alpha.modelOverrides.m.cost.tiers.0.cacheWrite"]);
  assert.match(result.issues[0].message, /写全/);

  // 非对象 tier / 非数组 tiers 同样会作废整份文件（override 这边没有 sanitize 兑底）。
  assert.deepEqual(
    pathsOf(validateModelsConfigFields({ alpha: { modelOverrides: { m: { cost: { tiers: ["junk"] } } } } })),
    ["providers.alpha.modelOverrides.m.cost.tiers.0"],
  );
  assert.deepEqual(
    pathsOf(validateModelsConfigFields({ alpha: { modelOverrides: { m: { cost: { tiers: {} } } } } })),
    ["providers.alpha.modelOverrides.m.cost.tiers"],
  );
});

test("modelOverride input modalities must be in the SDK enum", () => {
  // 合法的枚举值原样通过。
  assert.deepEqual(
    validateModelsConfigFields({ alpha: { modelOverrides: { m: { input: [...INPUT_CAPABILITIES] } } } }),
    { ok: true },
  );
  const result = validateModelsConfigFields({ alpha: { modelOverrides: { m: { input: ["text", "pdf"] } } } });
  assert.equal(result.ok, false);
  assert.deepEqual(pathsOf(result), ["providers.alpha.modelOverrides.m.input.1"]);
  // 非数组不在这里拒：sanitize 会删键（收敛后不会让文件失效），与 `models[].input` 同口径。
  assert.deepEqual(
    validateModelsConfigFields({ alpha: { modelOverrides: { m: { input: "text" } } } }),
    { ok: true },
  );
});

test("a non-object modelOverride entry is not a rejection", () => {
  // 手写的 `"modelOverrides": {garbage: "abc"}`：编辑器只提示、拒绝编辑（`ModelOverridesSection`），
  // 服务端也不能因为一条垃圾就让整份配置无法保存 —— 不抛、不报错，只留给 SDK。
  assert.deepEqual(
    validateModelsConfigFields({ alpha: { modelOverrides: { garbage: "abc", half: { cost: { input: 1 } } } } }),
    { ok: true },
  );
  // 整个 `modelOverrides` 不是对象时同理（不是对象就没有逐条检查）。
  assert.deepEqual(validateModelsConfigFields({ alpha: { modelOverrides: "abc" } }), { ok: true });
});

test("the issue list is capped while the summary keeps the real total", () => {
  const models = Array.from({ length: MODELS_CONFIG_MAX_ISSUES + 5 }, (_, index) => ({
    id: `m${index}`,
    contextWindow: 0,
  }));
  const result = validateModelsConfigFields({ alpha: { models } });
  assert.equal(result.ok, false);
  assert.equal(result.issues.length, MODELS_CONFIG_MAX_ISSUES);
  assert.equal(result.summary, `models.json 有 ${MODELS_CONFIG_MAX_ISSUES + 5} 处字段不合法，未写盘`);
});

test("a provider drafted with only an api is rejected (pi cannot compose it)", () => {
  // `+ Add provider` 刚建出来就是 `{ api: "openai-completions" }`；pi 的
  // `applyModelsJson()` 会抛 `must specify "baseUrl", "headers", "compat", "modelOverrides", or "models".`
  const check = validateModelsConfigFields({ draft: { api: "openai-completions" } });
  assert.equal(check.ok, false);
  assert.equal(check.issues[0].path, "providers.draft");
  assert.match(check.issues[0].message, /还是空的/);

  // 任何一项「内容」都足以让 pi 合成成功：models / baseUrl / headers / compat / modelOverrides / apiKey
  for (const provider of [
    { models: [{ id: "m" }] },
    { baseUrl: "https://example.invalid/v1" },
    { headers: { "X-Tenant": "" } },
    { compat: {} },
    { modelOverrides: { m: { api: "openai-completions" } } },
    { apiKey: "ENV_VAR" },
  ]) {
    assert.deepEqual(validateModelsConfigFields({ p: provider }), { ok: true });
  }
});

test("oauth without a baseUrl is rejected, oauth with one is not", () => {
  const check = validateModelsConfigFields({ p: { oauth: "anthropic" } });
  assert.equal(check.ok, false);
  assert.equal(check.issues[0].path, "providers.p.baseUrl");
  assert.match(check.issues[0].message, /oauth/);

  assert.deepEqual(
    validateModelsConfigFields({ p: { oauth: "anthropic", baseUrl: "https://api.anthropic.com" } }),
    { ok: true },
  );
});

test("providerDraftErrors reports every empty provider and ignores non-objects", () => {
  const errors = providerDraftErrors({
    ok: { baseUrl: "https://example.invalid/v1" },
    empty: { api: "openai-completions" },
    alsoEmpty: {},
    garbage: "not a provider",
  });
  assert.deepEqual(errors.map((error) => error.path), ["providers.empty", "providers.alsoEmpty"]);
  assert.deepEqual(providerDraftErrors(undefined), []);
  assert.deepEqual(providerDraftErrors("nope"), []);
});
