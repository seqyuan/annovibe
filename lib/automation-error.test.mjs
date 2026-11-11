import assert from "node:assert/strict";
import test from "node:test";

const {
  AUTOMATION_ERROR_CODES,
  asAutomationErrorCode,
  automationErrorText,
  countsAsFailure,
} = await import("./automation-error.ts");

// §7 的封闭集，在这里**再写一遍**（而不是从常量推）：这张表是契约，测试要能发现
// 「实现悄悄少了一个码」和「实现悄悄多了一个码」两种偏差。
const CONTRACT_CODES = [
  "timeout",
  "provider_error",
  "prompt_rejected",
  "session_busy",
  "session_missing",
  "cwd_missing",
  "downgraded",
  "interrupted",
  "internal",
];
const NON_FAILURE = new Set(["session_busy", "session_missing", "downgraded"]);

test("every closed-set code has a non-empty distinct text; unknown/null fall back to internal", () => {
  assert.deepEqual([...AUTOMATION_ERROR_CODES].sort(), [...CONTRACT_CODES].sort());

  const texts = AUTOMATION_ERROR_CODES.map((code) => automationErrorText(code));
  for (const [index, text] of texts.entries()) {
    assert.equal(typeof text, "string");
    assert.notEqual(text.trim(), "", `${AUTOMATION_ERROR_CODES[index]} 必须有文案`);
  }
  // 互不相同：两条不同的失败显示同一句话，用户就没法区分"会话被占用"和"模型挂了"。
  assert.equal(new Set(texts).size, texts.length, `文案必须互不相同：${JSON.stringify(texts)}`);

  // 未知字符串 / null / undefined / 非字符串：都是 internal 的文案，且是同一个字符串。
  assert.equal(automationErrorText("nope"), automationErrorText("internal"));
  assert.equal(automationErrorText(null), automationErrorText("internal"));
  assert.equal(automationErrorText(undefined), automationErrorText("internal"));
  assert.equal(automationErrorText(42), automationErrorText("internal"));

  // 反方向：闭集成员不许被归一化掉（否则 store 里读回来的码会被抹成 internal）。
  for (const code of CONTRACT_CODES) assert.equal(asAutomationErrorCode(code), code);
  assert.equal(asAutomationErrorCode("nope"), "internal");
  assert.equal(asAutomationErrorCode(null), "internal");
});

test("countsAsFailure: only session_busy / session_missing / downgraded are false (timeout and interrupted must count)", () => {
  for (const code of CONTRACT_CODES) {
    assert.equal(countsAsFailure(code), !NON_FAILURE.has(code), `countsAsFailure(${code})`);
  }
  // §7 表里最容易被写反的两个：都**计入**（否则一个超时的任务会永远重试）。
  assert.equal(countsAsFailure("timeout"), true);
  assert.equal(countsAsFailure("interrupted"), true);
  // 三个"不是任务的毛病"的失败：连 10 次都不该把任务禁掉。
  assert.equal(countsAsFailure("session_busy"), false);
  assert.equal(countsAsFailure("session_missing"), false);
  assert.equal(countsAsFailure("downgraded"), false);
  // 没有错误码 ≠ 一次失败；但一个说不出原因的未知码按 internal 计入（fail-safe）。
  assert.equal(countsAsFailure(null), false);
  assert.equal(countsAsFailure(undefined), false);
  assert.equal(countsAsFailure("internal"), true);
  assert.equal(countsAsFailure("nope"), true);
});
