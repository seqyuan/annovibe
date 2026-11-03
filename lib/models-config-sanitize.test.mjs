import assert from "node:assert/strict";
import test from "node:test";

const { sanitizeModelsConfig } = await import("./models-config-sanitize.ts");
// 跨模块护栏用：sanitize 的收敛结果必须能过写盘闸门。
const { validateModelsConfigFields } = await import("./models-config-validate.ts");

/** 取 provider 条目的便捷访问器（.mjs 里不能写 TS 断言）。 */
const providerOf = (out, name) => out.providers[name];
const modelsOf = (out, name) => providerOf(out, name).models;

test("models without a usable id are filtered, unknown keys survive", () => {
  const out = sanitizeModelsConfig({
    extra: { keep: true },
    providers: {
      p: {
        baseUrl: "https://example.com/v1",
        unknownProviderKey: 42,
        models: [
          { id: "keep-me", reasoning: false },
          { id: "   " },
          { id: "" },
          { name: "no id at all" },
          null,
        ],
      },
    },
  });

  assert.deepEqual(out.extra, { keep: true });
  const provider = providerOf(out, "p");
  assert.equal(provider.baseUrl, "https://example.com/v1");
  assert.equal(provider.unknownProviderKey, 42);
  // 白名单式过滤：只留 id 为非空白字符串的对象；空 id / 无 id / 非对象全丢
  assert.deepEqual(modelsOf(out, "p").map((m) => m.id), ["keep-me"]);
});

test("non-string ids are dropped instead of being written back", () => {
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        models: [
          { id: 5 },
          { id: true },
          { id: {} },
          { id: ["x"] },
          { id: null },
          { id: "ok" },
        ],
      },
    },
  });

  assert.deepEqual(modelsOf(out, "p").map((m) => m.id), ["ok"]);
});

test("cost groups get all four rates backfilled with 0", () => {
  // SDK 的 `ModelCostSchema` 四个 rate 全是必填的 `Type.Number()`：少补一个就是整份文件作废。
  const out = sanitizeModelsConfig({
    providers: { p: { models: [{ id: "m", cost: { input: 3 } }, { id: "n", cost: { cacheRead: 0.5 } }] } },
  });
  const models = modelsOf(out, "p");
  assert.deepEqual(models[0].cost, { input: 3, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.deepEqual(models[1].cost, { cacheRead: 0.5, input: 0, output: 0, cacheWrite: 0 });
});

test("empty or invalid cost groups are dropped", () => {
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        models: [
          { id: "empty", cost: {} },
          { id: "non-numeric", cost: { input: "abc" } },
          { id: "not-an-object", cost: [1, 2] },
          { id: "no-cost" },
        ],
      },
    },
  });
  const models = modelsOf(out, "p");
  assert.deepEqual(models.map((m) => m.id), ["empty", "non-numeric", "not-an-object", "no-cost"]);
  for (const m of models) assert.equal("cost" in m, false);
});

test("negative and non-finite cost values are dropped instead of written back", () => {
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        models: [
          // 只有负价 → 整组视为无效（不落一份负价成本）
          { id: "only-negative", cost: { input: -100 } },
          // 合法 input + 负价 cacheRead → 负字段丢弃，input 保留
          { id: "mixed", cost: { input: 3, cacheRead: -1 } },
          // 负的 output 补 0，不保留负价
          { id: "negative-output", cost: { input: 2, output: -5 } },
          // Infinity / NaN 不是有效数字
          { id: "infinite", cost: { input: Number.POSITIVE_INFINITY } },
        ],
      },
    },
  });
  const models = modelsOf(out, "p");
  const byId = Object.fromEntries(models.map((m) => [m.id, m]));

  assert.equal("cost" in byId["only-negative"], false);
  assert.equal("cost" in byId["infinite"], false);
  assert.deepEqual(byId["mixed"].cost, { input: 3, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.deepEqual(byId["negative-output"].cost, { input: 2, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test("modelOverrides without input are left untouched", () => {
  const overrides = { "some-model": { reasoning: false } };
  const out = sanitizeModelsConfig({ providers: { p: { models: [], modelOverrides: overrides } } });
  assert.deepEqual(providerOf(out, "p").modelOverrides, overrides);
});

test("modelOverride cost is never completed (Partial semantics)", () => {
  // `ModelOverrideSchema.cost` 是 `Type.Partial(ModelCostSchema)`：补默认 rate 会把它从「只覆盖
  // input 价格」变成「重定义整块价格」。半填的 tier 也不补、不丢 —— 二者由写盘闸门拦。
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        models: [],
        modelOverrides: {
          partial: { cost: { input: 1 } },
          halfTier: { cost: { tiers: [{ inputTokensAbove: 5 }] } },
          bare: { contextWindow: 64000 },
        },
      },
    },
  });
  const overrides = providerOf(out, "p").modelOverrides;
  assert.deepEqual(overrides.partial, { cost: { input: 1 } });
  assert.deepEqual(overrides.halfTier, { cost: { tiers: [{ inputTokensAbove: 5 }] } });
  assert.deepEqual(overrides.bare, { contextWindow: 64000 });
});

test("modelOverride input modalities are narrowed like models[].input", () => {
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        models: [],
        modelOverrides: {
          mixed: { input: ["text", "pdf", "image"] },
          legacyOnly: { input: ["pdf"] },
          notAnArray: { input: "text" },
          untouched: { contextWindow: 64000 },
          garbage: "abc",
        },
      },
    },
  });
  const overrides = providerOf(out, "p").modelOverrides;
  assert.deepEqual(overrides.mixed, { input: ["text", "image"] });
  // 过滤后为空 / 非数组 → 删 `input` 键（条目本身留着，不要连覆盖一起删）
  assert.deepEqual(overrides.legacyOnly, {});
  assert.deepEqual(overrides.notAnArray, {});
  assert.deepEqual(overrides.untouched, { contextWindow: 64000 });
  // 非对象条目（手写垃圾）原样保留：编辑器只提示、拒绝编辑，这里不能静默删数据
  assert.equal(overrides.garbage, "abc");
});

test("non-object providers / root values do not crash", () => {
  assert.deepEqual(sanitizeModelsConfig(null), { providers: {} });
  assert.deepEqual(sanitizeModelsConfig([]), { providers: {} });
  assert.deepEqual(sanitizeModelsConfig({ providers: "nope" }), { providers: {} });
  assert.deepEqual(
    sanitizeModelsConfig({ providers: { broken: "text", list: [], ok: { models: "nope" } } }),
    { providers: { broken: "text", list: [], ok: { models: "nope" } } },
  );
});

test("a tiers-only cost group survives and its entries are completed", () => {
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        models: [{
          id: "tiered",
          cost: { tiers: [{ inputTokensAbove: 200000, input: 2 }, { input: 1 }, "not-a-tier", { inputTokensAbove: -1 }] },
        }],
      },
    },
  });
  // 阈值算不出来的条目（纯 rate / 负阈值）与非对象条目丢弃；留下的补全四个 rate。
  // 组本身只有 tiers 时仍算「有内容」：顶层四个 rate 补 0，而不是整组消失。
  assert.deepEqual(modelsOf(out, "p")[0].cost, {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    tiers: [{ inputTokensAbove: 200000, input: 2, output: 0, cacheRead: 0, cacheWrite: 0 }],
  });
});

test("blank optional string fields are dropped instead of written back", () => {
  // `name` / `api` / `baseUrl` 都是 `minLength: 1`：空串会让整份文件失效，语义上等于「未设」。
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        name: "   ",
        api: "",
        baseUrl: "https://example.com/v1",
        models: [{ id: "m", name: "", api: "  ", baseUrl: "https://other.example/v1" }],
      },
    },
  });
  const provider = providerOf(out, "p");
  assert.equal("name" in provider, false);
  assert.equal("api" in provider, false);
  assert.equal(provider.baseUrl, "https://example.com/v1");
  const model = modelsOf(out, "p")[0];
  assert.equal("name" in model, false);
  assert.equal("api" in model, false);
  assert.equal(model.baseUrl, "https://other.example/v1");
});

test("model input modalities are narrowed to what pi accepts", () => {
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        models: [
          { id: "mixed", input: ["text", "pdf", "image", "audio"] },
          { id: "legacy-only", input: ["pdf"] },
          { id: "not-an-array", input: "text" },
          { id: "untouched" },
        ],
      },
    },
  });
  const byId = Object.fromEntries(modelsOf(out, "p").map((m) => [m.id, m]));
  assert.deepEqual(byId["mixed"].input, ["text", "image"]);
  // 过滤后为空 → 删键（回落到 schema 默认 ["text"]）
  assert.equal("input" in byId["legacy-only"], false);
  assert.equal("input" in byId["not-an-array"], false);
  assert.equal("input" in byId["untouched"], false);
});

test("the sanitized result passes the write gate", () => {
  // 跨模块护栏：sanitize 只收敛「编辑器允许、pi 不认」的形状，收敛结果必须能过字段闸门 ——
  // 否则「保存 → 400」会让用户永远存不了自己刚编辑的东西。
  const out = sanitizeModelsConfig({
    providers: {
      p: {
        name: " ",
        models: [
          { id: "half-filled", cost: { input: 1 } },
          { id: "", cost: { input: 1 } },
          { id: "with-tiers", cost: { tiers: [{ inputTokensAbove: 1000 }] } },
        ],
        // override 的 `pdf` 由 sanitize 收敛掉 —— 收敛后必须能过闸门（闸门对 override 的 `input`
        // 是拒绝面，所以这条护栏同时钉住了「收敛先于拒绝」的分工）。
        modelOverrides: { old: { input: ["text", "pdf"] }, legacy: { input: ["pdf"] } },
      },
    },
  });
  assert.deepEqual(validateModelsConfigFields(out.providers), { ok: true });
});

test("a provider whose every model is filtered keeps an empty models array", () => {
  // 权威形状是数组：`removeModel` 删空时不再写 `models: undefined`，否则回读基线
  // （`stableJson` 比较）会因为「键不存在」与「空数组」两种写法多算一次 dirty。
  const out = sanitizeModelsConfig({
    providers: { p: { baseUrl: "https://example.com/v1", models: [{ id: "" }, { name: "no id" }] } },
  });

  const provider = providerOf(out, "p");
  assert.deepEqual(provider.models, []);
  assert.ok(Array.isArray(provider.models));
  assert.equal(Object.prototype.hasOwnProperty.call(provider, "models"), true);
});
