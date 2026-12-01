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

// --- 5 段实测路径（lib/prompt-sections.ts 提供精确字符数） ---

const SECTIONS = { persona: 4000, tools: 8000, skills: 1200, runtime: 800 }; // 1000/2000/300/200 tokens

test("有 sections 时走 5 段，字符数精确、token 仍是粗估", () => {
  const b = buildContextBreakdown({ contextWindow: 20_000, tokens: 8000, sections: SECTIONS });

  assert.deepEqual(b.segments.map((s) => s.key), ["persona", "tools", "skills", "runtime", "conversation"]);
  assert.deepEqual(b.segments.map((s) => s.label), ["人格与记忆", "工具与项目指令", "技能", "运行时指令", "消息与其他"]);
  assert.deepEqual(b.segments.map((s) => s.chars), [4000, 8000, 1200, 800, undefined]);
  assert.deepEqual(b.segments.map((s) => s.tokens), [1000, 2000, 300, 200, 4500]);
  assert.ok(b.segments.every((s) => s.estimated), "token 列一律是粗估，不能有一段自称精确");

  // 五段之和 == used（粗估未超出时）
  assert.equal(b.segments.reduce((n, s) => n + s.tokens, 0), b.used);
  assert.equal(b.systemPromptEstimate, 3500);
  assert.equal(b.conversationEstimate, 4500);
});

test("最后一段叫「消息与其他」——它是减法，含未归因部分，不是纯对话", () => {
  const b = buildContextBreakdown({ contextWindow: 20_000, tokens: 8000, sections: SECTIONS });
  const last = b.segments.at(-1);
  assert.equal(last.label, "消息与其他");
  assert.equal(last.chars, undefined, "减法段没有精确字符数，不能假装有");
});

test("为 0 的段不渲染，但全 0 与 null 是两回事", () => {
  const noSkills = buildContextBreakdown({
    contextWindow: 20_000, tokens: 8000,
    sections: { persona: 4000, tools: 8000, skills: 0, runtime: 0 },
  });
  assert.deepEqual(noSkills.segments.map((s) => s.key), ["persona", "tools", "conversation"]);

  // 全 0 = 测到了「没有系统提示」→ 单段精确 used
  const allZero = buildContextBreakdown({
    contextWindow: 20_000, tokens: 8000,
    sections: { persona: 0, tools: 0, skills: 0, runtime: 0 },
  });
  assert.deepEqual(allZero.segments, [{ key: "used", label: "已用", tokens: 8000, estimated: false }]);

  // null = 没测量 → 退回 2 段粗估路径（老服务端）
  const legacy = buildContextBreakdown({
    contextWindow: 20_000, tokens: 8000, sections: null, systemPrompt: "x".repeat(4000),
  });
  assert.deepEqual(legacy.segments.map((s) => s.key), ["system", "conversation"]);
});

test("sections 优先于 systemPrompt，不会两条路径重复计账", () => {
  const b = buildContextBreakdown({
    contextWindow: 20_000, tokens: 8000, sections: SECTIONS, systemPrompt: "y".repeat(100_000),
  });
  assert.equal(b.systemPromptEstimate, 3500, "用了 sections 就不能再把整份 prompt 估一遍");
});

test("粗估超过 used 时减法段钳到 0，不出现负数", () => {
  const b = buildContextBreakdown({ contextWindow: 20_000, tokens: 100, sections: SECTIONS });
  assert.equal(b.conversationEstimate, 0);
  assert.equal(b.segments.at(-1).tokens, 0);
  assert.ok(b.segments.every((s) => s.tokens >= 0));
});

test("非整除字符数向上取整，与 2 段路径同一约定", () => {
  const b = buildContextBreakdown({
    contextWindow: 20_000, tokens: 8000,
    sections: { persona: 5, tools: 0, skills: 0, runtime: 0 },
  });
  assert.equal(b.segments[0].tokens, 2);
  assert.equal(b.segments[0].chars, 5);
});
