import assert from "node:assert/strict";
import test from "node:test";

const { describeCompactionOutcome, COMPACTION_NO_SHRINK_NOTE } = await import("./compaction-outcome.ts");

test("正常收缩：保留旧文案格式", () => {
  const s = describeCompactionOutcome({ tokensBefore: 1000, tokensAfter: 400, reducedBy: 600 });
  assert.equal(s, "Compacted ~1000 → ~400 tokens (−600)");
});

test("P2c：reducedBy===0 追加估算口径提示，不是错误", () => {
  const s = describeCompactionOutcome({ tokensBefore: 1000, tokensAfter: 1000, reducedBy: 0 });
  assert.ok(s.includes(COMPACTION_NO_SHRINK_NOTE));
  assert.ok(s.includes("Compacted"));
});

test("P2c：after >= before（量纲不一致可成立）也追加提示", () => {
  const s = describeCompactionOutcome({ tokensBefore: 1000, tokensAfter: 1100, reducedBy: 0 });
  assert.ok(s.includes(COMPACTION_NO_SHRINK_NOTE));
});

test("P2b：cost 非空时附上摘要成本", () => {
  const s = describeCompactionOutcome({ tokensBefore: 1000, tokensAfter: 400, reducedBy: 600, cost: 0.0012 });
  assert.ok(s.includes("摘要成本 $0.0012"));
});

test("只有 cost、没有 token 反馈仍显示", () => {
  const s = describeCompactionOutcome({ cost: 0.02 });
  assert.equal(s, "摘要成本 $0.02");
});

test("什么都没有返回 null（不显示信息行）", () => {
  assert.equal(describeCompactionOutcome({}), null);
  assert.equal(describeCompactionOutcome({ tokensBefore: null, tokensAfter: null, reducedBy: null, cost: null }), null);
});