import assert from "node:assert/strict";
import test from "node:test";

const {
  SUBAGENT_DEFAULT_DETAIL_VIEW,
  SUBAGENT_DETAIL_VIEWS,
  parseSubagentIntParam,
  parseSubagentViewParam,
} = await import("./subagent-params.ts");

/**
 * 钻取路由的参数校验（docs/tech-debt.md §21 item 3）。
 *
 * 这两个函数原来写在 `app/api/sessions/[id]/subagents/[runId]/route.ts` 里，
 * `npm test` 扫不到。行为**一字未改**地搬出来：本文件钉的是"搬动没有顺手放宽"，
 * 尤其是 `""` / `"-1"` / `"1e3"` / `"+5"` 这四种"看起来像数字但不是参数"的输入。
 */

const LIMIT = { fallback: 40, min: 1, max: 100 };

test("absent parameter falls back; nothing else does", () => {
  assert.equal(parseSubagentIntParam(null, LIMIT.fallback, LIMIT.min, LIMIT.max), 40);
  // `?limit=` 是**非法**，不是默认值：客户端 bug 不能静默拿到 40 条。
  assert.equal(parseSubagentIntParam("", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("   ", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
});

test("plain integers are accepted, including zero where the range allows it", () => {
  assert.equal(parseSubagentIntParam("7", LIMIT.fallback, LIMIT.min, LIMIT.max), 7);
  assert.equal(parseSubagentIntParam(" 7 ", LIMIT.fallback, LIMIT.min, LIMIT.max), 7, "两端空白被 trim");
  assert.equal(parseSubagentIntParam("007", LIMIT.fallback, LIMIT.min, LIMIT.max), 7, "前导零是整数 7");
  assert.equal(parseSubagentIntParam("0", 0, 0, 16), 0);
  assert.equal(parseSubagentIntParam("1", LIMIT.fallback, LIMIT.min, LIMIT.max), 1, "下界含");
  assert.equal(parseSubagentIntParam("100", LIMIT.fallback, LIMIT.min, LIMIT.max), 100, "上界含");
});

test("range violations are rejected, not clamped", () => {
  assert.equal(parseSubagentIntParam("0", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("-1", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("101", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  // 上界的真实调用点：`offset` 用的是 `Number.MAX_SAFE_INTEGER`，超一个就必须拒。
  assert.equal(parseSubagentIntParam("9007199254740991", 0, 0, Number.MAX_SAFE_INTEGER), 9007199254740991);
  assert.equal(parseSubagentIntParam("9007199254740992", 0, 0, Number.MAX_SAFE_INTEGER), null, "超出 safe integer");
  assert.equal(parseSubagentIntParam("99999999999999999999", 0, 0, Number.MAX_SAFE_INTEGER), null);
});

test("the four near-miss shapes are all rejected", () => {
  // 用户/客户端最常手写的四种"数字"：指数、正号、小数、非数字后缀。
  assert.equal(parseSubagentIntParam("1e3", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("+5", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("1.0", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("7px", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("0x10", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("NaN", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
  assert.equal(parseSubagentIntParam("Infinity", LIMIT.fallback, LIMIT.min, LIMIT.max), null);
});

test("a negative range is honoured (it is not silently treated as 0..max)", () => {
  assert.equal(parseSubagentIntParam("-1", 0, -10, 10), -1);
  assert.equal(parseSubagentIntParam("-11", 0, -10, 10), null);
});

test("view is a closed set and absent means full", () => {
  assert.equal(parseSubagentViewParam(null), "full");
  assert.equal(parseSubagentViewParam(null), SUBAGENT_DEFAULT_DETAIL_VIEW);
  for (const view of SUBAGENT_DETAIL_VIEWS) {
    assert.equal(parseSubagentViewParam(view), view);
  }
  assert.equal(parseSubagentViewParam("  timeline  "), "timeline", "两端空白被 trim");
  assert.equal(parseSubagentViewParam(""), null);
  assert.equal(parseSubagentViewParam("Timeline"), null, "大小写不折叠");
  assert.equal(parseSubagentViewParam("timeline,output"), null);
  assert.equal(parseSubagentViewParam("all"), null);
  assert.deepEqual([...SUBAGENT_DETAIL_VIEWS], ["timeline", "output", "full"]);
});
