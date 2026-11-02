import assert from "node:assert/strict";
import test from "node:test";

const { MODELS_CONFIG_SHAPE_CODE, MODELS_CONFIG_SHAPE_SUMMARY, validateModelsConfigShape } =
  await import("./models-config-validate.ts");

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
