import assert from "node:assert/strict";
import test from "node:test";

const {
  MODEL_CATALOG_EMPTY,
  MODEL_CATALOG_UNAVAILABLE,
  loadModelsWithCache,
  modelsCacheKey,
  withModelRuntimeError,
  withSafeModelLoadFailure,
} = await import("./models-cache.ts");

function sampleData() {
  return {
    models: { "p:m": "Model M" },
    modelList: [{ id: "m", name: "Model M", provider: "p" }],
    defaultModel: { provider: "p", modelId: "m" },
    thinkingLevels: { "p:m": ["off", "high"] },
    thinkingLevelMaps: {},
    thinkingLevelPins: {},
    modelScopeWarnings: [],
  };
}

test("withModelRuntimeError 保留原数据并挂上固定文案", () => {
  const data = sampleData();
  const error = new Error("ENOENT: no such file or directory, open '/Users/me/.pi/agent/models.json'");
  const result = withModelRuntimeError(data, error);

  assert.notEqual(result, data);
  assert.equal(result.modelError, MODEL_CATALOG_UNAVAILABLE);
  // 原始错误绝不出现在返回给客户端的数据里。
  assert.ok(!result.modelError.includes("ENOENT"));
  assert.ok(!result.modelError.includes("/Users/me"));
  // 模型列表原样保留。
  assert.deepEqual(result.modelList, data.modelList);
  assert.deepEqual(result.models, data.models);
  assert.deepEqual(result.defaultModel, data.defaultModel);
});

test("withModelRuntimeError 无错误时对象引用不变", () => {
  const data = sampleData();
  assert.equal(withModelRuntimeError(data), data);
  assert.equal(withModelRuntimeError(data, undefined), data);
  assert.equal(withModelRuntimeError(data, null), data);
  assert.equal(data.modelError, undefined);
});

test("withSafeModelLoadFailure 用同一个固定文案兜底空目录", () => {
  const data = sampleData();
  const result = withSafeModelLoadFailure(data);

  assert.equal(result.modelError, MODEL_CATALOG_UNAVAILABLE);
  assert.deepEqual(result.modelList, data.modelList);
  assert.equal(result.thinkingLevelPins, data.thinkingLevelPins);
});

test("withSafeModelLoadFailure 可指定文案，且两条文案语义不同", () => {
  const data = sampleData();
  const result = withSafeModelLoadFailure(data, MODEL_CATALOG_EMPTY);

  assert.equal(result.modelError, MODEL_CATALOG_EMPTY);
  assert.notEqual(MODEL_CATALOG_EMPTY, MODEL_CATALOG_UNAVAILABLE);
  // 总失败路径不下发 modelList（route 层负责），这里只验证形状不被破坏。
  const rest = { ...data };
  delete rest.modelList;
  const partial = withSafeModelLoadFailure(rest, MODEL_CATALOG_EMPTY);
  assert.equal("modelList" in partial, false);
  assert.equal(partial.modelError, MODEL_CATALOG_EMPTY);
});

// ── modelsCacheKey：cwd 分键（两个项目不能互相污染） ──────────────────────

test("modelsCacheKey 拼成 agentDir + \\0 + cwd", () => {
  assert.equal(modelsCacheKey("/home/me/.pi/agent", "/work/app"), "/home/me/.pi/agent\0/work/app");
});

test("modelsCacheKey 无 cwd 时不留尾随分隔符", () => {
  const withoutCwd = modelsCacheKey("/home/me/.pi/agent");
  assert.equal(withoutCwd, "/home/me/.pi/agent");
  // undefined / null / "" 三种「没给 cwd」形状必须得到同一个键（否则缓存会被打散）
  assert.equal(modelsCacheKey("/home/me/.pi/agent", null), withoutCwd);
  assert.equal(modelsCacheKey("/home/me/.pi/agent", ""), withoutCwd);
  assert.equal(withoutCwd.endsWith("\0"), false);
});

test("modelsCacheKey 两个不同 cwd / agentDir 得到不同键", () => {
  const a = modelsCacheKey("/agent", "/work/a");
  const b = modelsCacheKey("/agent", "/work/b");
  assert.notEqual(a, b);
  assert.notEqual(modelsCacheKey("/agent-a", "/work/a"), a);
  // 路径里的分隔符不会把两个 cwd 拼成同一个键
  assert.notEqual(modelsCacheKey("/agent", "/work/a/b"), modelsCacheKey("/agent", "/work/a"));
});

// ── loadModelsWithCache：缓存 / 失败重试语义（banner「重试」按钮依赖这几条） ──

/** 每个用例用自己的 key，避免共享 globalThis 缓存状态。 */
let keySeq = 0;
function freshKey(label) {
  keySeq += 1;
  return `test:${label}:${keySeq}`;
}

test("loadModelsWithCache 成功后命中缓存（loader 只跑一次）", async () => {
  const key = freshKey("hit");
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return sampleData();
  };

  const first = await loadModelsWithCache(key, loader);
  const second = await loadModelsWithCache(key, loader);

  assert.equal(calls, 1);
  // 命中缓存时返回同一个对象引用。
  assert.equal(second, first);
});

test("loadModelsWithCache 不缓存带 modelError 的快照（下一次请求真正重算）", async () => {
  const key = freshKey("model-error");
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return withSafeModelLoadFailure(sampleData(), MODEL_CATALOG_EMPTY);
  };

  const first = await loadModelsWithCache(key, loader);
  const second = await loadModelsWithCache(key, loader);

  // 失败快照不进缓存：即使客户端忘了带 ?refresh=1，重试也会真的重新加载。
  assert.equal(calls, 2);
  assert.equal(first.modelError, MODEL_CATALOG_EMPTY);
  assert.equal(second.modelError, MODEL_CATALOG_EMPTY);
});

test("loadModelsWithCache loader 抛错后 in-flight 被清掉，下一次会重试", async () => {
  const key = freshKey("reject");
  let calls = 0;
  const loader = async () => {
    calls += 1;
    if (calls === 1) throw new Error("catalog boom");
    return sampleData();
  };

  await assert.rejects(() => loadModelsWithCache(key, loader), /catalog boom/);
  const data = await loadModelsWithCache(key, loader);

  assert.equal(calls, 2);
  assert.equal(data.modelError, undefined);
  assert.deepEqual(data.modelList, sampleData().modelList);
});
