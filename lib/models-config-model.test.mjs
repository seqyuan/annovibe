import assert from "node:assert/strict";
import test from "node:test";

const {
  INPUT_CAPABILITIES,
  normalizeModelToken, looksLikeGpt5Series, hasEncodedThinkingLevel,
  modelPrefersOpenAIResponses, modelUsesNameEncodedThinking,
  withGpt5ResponsesDefaults, withModelIdDefaults, toggleInputCapability, reasoningValueFor,
  hasDeepseekCompat, setDeepseekCompat, parseNumericField, preselectDiscoveredModels,
  GPT5_RESPONSES_THINKING_MAP,
} = await import("./models-config-model.ts");

test("token normalisation and GPT-5 detection", () => {
  assert.equal(normalizeModelToken("GPT 5 Pro"), "gpt-5-pro");
  assert.equal(looksLikeGpt5Series("gpt-5"), true);
  assert.equal(looksLikeGpt5Series("openai/gpt-5-codex"), true);
  assert.equal(looksLikeGpt5Series("gpt-5.1-mini"), true);
  assert.equal(looksLikeGpt5Series("gpt-4o"), false);
  assert.equal(looksLikeGpt5Series("mygpt-5"), false);
  assert.equal(looksLikeGpt5Series(undefined), false);
});

test("name-encoded thinking levels", () => {
  assert.equal(hasEncodedThinkingLevel("gpt-5-high"), true);
  assert.equal(hasEncodedThinkingLevel("gpt-5.xhigh"), true);
  assert.equal(hasEncodedThinkingLevel("gpt-5-minimal"), true);
  assert.equal(hasEncodedThinkingLevel("gpt-5"), false);
  assert.equal(hasEncodedThinkingLevel("gpt-5-highish"), false);
});

test("prefers-responses and name-encoded predicates agree with the defaults", () => {
  assert.equal(modelPrefersOpenAIResponses({ id: "gpt-5" }), true);
  assert.equal(modelPrefersOpenAIResponses({ id: "x", name: "GPT-5 Pro" }), true);
  assert.equal(modelUsesNameEncodedThinking({ id: "gpt-5-high" }), true);
  assert.equal(modelUsesNameEncodedThinking({ id: "gpt-5" }), false);
});

test("gpt-5 gets the responses api plus reasoning defaults", () => {
  const out = withGpt5ResponsesDefaults({ id: "gpt-5" });
  assert.equal(out.api, "openai-responses");
  assert.equal(out.reasoning, true);
  assert.deepEqual(out.thinkingLevelMap, GPT5_RESPONSES_THINKING_MAP);
});

test("provider api already responses -> api stays undefined", () => {
  const out = withGpt5ResponsesDefaults({ id: "gpt-5" }, "openai-responses");
  assert.equal(out.api, undefined);
});

test("name-encoded thinking drops reasoning + level map", () => {
  const out = withGpt5ResponsesDefaults({
    id: "gpt-5-high",
    reasoning: true,
    thinkingLevelMap: { high: "high" },
  });
  assert.equal(out.api, "openai-responses");
  assert.equal("reasoning" in out, false);
  assert.equal("thinkingLevelMap" in out, false);
});

test("explicit reasoning:false survives the gpt-5 defaults", () => {
  const out = withGpt5ResponsesDefaults({ id: "gpt-5", reasoning: false });
  assert.equal(out.reasoning, false);
  assert.equal(out.api, "openai-responses");
});

test("explicit empty thinkingLevelMap is not replaced by the default map", () => {
  const out = withGpt5ResponsesDefaults({ id: "gpt-5", thinkingLevelMap: {} });
  assert.deepEqual(out.thinkingLevelMap, {});
  // 该字段本身没设置，所以仍需补默认 reasoning
  assert.equal(out.reasoning, true);
});

test("explicit null values are preserved instead of falling back to the default", () => {
  // 行为变化：旧实现 `null ?? true` 会把 null 补成 true，现在原样保留
  const out = withGpt5ResponsesDefaults({ id: "gpt-5", reasoning: null });
  assert.equal(out.reasoning, null);
});

test("withModelIdDefaults re-runs defaults only when the id changes or the target becomes GPT-5", () => {
  const untouched = withModelIdDefaults(
    { id: "gpt-5", name: "GPT-5" },
    { id: "gpt-5", name: "GPT-5", reasoning: false },
  );
  assert.deepEqual(untouched, { id: "gpt-5", name: "GPT-5", reasoning: false });

  // 只改显示名（仍是 GPT-5）：不重写 api / thinkingLevelMap —— 这正是计划要避免的行为
  const renamed = withModelIdDefaults(
    { id: "gpt-5", name: "GPT-5" },
    { id: "gpt-5", name: "GPT-5 Pro", reasoning: false },
  );
  assert.deepEqual(renamed, { id: "gpt-5", name: "GPT-5 Pro", reasoning: false });
  assert.equal("api" in renamed, false);
  assert.equal("thinkingLevelMap" in renamed, false);

  // id 从别的模型改成 gpt-5：补默认值
  const switched = withModelIdDefaults({ id: "foo" }, { id: "gpt-5" });
  assert.equal(switched.api, "openai-responses");
  assert.equal(switched.reasoning, true);

  // id 不变、只改 name 但目标从非 GPT-5 变成 GPT-5：也要补默认值
  const becameGpt5 = withModelIdDefaults({ id: "my-model", name: "My Model" }, { id: "my-model", name: "GPT-5" });
  assert.equal(becameGpt5.api, "openai-responses");
  assert.equal(becameGpt5.reasoning, true);

  // 非 GPT-5 目标原样返回
  assert.deepEqual(withModelIdDefaults({ id: "gpt-5" }, { id: "claude-sonnet-4" }), { id: "claude-sonnet-4" });
  assert.equal(withModelIdDefaults({ id: "gpt-5" }, { id: "gpt-5" }, "openai-responses").api, undefined);
});

// 这是 `INPUT_CAPABILITIES` 与 SDK 枚举的**直接**契约：pi-ai 的 `MODEL_INPUT_MODALITIES`
// （`node_modules/@earendil-works/pi-ai/dist/providers/model-schema.js`，同文件里
// `ModelInputModalitySchema = Type.Enum(MODEL_INPUT_MODALITIES)`）只有 `text` 与 `image`。
// 多一个值（曾经的 `pdf` / `audio`）就会让 `ModelConfig.load()` 把整份 models.json 判为无效。
// 下面那条 `toggleInputCapability` 用例只钉住「未知值排在已知值之后」的输出顺序，
// 常量改回四值时它是**碰巧**才变红的 —— 契约需要一条直接断言，且不为此引入 SDK 依赖。
test("the input capability list matches the SDK modality enum", () => {
  assert.deepEqual([...INPUT_CAPABILITIES], ["text", "image"]);
});

test("input capabilities keep text and unknown values", () => {
  assert.deepEqual(toggleInputCapability(undefined, "image", true), ["text", "image"]);
  assert.deepEqual(toggleInputCapability(["text", "image", "pdf"], "image", false), ["text", "pdf"]);
  // 取消 text 会自动勾回
  assert.deepEqual(toggleInputCapability(["text", "audio"], "text", false), ["text", "audio"]);
  // 未知值原样保留（`pdf` / `audio` 都不在 SDK 的 `MODEL_INPUT_MODALITIES` 里，见 `INPUT_CAPABILITIES`）
  assert.deepEqual(toggleInputCapability(["text", "video"], "pdf", true), ["text", "video", "pdf"]);
});

test("non gpt-5 models are untouched", () => {
  const model = { id: "claude-sonnet-4", api: "anthropic-messages" };
  assert.deepEqual(withGpt5ResponsesDefaults(model), model);
});

test("deepseek compat toggles without leaking keys", () => {
  const withCompat = setDeepseekCompat({ id: "deepseek-flash" }, true);
  assert.equal(hasDeepseekCompat(withCompat), true);
  assert.equal(withCompat.compat.requiresReasoningContentOnAssistantMessages, true);

  const cleared = setDeepseekCompat({ ...withCompat, compat: { ...withCompat.compat, strict: true } }, false);
  assert.equal(hasDeepseekCompat(cleared), false);
  assert.deepEqual(cleared.compat, { strict: true });

  const emptied = setDeepseekCompat(withCompat, false);
  assert.equal(emptied.compat, undefined);
  assert.equal(setDeepseekCompat({ id: "x" }, false).compat, undefined);
});

test("unchecking Reasoning writes an explicit false, not undefined", () => {
  // 组件曾经用 `v || undefined`，于是「用户关掉」变成「没设置」，下一次 GPT-5 默认值
  // 又把它补回 true。这条断言锁住组件侧的取值语义。
  assert.equal(reasoningValueFor(false), false);
  assert.equal(reasoningValueFor(true), true);

  const unchecked = withGpt5ResponsesDefaults({ id: "gpt-5", reasoning: true });
  const cleared = withModelIdDefaults(
    { id: "gpt-5", name: "gpt-5" },
    { ...unchecked, reasoning: reasoningValueFor(false) },
  );
  assert.equal(cleared.reasoning, false);
});

test("an empty or unparsable numeric field means unset", () => {
  assert.equal(parseNumericField(""), undefined);
  assert.equal(parseNumericField("   "), undefined);
  assert.equal(parseNumericField("abc"), undefined);
  // 浏览器在 type=number 里允许的中间态（`e` / `-` / 小数点）同样是非法文本
  assert.equal(parseNumericField("1e"), undefined);
  assert.equal(parseNumericField("-"), undefined);
  assert.equal(parseNumericField("Infinity"), undefined);
  assert.equal(parseNumericField("NaN"), undefined);
});

test("integer fields keep the integer part", () => {
  assert.equal(parseNumericField("128000", { integer: true }), 128000);
  assert.equal(parseNumericField("3.9", { integer: true }), 3);
  assert.equal(parseNumericField("-2.5", { integer: true }), -2);
  // 价格可以带小数
  assert.equal(parseNumericField("0.15", { min: 0 }), 0.15);
});

test("values below min are clamped, never dropped", () => {
  assert.equal(parseNumericField("0", { min: 1, integer: true }), 1);
  assert.equal(parseNumericField("-5", { min: 0 }), 0);
  assert.equal(parseNumericField("1", { min: 0 }), 1);
});

test("preselectDiscoveredModels only checks the ids the target provider lacks", () => {
  const selected = preselectDiscoveredModels(["a", "b", "c"], ["b"]);
  assert.deepEqual([...selected], ["a", "c"]);
  // 已存在的条目不参与勾选：footer 的「N new」与实际写入条数才对得上。
  assert.equal(selected.has("b"), false);
});

test("preselectDiscoveredModels ignores junk ids and an all-existing catalog", () => {
  assert.deepEqual([...preselectDiscoveredModels([], [])], []);
  // 一个都没有新增时是空集合 → Import 按钮保持禁用，不会变成一个什么都不做的按钮。
  assert.deepEqual([...preselectDiscoveredModels(["a", "b"], ["a", "b"])], []);
  // 空串/非字符串由调用方保证不了，这里兜一层（models.json 里手写的空 id 会被 sanitize 丢掉）。
  assert.deepEqual([...preselectDiscoveredModels(["", "a"], [])], ["a"]);
});
