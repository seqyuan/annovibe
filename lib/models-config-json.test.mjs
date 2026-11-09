import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { stripBom, stripJsonComments, modelsJsonFeatures, parseModelsJsonContent } =
  await import("./models-config-json.ts");

const here = dirname(fileURLToPath(import.meta.url));

/**
 * 上游实现（pi 的 `ModelConfig.load()` 用的就是这一个）。
 *
 * 深路径 import 被包的 `exports` 地图挡住，所以按**文件 URL** 直接 import —— 那不走 exports。
 * 文件不存在时返回 `undefined`（下面的差分用例跳过而不是失败），与 `subagent-ceiling-contract`
 * 的「没装就跳过」同一策略。
 */
async function loadSdkStripJsonComments() {
  const path = join(here, "..", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "utils", "json.js");
  if (!existsSync(path)) return undefined;
  const mod = await import(pathToFileURL(path).href);
  assert.equal(typeof mod.stripJsonComments, "function", "SDK 的 dist/utils/json.js 布局变了 —— 重新核对口径来源");
  return mod.stripJsonComments;
}

/** pi 的完整读盘口径：同一条表达式，不含「空文件」这条我们比它宽的地方。 */
async function sdkParse(raw) {
  const sdk = await loadSdkStripJsonComments();
  if (!sdk) return undefined;
  try {
    return { ok: true, data: JSON.parse(sdk(stripBom(raw))) };
  } catch {
    return { ok: false };
  }
}

// 一份真实模型的缩影：值里有 URL（`//` 不该被当注释）、有转义、有嵌套。
const REAL = {
  providers: {
    deeprouter: {
      api: "openai-completions",
      baseUrl: "https://deeprouter.top/v1",
      apiKey: "$DEEP_ROUTER_KEY",
      headers: { Authorization: "Bearer a//b" },
      models: [{ id: "glm-4", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
    },
  },
};

test("BOM is dropped like pi does", () => {
  assert.equal(stripBom("\uFEFF{}"), "{}");
  // 只去掉开头那一个；正文里的 U+FEFF 是内容
  assert.equal(stripBom("{\uFEFF}"), "{\uFEFF}");
  assert.equal(stripBom("{}"), "{}");
  const parsed = parseModelsJsonContent(`\uFEFF${JSON.stringify(REAL)}`);
  assert.deepEqual(parsed, { ok: true, data: REAL });
});

test("line comments and trailing commas are accepted, as pi accepts them", () => {
  const raw = `{
    // 这是手写的注释
    "providers": {
      "p": { "baseUrl": "https://example.com/v1", "models": [{ "id": "m" },] },
    },
  }`;
  const parsed = parseModelsJsonContent(raw);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data.providers.p.models, [{ id: "m" }]);
});

test("a `//` inside a string is content, not a comment", () => {
  assert.equal(stripJsonComments('{"u":"https://a.example/v1"}'), '{"u":"https://a.example/v1"}');
  const parsed = parseModelsJsonContent(JSON.stringify(REAL));
  assert.deepEqual(parsed, { ok: true, data: REAL });
});

test("block comments are refused: pi drops the whole file over them, so must we", () => {
  assert.deepEqual(parseModelsJsonContent('{ /* hi */ "providers": {} }'), { ok: false });
});

test("a truncated file is refused, not treated as empty", () => {
  assert.deepEqual(parseModelsJsonContent('{"providers": {"p": {"baseUrl": "http'), { ok: false });
});

test("an empty or whitespace-only file reads as an empty config (repairable)", () => {
  // 比 pi 更宽的一处：pi 对空文件报 parse error，但空字节里没有可抢救的信息，
  // 而「永久拒绝写」会把面板锁死在这个状态。让一次保存就能写回合法 JSON。
  for (const raw of ["", "   ", "\n\t\n"]) {
    assert.deepEqual(parseModelsJsonContent(raw), { ok: true, data: { providers: {} } }, JSON.stringify(raw));
  }
});

test("a non-object JSON document is passed through unchanged (pre-existing behaviour, no new rejection)", () => {
  assert.deepEqual(parseModelsJsonContent("[1,2]"), { ok: true, data: [1, 2] });
  assert.deepEqual(parseModelsJsonContent("null"), { ok: true, data: null });
});

test("comment / trailing-comma detection names what a save would drop", () => {
  assert.deepEqual(modelsJsonFeatures(JSON.stringify(REAL)), { comments: false, trailingCommas: false });
  assert.deepEqual(modelsJsonFeatures('{\n // c\n "providers": {}\n}'), { comments: true, trailingCommas: false });
  assert.deepEqual(modelsJsonFeatures('{"providers": {},}'), { comments: false, trailingCommas: true });
  // 缩进到下一行的尾逗号也算
  assert.deepEqual(modelsJsonFeatures('{"a": [1\n ,\n 2,\n]}'), { comments: false, trailingCommas: true });
  // 字符串里的 `//` 与 `,]` 不是注释 / 尾逗号
  assert.deepEqual(modelsJsonFeatures('{"u":"https://x/y//z","s":"]"}'), { comments: false, trailingCommas: false });
});

// ── 与上游实现的差分断言 ────────────────────────────────────────────────────
// 这一条才是契约：我们的口径必须**逐字**等于 pi 的，否则「pi 能读、编辑器读不出来」
// 那个死路会以另一种写法回来。
test("our reader agrees with the SDK's own stripJsonComments on every shape", async (t) => {
  const sdk = await loadSdkStripJsonComments();
  if (!sdk) return t.skip("pi-coding-agent's dist/utils/json.js is not installed");
  const cases = [
    "{}",
    '{"a":1,}',
    '{"a":[1,2,],}',
    '{\n// only a comment\n"providers":{}\n}',
    '{"u":"//not-a-comment","v":"a,}"}',
    '{"s":"a\\"b// c"}',
    "\uFEFF{\"a\":1}",
    '{"a":"/*"}',
    "[]",
  ];
  for (const raw of cases) {
    assert.equal(stripJsonComments(stripBom(raw)), sdk(stripBom(raw)), `disagreement on ${JSON.stringify(raw)}`);
  }
});

test("the parse result (ok/fail) agrees with pi on every non-blank shape", async (t) => {
  if (!(await loadSdkStripJsonComments())) return t.skip("pi-coding-agent's dist/utils/json.js is not installed");
  const cases = [
    "{}",
    '{"providers":{"p":{"models":[{"id":"m"},]}}}',
    '{\n// c\n"providers":{}}',
    '{"a":1,}',
    '{ /* block */ "providers": {}}',
    '{"providers": ',
    "not json at all",
    "\uFEFF{\"providers\":{}}",
  ];
  for (const raw of cases) {
    const ours = parseModelsJsonContent(raw);
    const theirs = await sdkParse(raw);
    assert.equal(ours.ok, theirs.ok, `ok/fail disagreement on ${JSON.stringify(raw)}`);
    if (ours.ok) assert.deepEqual(ours.data, theirs.data, `value disagreement on ${JSON.stringify(raw)}`);
  }
});
