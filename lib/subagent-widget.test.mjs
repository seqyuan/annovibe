import assert from "node:assert/strict";
import test from "node:test";

const {
  classifyExtensionWidgets,
  collectLeafNodes,
  isMachineWidget,
  parseSubagentAsyncWidget,
  summarizeSubagentSnapshot,
  MAX_SNAPSHOT_LABEL,
  MAX_SNAPSHOT_RUNS,
  MAX_WIDGET_LINE_CHARS,
  SUBAGENT_ASYNC_PREFIX,
} = await import("./subagent-widget.ts");

/** Shape of the payload an operator actually saw in the composer strip. */
function snapshotPayload(overrides = {}) {
  return {
    kind: "pi-subagents.async-status-snapshot",
    version: 1,
    generatedAt: 1793606376058,
    caps: { maxRuns: 20, maxChildrenPerNode: 8, maxDepth: 3, maxStringLength: 160, maxSerializedBytes: 32768 },
    omitted: { runs: 0, children: 0, byteLimitExceeded: false },
    runs: [
      {
        id: "c2d19e5b",
        kind: "workflow",
        label: "reviewer, reviewer, reviewer",
        state: "running",
        startedAt: 1793606334471,
        children: [
          {
            id: "lane-a-worker-core",
            kind: "step",
            label: "Review worker runtime correctness invariants",
            state: "running",
            startedAt: 1793606335629,
            agent: "reviewer",
            model: "deeprouter/claude-opus-5-5",
            thinking: "high",
          },
          { id: "lane-b-web-client", kind: "step", label: "Review web client state sync", state: "running", agent: "reviewer", model: "google/gemini-3.1-pro-preview" },
          { id: "lane-c-cross-cutting", kind: "step", label: "Review contracts release security tests", state: "failed", agent: "reviewer", model: "moonshotai-cn/kimi-k3.1-pro" },
        ],
      },
    ],
    ...overrides,
  };
}

function widget(snapshot, key = "subagent-async") {
  return { key, lines: [`${SUBAGENT_ASYNC_PREFIX}${JSON.stringify(snapshot)}`] };
}

test("parses the real async-status snapshot into leaf counts", () => {
  const snapshot = parseSubagentAsyncWidget(widget(snapshotPayload()).lines);
  assert.ok(snapshot);
  // The workflow node is a container, not an agent: only its three lanes count.
  assert.equal(snapshot.runs.length, 1);
  const leaves = collectLeafNodes(snapshot);
  assert.equal(leaves.length, 3);
  assert.deepEqual(leaves.map((entry) => entry.node.state), ["running", "running", "failed"]);
  assert.equal(leaves[0].node.model, "deeprouter/claude-opus-5-5");
  assert.equal(leaves[0].node.thinking, "high");
  assert.equal(leaves[0].parentId, "c2d19e5b");
  assert.equal(leaves[0].depth, 1);
});

test("summarizes non-zero buckets in a fixed order", () => {
  const snapshot = parseSubagentAsyncWidget(widget(snapshotPayload()).lines);
  const summary = summarizeSubagentSnapshot(snapshot);
  assert.equal(summary.text, "subagents: 2 running · 1 failed");
  assert.equal(summary.tone, "active");
  assert.deepEqual(summary.counts, { running: 2, failed: 1, queued: 0, complete: 0 });

  assert.deepEqual(summarizeSubagentSnapshot(null), {
    text: "",
    tone: "idle",
    counts: { running: 0, failed: 0, queued: 0, complete: 0 },
  });
  assert.equal(summarizeSubagentSnapshot({ runs: [], omitted: 0 }).text, "");
});

test("a failed-only run reports the error tone", () => {
  const snapshot = parseSubagentAsyncWidget(widget(snapshotPayload({
    runs: [{ id: "a", kind: "subagent", label: "worker", state: "failed" }],
  })).lines);
  const summary = summarizeSubagentSnapshot(snapshot);
  assert.equal(summary.text, "subagents: 1 failed");
  assert.equal(summary.tone, "error");
});

test("malformed payloads return null and never throw", () => {
  const cases = [
    [],
    [""],
    ["not a payload"],
    [`${SUBAGENT_ASYNC_PREFIX}{ truncated`],
    [`${SUBAGENT_ASYNC_PREFIX}[]`],
    [`${SUBAGENT_ASYNC_PREFIX}null`],
    widget(snapshotPayload({ kind: "something.else" })).lines,
    widget(snapshotPayload({ version: 2 })).lines,
    widget(snapshotPayload({ runs: "not-an-array" })).lines,
    widget(snapshotPayload({ runs: undefined })).lines,
  ];
  for (const lines of cases) {
    assert.equal(parseSubagentAsyncWidget(lines), null, JSON.stringify(lines).slice(0, 80));
  }
});

test("caps: runs, label length, and oversized lines", () => {
  // 200 short runs stay under the line cap, so the run cap is what clips them.
  const manyRuns = Array.from({ length: 200 }, (_, index) => ({
    id: `r${index}`, kind: "subagent", label: "a", state: "running",
  }));
  const capped = parseSubagentAsyncWidget(widget(snapshotPayload({ runs: manyRuns })).lines);
  assert.equal(capped.runs.length, MAX_SNAPSHOT_RUNS);

  // Big enough to need truncation, small enough that the line still parses
  // (a 1 MB label would trip the pre-parse line cap instead, tested below).
  const longLabel = "x".repeat(20_000);
  const longLabeled = parseSubagentAsyncWidget(widget(snapshotPayload({
    runs: [{ id: "a", kind: "subagent", label: longLabel, state: "running" }],
  })).lines);
  assert.ok(longLabeled.runs[0].label.length <= MAX_SNAPSHOT_LABEL);
  assert.ok(longLabeled.runs[0].label.endsWith("…"));

  // Rejected before JSON.parse: the extension itself caps at 32 KB.
  const huge = [`${SUBAGENT_ASYNC_PREFIX}${"x".repeat(MAX_WIDGET_LINE_CHARS + 1)}`];
  assert.equal(parseSubagentAsyncWidget(huge), null);
});

test("shape abuse degrades instead of throwing", () => {
  const snapshot = parseSubagentAsyncWidget(widget(snapshotPayload({
    runs: [
      null,
      42,
      { id: "ok", kind: "nonsense", label: "x", state: "weird" },
      { id: "kids", kind: "workflow", label: "w", state: "running", children: "not-an-array" },
      { id: "deep", kind: "workflow", label: "d", state: "running", children: [{ id: "d1", label: "d1", state: "running", children: [{ id: "d2", label: "d2", state: "running", children: [{ id: "d3", label: "d3", state: "running", children: [{ id: "d4", label: "d4", state: "running" }] }] }] }] },
      { id: "ch", kind: "workflow", label: "c", state: "running", children: Array.from({ length: 100 }, (_, index) => ({ id: `c${index}`, label: `c${index}`, state: "running" })) },
    ],
  })).lines);
  assert.ok(snapshot);
  // null/42 dropped, the rest kept.
  assert.deepEqual(snapshot.runs.map((run) => run.id), ["ok", "kids", "deep", "ch"]);
  assert.equal(snapshot.runs[0].kind, "unknown");
  assert.equal(snapshot.runs[0].state, "unknown");
  assert.deepEqual(snapshot.runs[1].children, []);
  assert.ok(snapshot.runs[3].children.length <= 8);
  // depth is bounded: the 4th nesting level is not retained.
  const depth = (node) => (node.children.length === 0 ? 0 : 1 + Math.max(...node.children.map(depth)));
  assert.ok(depth(snapshot.runs[2]) <= 3);
  // An unknown state never lands in a real bucket.
  // leaves: "kids" + the deepest retained step + the 8 capped children of "ch"
  assert.deepEqual(summarizeSubagentSnapshot(snapshot).counts, { running: 10, failed: 0, queued: 0, complete: 0 });
});

test("classifyExtensionWidgets never lets a protocol payload reach the renderer", () => {
  const human = { key: "todo", lines: ["2 items left"], placement: "belowEditor" };
  const inspect = { key: "subagent-inspect", lines: ["PI_SUBAGENT_INSPECT_JSON:{\"kind\":\"pi-subagents.inspect-reply\"}"] };
  const unknownMachine = { key: "whatever", lines: ["PI_SOMETHING_NEW_JSON:{}"] };
  const broken = { key: "subagent-async", lines: ["PI_SUBAGENT_ASYNC_JSON:{oops"] };

  const classified = classifyExtensionWidgets([
    human,
    widget(snapshotPayload()),
    inspect,
    unknownMachine,
    broken,
  ]);

  assert.deepEqual(classified.humanWidgets, [human]);
  assert.equal(classified.humanWidgets[0].placement, "belowEditor");
  assert.ok(classified.snapshot);
  const rendered = JSON.stringify(classified.humanWidgets);
  assert.equal(rendered.includes("PI_"), false, "no machine payload may survive classification");
  assert.equal(rendered.includes("async-status-snapshot"), false);
});

test("a later snapshot replaces an earlier one", () => {
  const classified = classifyExtensionWidgets([
    widget(snapshotPayload({ runs: [{ id: "a", kind: "subagent", label: "a", state: "running" }] })),
    widget(snapshotPayload({ runs: [{ id: "a", kind: "subagent", label: "a", state: "complete" }] })),
  ]);
  assert.equal(summarizeSubagentSnapshot(classified.snapshot).text, "subagents: 1 complete");
});

test("isMachineWidget covers the known key and the generic prefix", () => {
  assert.equal(isMachineWidget({ key: "subagent-async", lines: [] }), true);
  assert.equal(isMachineWidget({ key: "subagent-inspect", lines: ["PI_SUBAGENT_INSPECT_JSON:{}"] }), true);
  assert.equal(isMachineWidget({ key: "subagent-inspect", lines: [] }), false);
  assert.equal(isMachineWidget({ key: "todo", lines: ["plain text"] }), false);
});

test("lanes the extension dropped are counted in the summary", () => {
  const parsed = parseSubagentAsyncWidget(widget(snapshotPayload({ omitted: { runs: 2, children: 0 } })).lines);
  assert.ok(parsed);
  // `omitted` stays the collapsed total so existing callers keep working.
  assert.equal(parsed.omitted, 2);
  assert.deepEqual(parsed.omittedDetail, { runs: 2, children: 0, byteLimitExceeded: false });
  const summary = summarizeSubagentSnapshot(parsed);
  assert.equal(summary.text, "subagents: 2 running · 1 failed · +2 not shown");
});

test("nothing omitted prints no suffix", () => {
  const parsed = parseSubagentAsyncWidget(widget(snapshotPayload({ omitted: { runs: 0, children: 0 } })).lines);
  const summary = summarizeSubagentSnapshot(parsed);
  assert.equal(summary.text.includes("not shown"), false);
  assert.equal(summary.text, "subagents: 2 running · 1 failed");
  // The suffix is a fact, not decoration: absent data must stay absent.
  assert.equal(summarizeSubagentSnapshot({ runs: [], omitted: 0 }).text, "");
});

test("runs + children are both counted, and the suffix survives the 120-char cap", () => {
  const manyRuns = Array.from({ length: 20 }, (_, index) => ({
    id: `r${index}`, kind: "subagent", label: `lane ${index}`, state: "running",
  }));
  const parsed = parseSubagentAsyncWidget(widget(snapshotPayload({
    runs: manyRuns,
    omitted: { runs: 2, children: 3, byteLimitExceeded: true },
  })).lines);
  assert.equal(parsed.omitted, 5);
  const summary = summarizeSubagentSnapshot(parsed);
  assert.equal(summary.counts.running, 20);
  assert.ok(summary.text.length <= 120);
  // Trimmed from the tail, never from the honesty suffix.
  assert.equal(summary.text.endsWith("+5 not shown"), true);
});

test("a byte-limit drop with zero counted nodes adds no '+0' noise", () => {
  const parsed = parseSubagentAsyncWidget(widget(snapshotPayload({
    runs: [{ id: "a", kind: "subagent", label: "worker", state: "complete" }],
    omitted: { runs: 0, children: 0, byteLimitExceeded: true },
  })).lines);
  assert.equal(parsed.omittedDetail.byteLimitExceeded, true);
  assert.equal(summarizeSubagentSnapshot(parsed).text, "subagents: 1 complete");
});

// ── R6-F6：快照状态枚举必须与唯一状态表同步 ──────────────────────────────────
//
// 这份列表曾经是第四份手写枚举。它与上游当时逐字一致，所以看不出问题；一旦漂移，
// `mergeSnapshotRuns()` 会把新状态映射成 `null`（`unknown`）并静默回退旧状态 ——
// 一个上游新加的终态会在面板上永远显示成 `running`。这条测试在有人手写一张更短的
// 列表时立刻变红（删掉 `rejected` / `partial` 都会）。

test("every upstream run state survives widget parsing", async () => {
  const { SUBAGENT_UPSTREAM_RUN_STATES } = await import("./subagent-run-states.ts");
  const snapshot = parseSubagentAsyncWidget(widget(snapshotPayload({
    runs: SUBAGENT_UPSTREAM_RUN_STATES.map((state) => ({
      id: `lane-${state}`,
      kind: "subagent",
      label: state,
      state,
    })),
  })).lines);
  assert.ok(snapshot);
  // 上游状态一个都不许被折成 `unknown`。
  assert.deepEqual(snapshot.runs.map((run) => run.state), [...SUBAGENT_UPSTREAM_RUN_STATES]);
  // 而真的不认识的写法仍然降级（不能顺手把枚举放宽成 string）。
  const weird = parseSubagentAsyncWidget(widget(snapshotPayload({
    runs: [{ id: "x", kind: "subagent", label: "x", state: "not-a-state" }],
  })).lines);
  assert.equal(weird.runs[0].state, "unknown");
});
