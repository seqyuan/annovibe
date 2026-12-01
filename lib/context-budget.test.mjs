import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const {
  clampContextBudget,
  budgetForTier,
  effectiveContextWindow,
  withContextBudget,
  parseContextBudget,
  CONTEXT_BUDGET_TIERS,
  MIN_CONTEXT_BUDGET,
} = await import("./context-budget.ts");

test("只缩不涨：超过模型窗口的请求一律作废，不是钳到窗口", () => {
  // 钳到窗口会产出一个「等于窗口的覆盖」——与「没有覆盖」两种拼写一个状态。
  assert.equal(clampContextBudget(1_000_000, 128_000), null);
  assert.equal(clampContextBudget(128_000, 128_000), null);
  assert.equal(clampContextBudget(127_999, 128_000), 127_999);
  assert.equal(clampContextBudget(64_000, 128_000), 64_000);
});

test("模型窗口未知时永远不接受覆盖——没有可钳制的上限", () => {
  for (const window of [0, -1, Number.NaN, undefined, null, "128000"]) {
    assert.equal(clampContextBudget(50_000, window), null, `window=${String(window)}`);
  }
});

test("非法请求值退化为「跟随模型」，不抛错", () => {
  for (const bad of [undefined, null, "64000", {}, Number.NaN, Infinity, 0, -5]) {
    assert.equal(clampContextBudget(bad, 128_000), null, `requested=${String(bad)}`);
  }
});

test("下限保护：小于 MIN 的请求抬到 MIN，而不是接受一个饿死回复的预算", () => {
  assert.equal(clampContextBudget(100, 128_000), MIN_CONTEXT_BUDGET);
  assert.equal(clampContextBudget(MIN_CONTEXT_BUDGET, 128_000), MIN_CONTEXT_BUDGET);
});

test("下限必须给回复留出空间——pi 用同一个窗口算 max_tokens（实测 4096 会截断成 1 token）", () => {
  // pi-ai clampMaxTokensToContext: room = window - input - max(4096, input*0.15)，
  // 再 max(1, room)。所以窗口必须显著大于「输入 + 4096 安全边际」。
  // 32768 同时覆盖 pi 的压缩 reserve（默认 16384）与一个可用的回答长度。
  assert.ok(MIN_CONTEXT_BUDGET >= 32768, `下限过低会饿死回复：${MIN_CONTEXT_BUDGET}`);
  // 小窗口模型：下限 >= 窗口 ⇒ 没有覆盖（而不是把窗口压到不可用）
  assert.equal(clampContextBudget(8192, 32768), null);
  assert.equal(clampContextBudget(1000, 16384), null);
  assert.equal(budgetForTier(0.25, 32768), null);
});

test("相对档位：1 永远是 null，其余按比例换算", () => {
  assert.deepEqual([...CONTEXT_BUDGET_TIERS], [1, 0.5, 0.25]);
  assert.equal(budgetForTier(1, 200_000), null);
  assert.equal(budgetForTier(0.5, 200_000), 100_000);
  assert.equal(budgetForTier(0.25, 200_000), 50_000);
  // 同一个档位对任何模型都成立（固定 300K 做不到这点）
  assert.equal(budgetForTier(0.5, 128_000), 64_000);
  assert.equal(budgetForTier(0.5, 1_000_000), 500_000);
});

test("非闭集档位与未知窗口都拒绝", () => {
  for (const tier of [0.75, 2, 0, -1, "0.5", null]) {
    assert.equal(budgetForTier(tier, 200_000), null, `tier=${String(tier)}`);
  }
  assert.equal(budgetForTier(0.5, 0), null);
});

test("有效窗口：有覆盖用覆盖，没有就用模型窗口", () => {
  assert.equal(effectiveContextWindow(128_000, 64_000), 64_000);
  assert.equal(effectiveContextWindow(128_000, null), 128_000);
  // 覆盖大于窗口时忽略它，绝不放大
  assert.equal(effectiveContextWindow(128_000, 1_000_000), 128_000);
  assert.equal(effectiveContextWindow(0, 64_000), 0);
});

test("withContextBudget 克隆而非就地改写——共享的目录对象不能被污染", () => {
  const catalogModel = { id: "m", provider: "p", contextWindow: 128_000, reasoning: true };
  const scoped = withContextBudget(catalogModel, 64_000);
  assert.equal(scoped.contextWindow, 64_000);
  assert.equal(catalogModel.contextWindow, 128_000, "原对象被改写了：每个用该模型的会话都会受影响");
  assert.notEqual(scoped, catalogModel);
  // 其余字段原样带过去（thinkingLevelMap / inputLimits 等都在 Model 上）
  assert.equal(scoped.reasoning, true);
  assert.equal(scoped.id, "m");
});

test("没有覆盖时返回原对象本身，无覆盖路径与今天逐字节相同", () => {
  const model = { contextWindow: 128_000 };
  assert.equal(withContextBudget(model, null), model);
  assert.equal(withContextBudget(model, 1_000_000), model);
});

test("线上投影只接受正数或 null", () => {
  assert.equal(parseContextBudget(64_000), 64_000);
  assert.equal(parseContextBudget(64_000.7), 64_000);
  for (const bad of [undefined, null, 0, -1, "64000", Number.NaN, Infinity, {}]) {
    assert.equal(parseContextBudget(bad), null, `value=${String(bad)}`);
  }
});

// ── 调用点守卫 ────────────────────────────────────────────────────────────────
// 纯函数测过了不等于 UI 用对了。两条源码守卫钉住「档位必须过 budgetForTier」与
// 「运行中禁用」——直接把 tier 当 tokens 传、或忘了 disabled，单测全绿而 UI 错。

const here = dirname(fileURLToPath(import.meta.url));
const panelSource = readFileSync(join(here, "..", "components", "ContextBreakdown.tsx"), "utf8");

test("预算档位经 budgetForTier 换算，绝不把比例当 tokens 传出去", () => {
  assert.match(panelSource, /budgetForTier\(tier, budget\.modelWindow\)/);
  assert.match(panelSource, /budget\.onChange\?\.\(tierBudget\)/);
  // 反向：不能出现把 tier 本身传给 onChange 的写法
  assert.equal(/budget\.onChange\?\.\(tier\)/.test(panelSource), false);
});

test("预算控件与思考/压缩同规则：运行中禁用（set_context_budget 是 idle-gated）", () => {
  assert.match(panelSource, /disabled=\{budget\.disabled === true \|\| !budget\.onChange\}/);
  const gate = readFileSync(join(here, "agent-command-gate.ts"), "utf8");
  assert.match(gate, /"set_context_budget"/);
});
