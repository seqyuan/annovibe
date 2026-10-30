import assert from "node:assert/strict";
import test from "node:test";

const { buildContextBreakdown } = await import("./context-breakdown.ts");

test("没有 systemPrompt 时不做分桶，只给一个精确的 used 段", () => {
  const b = buildContextBreakdown({ contextWindow: 200_000, tokens: 12_345 });

  assert.equal(b.used, 12_345);
  assert.equal(b.window, 200_000);
  assert.equal(b.remaining, 187_655);
  assert.equal(b.percent, 12_345 / 200_000);
  assert.equal(b.systemPromptEstimate, null);
  assert.equal(b.conversationEstimate, null);
  assert.equal(b.segments.length, 1);
  assert.deepEqual(b.segments[0], { key: "used", label: "已用", tokens: 12_345, estimated: false });

  // null / 空白提示同样视为「没有」
  for (const systemPrompt of [null, undefined, "", "   \n"]) {
    const empty = buildContextBreakdown({ contextWindow: 1000, tokens: 100, systemPrompt });
    assert.equal(empty.systemPromptEstimate, null);
    assert.equal(empty.conversationEstimate, null);
    assert.equal(empty.segments.length, 1);
  }
});

test("有 systemPrompt 时按 4 字符 ≈ 1 token 粗估并与 used 拆分", () => {
  const systemPrompt = "x".repeat(4000); // 4000 / 4 = 1000
  const b = buildContextBreakdown({ contextWindow: 10_000, tokens: 3000, systemPrompt });

  assert.equal(b.systemPromptEstimate, 1000);
  assert.equal(b.conversationEstimate, 2000);
  assert.equal(b.systemPromptEstimate + b.conversationEstimate, b.used);

  assert.equal(b.segments.length, 2);
  assert.deepEqual(b.segments[0], { key: "system", label: "系统提示", tokens: 1000, estimated: true });
  assert.deepEqual(b.segments[1], { key: "conversation", label: "对话", tokens: 2000, estimated: true });
  assert.ok(b.segments.every((s) => s.estimated));

  // 非整除时向上取整（粗估偏保守）
  assert.equal(buildContextBreakdown({ contextWindow: 10_000, tokens: 10, systemPrompt: "abcde" }).systemPromptEstimate, 2);
});

test("系统提示估算大于 used 时对话段钳到 0，不会出现负数", () => {
  const b = buildContextBreakdown({
    contextWindow: 10_000,
    tokens: 500,
    systemPrompt: "y".repeat(8000), // 估算 2000 tokens > used 500
  });

  assert.equal(b.systemPromptEstimate, 2000);
  assert.equal(b.conversationEstimate, 0);
  assert.equal(b.segments[1].tokens, 0);
});

test("tokens > window 时 percent 钳到 1，remaining 不为负", () => {
  const b = buildContextBreakdown({ contextWindow: 1000, tokens: 5000 });

  assert.equal(b.percent, 1);
  assert.equal(b.remaining, 0);
  assert.equal(b.used, 5000);
});

test("窗口未知或异常输入不产生 NaN / 负值", () => {
  for (const contextWindow of [0, -1, Number.NaN]) {
    const b = buildContextBreakdown({ contextWindow, tokens: 123 });
    assert.equal(b.window, 0);
    assert.equal(b.percent, 0);
    assert.equal(b.remaining, 0);
  }

  const negativeTokens = buildContextBreakdown({ contextWindow: 1000, tokens: -50 });
  assert.equal(negativeTokens.used, 0);
  assert.equal(negativeTokens.remaining, 1000);
});
