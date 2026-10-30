import assert from "node:assert/strict";
import test from "node:test";

const {
  describeThinkingAvailability,
  THINKING_UNKNOWN_HINT,
  THINKING_UNSUPPORTED_HINT,
} = await import("./thinking-hints.ts");

test("missing level information is unknown and carries a hint", () => {
  for (const value of [null, undefined]) {
    const result = describeThinkingAvailability(value);
    assert.equal(result.kind, "unknown");
    assert.equal(result.hint, THINKING_UNKNOWN_HINT);
  }
});

test("only-off means the model accepts no reasoning effort", () => {
  // SDK 的 getSupportedThinkingLevels() 对非 reasoning 模型返回 ["off"]，
  // 服务端兜底 fallbackThinkingLevelsFor() 同样是 ["off"]。
  const result = describeThinkingAvailability(["off"]);
  assert.equal(result.kind, "unsupported");
  assert.equal(result.hint, THINKING_UNSUPPORTED_HINT);
});

test("an empty list is treated as unsupported too (defensive)", () => {
  const result = describeThinkingAvailability([]);
  assert.equal(result.kind, "unsupported");
  assert.equal(result.hint, THINKING_UNSUPPORTED_HINT);
});

test("a non-empty list is known and renders no hint", () => {
  for (const levels of [["off", "low", "high"], ["off", "high"], ["high"]]) {
    assert.deepEqual(describeThinkingAvailability(levels), { kind: "known", hint: null });
  }
});

test("unknown and unsupported hints are different strings", () => {
  assert.notEqual(THINKING_UNKNOWN_HINT, THINKING_UNSUPPORTED_HINT);
});
