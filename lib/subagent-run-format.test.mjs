import assert from "node:assert/strict";
import test from "node:test";

const { formatRunDuration, formatRunUsageLine, truncateText } = await import("./subagent-run-format.ts");

function usage(overrides = {}) {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0, ...overrides };
}

test("nothing to say prints nothing (no separator debris)", () => {
  assert.equal(formatRunUsageLine({}), "");
  assert.equal(formatRunUsageLine({ agent: "", model: "   ", toolCount: undefined }), "");
});

test("a single field prints alone, with no leading or trailing separator", () => {
  assert.equal(formatRunUsageLine({ agent: "reviewer" }), "reviewer");
  assert.equal(formatRunUsageLine({ model: "deepseek/deepseek-flash:high" }), "deepseek/deepseek-flash:high");
  assert.equal(formatRunUsageLine({ toolCount: 91 }), "91 tools");
});

test("tokens are printed input→output through formatTokenCount", () => {
  assert.equal(
    formatRunUsageLine({ usage: usage({ input: 115_000, output: 56_000 }) }),
    "115k→56k tok",
  );
  // Small counts keep the raw number; the million threshold switches units.
  assert.equal(formatRunUsageLine({ usage: usage({ input: 999, output: 12 }) }), "999→12 tok");
  assert.equal(
    formatRunUsageLine({ usage: usage({ input: 1_500_000, output: 32_000 }) }),
    "1.5M→32k tok",
  );
});

test("an all-zero usage object is not a measurement and is dropped", () => {
  assert.equal(formatRunUsageLine({ usage: usage() }), "");
  assert.equal(formatRunUsageLine({ toolCount: 3, usage: usage() }), "3 tools");
});

test("a legacy single token count is the fallback when usage is absent", () => {
  assert.equal(formatRunUsageLine({ tokens: 171_000 }), "171k tok");
  // `usage` wins when both are present: two readings side by side would confuse.
  assert.equal(
    formatRunUsageLine({ usage: usage({ input: 115_000, output: 56_000 }), tokens: 171_000 }),
    "115k→56k tok",
  );
  assert.equal(formatRunUsageLine({ tokens: 0 }), "");
});

test("durations under a minute stay in rounded seconds", () => {
  assert.equal(formatRunUsageLine({ durationMs: 12_400 }), "12s");
  assert.equal(formatRunUsageLine({ durationMs: 0 }), "0s");
});

test("61 s folds into 1m1s", () => {
  assert.equal(formatRunUsageLine({ durationMs: 61_000 }), "1m1s");
  assert.equal(formatRunDuration(372_000), "6m12s");
  assert.equal(formatRunDuration(59_999), "1m0s", "rounding happens once, on seconds");
  assert.equal(formatRunDuration(undefined), undefined);
  assert.equal(formatRunDuration(Number.NaN), undefined);
});

test("detached outranks exitCode: no exit is printed for a handed-off run", () => {
  const line = formatRunUsageLine({ agent: "reviewer", exitCode: -2, detached: true });
  assert.equal(line, "reviewer · detached");
  assert.equal(line.includes("exit"), false);
});

test("exit codes print as-is, including 0", () => {
  assert.equal(formatRunUsageLine({ exitCode: 0 }), "exit 0");
  assert.equal(formatRunUsageLine({ agent: "reviewer", exitCode: 2 }), "reviewer · exit 2");
});

test("the full line matches the panel's documented shape", () => {
  assert.equal(
    formatRunUsageLine({
      agent: "reviewer",
      model: "deepseek/deepseek-flash:high",
      toolCount: 91,
      usage: usage({ input: 115_000, output: 56_000 }),
      durationMs: 372_000,
      exitCode: 0,
    }),
    "reviewer · deepseek/deepseek-flash:high · 91 tools · 115k→56k tok · 6m12s · exit 0",
  );
});

test("separators never repeat and never trail, whatever is missing", () => {
  const fieldSets = [
    {},
    { agent: "a" },
    { agent: "a", toolCount: 2 },
    { model: "m", durationMs: 1500 },
    { agent: "a", usage: usage({ input: 1, output: 2 }) },
    { toolCount: 2, exitCode: 1 },
    { mode: "workflow", resultCount: 3, model: "m", durationMs: 61_000 },
    { agent: "a", mode: "workflow", resultCount: 3, model: "m", toolCount: 1, usage: usage({ input: 5, output: 6 }), durationMs: 372_000, exitCode: 0 },
  ];
  for (const input of fieldSets) {
    const line = formatRunUsageLine(input);
    assert.equal(line.startsWith(" · "), false, JSON.stringify(input));
    assert.equal(line.endsWith(" · "), false, JSON.stringify(input));
    assert.equal(line.includes("· ·"), false, JSON.stringify(input));
    assert.equal(line.includes("  "), false, JSON.stringify(input));
  }
});

test("a multi-child run prints its result count, a single child does not", () => {
  assert.equal(formatRunUsageLine({ mode: "chain", resultCount: 3 }), "chain · 3 results");
  assert.equal(formatRunUsageLine({ mode: "single", resultCount: 1 }), "single");
});

test("truncateText is the shared preview helper", () => {
  assert.equal(truncateText(undefined), undefined);
  assert.equal(truncateText("   "), undefined);
  assert.equal(truncateText("  hi  "), "hi");
  assert.equal(truncateText("x".repeat(5), 3), "xxx...");
});
