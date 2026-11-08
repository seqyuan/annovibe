import assert from "node:assert/strict";
import test from "node:test";

const {
  buildSubagentRows,
  hiddenRowLabel,
  isSubagentHiddenRow,
} = await import("./subagent-tree-model.ts");
const { parseSubagentAsyncWidget, summarizeSubagentSnapshot, MAX_SNAPSHOT_DEPTH } =
  await import("./subagent-widget.ts");
const { SUBAGENT_HIDDEN_LABEL_MAX_CHARS, SUBAGENT_TREE_MAX_DEPTH, SUBAGENT_TREE_MAX_ROWS } =
  await import("./render-limits.ts");

/* ------------------------------------------------------------------ helpers */

function run(overrides) {
  return { id: overrides.id, agent: overrides.agent ?? "reviewer", status: overrides.status ?? "running", ...overrides };
}

function node(overrides) {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "subagent",
    label: overrides.label ?? "",
    state: overrides.state ?? "running",
    children: overrides.children ?? [],
    ...overrides,
  };
}

function snapshot(runs, overrides = {}) {
  return { runs, omitted: overrides.omitted ?? 0, ...overrides };
}

/** 真实形状：workflow 容器 + 三条 lane（一条 failed）。 */
function workflowSnapshot() {
  return snapshot([
    node({
      id: "wf-1",
      kind: "workflow",
      label: "reviewer, reviewer, reviewer",
      state: "running",
      children: [
        node({ id: "lane-a", kind: "step", label: "Review runtime", state: "running", agent: "reviewer" }),
        node({ id: "lane-b", kind: "step", label: "Review web", state: "running", agent: "reviewer" }),
        node({ id: "lane-c", kind: "step", label: "Review contracts", state: "failed", agent: "reviewer" }),
      ],
    }),
  ]);
}

/** `mergeSnapshotRuns()` 的输出形状：每个叶子上都有 `nodeId === node.id`。 */
function mergedRuns() {
  return [
    run({ id: "lane-a", nodeId: "lane-a", runId: "uuid-a", status: "running", parentNodeId: "wf-1" }),
    run({ id: "lane-b", nodeId: "lane-b", runId: "uuid-b", status: "running", parentNodeId: "wf-1" }),
    run({ id: "lane-c", nodeId: "lane-c", runId: "uuid-c", status: "failed", parentNodeId: "wf-1" }),
  ];
}

/* ------------------------------------------------- 1. 平铺退化（无快照 / 畸形） */

test("no snapshot: every run is one depth-0 leaf row, in the given order", () => {
  const runs = [
    run({ id: "r1", agent: "alpha", status: "running" }),
    run({ id: "r2", agent: "beta", status: "completed", runId: "uuid-2" }),
  ];
  const { rows, hidden } = buildSubagentRows({ runs, snapshot: null });
  assert.equal(hidden, 0);
  assert.deepEqual(rows.map((row) => row.key), ["run:r1", "run:r2"]);
  assert.deepEqual(rows.map((row) => row.depth), [0, 0]);
  assert.deepEqual(rows.map((row) => row.isContainer), [false, false]);
  assert.deepEqual(rows.map((row) => row.kind), ["run", "run"]);
  assert.deepEqual(rows.map((row) => row.label), ["alpha", "beta"]);
  // 一个字段都不能多：面板的平铺 DOM 依赖"每行就是一条 run"。
  assert.deepEqual(rows.map((row) => row.rollup), [undefined, undefined]);
  assert.deepEqual(rows.map((row) => row.hidden), [undefined, undefined]);
  // run 对象本身必须原样透传（面板的 memo 与 drill-down 靠引用相等）。
  assert.equal(rows[0].run, runs[0]);
  assert.equal(rows[1].run, runs[1]);
});

test("no snapshot and no runs: nothing to render", () => {
  assert.deepEqual(buildSubagentRows({ runs: [], snapshot: null }), { rows: [], hidden: 0 });
  assert.deepEqual(buildSubagentRows({ runs: undefined, snapshot: undefined }), { rows: [], hidden: 0 });
});

test("a malformed snapshot degrades to the flat list instead of throwing", () => {
  const runs = [run({ id: "r1" })];
  for (const broken of [
    { runs: "not-an-array" },
    { runs: null },
    "nope",
    42,
    { runs: [] },
  ]) {
    const { rows, hidden } = buildSubagentRows({ runs, snapshot: broken });
    assert.deepEqual(rows.map((row) => row.key), ["run:r1"]);
    assert.equal(hidden, 0);
  }
});

/* ------------------------------------------------------- 2. 容器 / 叶子 / 缩进 */

test("a workflow container keeps its own row and its lanes hang one level below", () => {
  const runs = mergedRuns();
  const { rows, hidden } = buildSubagentRows({ runs, snapshot: workflowSnapshot() });
  assert.equal(hidden, 0);
  assert.equal(rows.length, 4);

  const [container, a, b, c] = rows;
  assert.equal(container.isContainer, true);
  assert.equal(container.kind, "workflow");
  assert.equal(container.depth, 0);
  assert.equal(container.run, undefined, "容器不是 agent：没有可渲染的行");
  assert.equal(container.label, "reviewer, reviewer, reviewer");
  assert.deepEqual(container.rollup, { running: 2, failed: 1, queued: 0, complete: 0, children: 3 });

  for (const [index, row] of [a, b, c].entries()) {
    assert.equal(row.isContainer, false);
    assert.equal(row.depth, 1);
    assert.equal(row.kind, "step");
    assert.equal(row.run, runs[index], "叶子必须拿到它自己那条 run");
    assert.equal(row.rollup, undefined);
  }
  assert.deepEqual(rows.slice(1).map((row) => row.run.status), ["running", "running", "failed"]);
});

test("nested containers indent per depth and roll up only leaves", () => {
  const snap = snapshot([
    node({
      id: "wf",
      kind: "workflow",
      label: "wf",
      children: [
        node({
          id: "step-1",
          kind: "step",
          label: "step one",
          state: "running",
          children: [
            node({ id: "leaf-1", kind: "subagent", label: "a", state: "running", agent: "a" }),
            node({ id: "leaf-2", kind: "subagent", label: "b", state: "complete", agent: "b" }),
          ],
        }),
        node({ id: "leaf-3", kind: "subagent", label: "c", state: "paused", agent: "c" }),
      ],
    }),
  ]);
  const { rows } = buildSubagentRows({ runs: [], snapshot: snap });
  assert.deepEqual(rows.map((row) => [row.kind, row.depth, row.isContainer]), [
    ["workflow", 0, true],
    ["step", 1, true],
    ["subagent", 2, false],
    ["subagent", 2, false],
    ["subagent", 1, false],
  ]);
  // 容器不算 agent：wf = 3 个叶子（2 个子节点），step-1 = 2 个叶子。
  assert.deepEqual(rows[0].rollup, { running: 1, failed: 0, queued: 1, complete: 1, children: 2 });
  assert.deepEqual(rows[1].rollup, { running: 1, failed: 0, queued: 0, complete: 1, children: 2 });
});

test("the rollup uses the same leaf buckets as the top chip", () => {
  const snap = snapshot([
    node({
      id: "wf",
      kind: "workflow",
      label: "wf",
      state: "running",
      children: [
        node({ id: "a", state: "running" }),
        node({ id: "b", state: "stopped" }),
        node({ id: "c", state: "rejected" }),
        node({ id: "d", state: "paused" }),
        node({ id: "e", state: "partial" }),
        node({ id: "f", state: "unknown" }),
        node({
          id: "g",
          kind: "step",
          children: [node({ id: "g1", state: "failed" }), node({ id: "g2", state: "queued" })],
        }),
      ],
    }),
  ]);
  const { rows } = buildSubagentRows({ runs: [], snapshot: snap });
  const rollup = rows[0].rollup;
  const chip = summarizeSubagentSnapshot(snap);
  assert.equal(rollup.running, chip.counts.running);
  assert.equal(rollup.failed, chip.counts.failed);
  assert.equal(rollup.queued, chip.counts.queued);
  assert.equal(rollup.complete, chip.counts.complete);
  // 容器（wf / g）自己不是 agent —— 计数只来自叶子。
  assert.equal(rollup.running + rollup.failed + rollup.queued + rollup.complete, 7);
});

/* ------------------------------------------------------- 3. 叶子 ↔ run 的对应 */

test("a leaf matches its run by nodeId, then by runId, then synthesizes one", () => {
  const byNodeId = run({ id: "row-1", nodeId: "leaf-1", status: "failed" });
  const byRunId = run({ id: "row-2", runId: "leaf-2", status: "completed" });
  const snap = snapshot([
    node({ id: "wf", kind: "workflow", children: [
      node({ id: "leaf-1", label: "one", state: "running" }),
      node({ id: "leaf-2", label: "two", state: "running" }),
      node({ id: "leaf-3", label: "three", state: "complete", agent: "critic", model: "m/1" }),
    ] }),
  ]);
  const { rows } = buildSubagentRows({ runs: [byNodeId, byRunId], snapshot: snap });
  const leaves = rows.filter((row) => !row.isContainer);
  assert.equal(leaves[0].run, byNodeId, "nodeId 精确匹配优先（状态以 run 为准）");
  assert.equal(leaves[1].run, byRunId, "其次 runId");
  // 第三条 run 谁都没匹配上：用快照叶子自己造一条展示行，字段与 mergeSnapshotRuns 同口径。
  assert.equal(leaves[2].run.id, "leaf-3");
  assert.equal(leaves[2].run.agent, "critic");
  assert.equal(leaves[2].run.status, "completed");
  assert.equal(leaves[2].run.task, "three");
  assert.equal(leaves[2].run.model, "m/1");
  assert.equal(leaves[2].run.nodeId, "leaf-3");
});

test("runs the snapshot does not know are appended, never dropped", () => {
  const known = mergedRuns();
  const finished = run({ id: "old-run", agent: "researcher", status: "completed", runId: "uuid-old" });
  const { rows } = buildSubagentRows({ runs: [finished, ...known], snapshot: workflowSnapshot() });
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0].kind, "workflow");
  // 快照里没有的那条排在整棵树之后，深度 0，kind "run"。
  const leftover = rows[rows.length - 1];
  assert.equal(leftover.kind, "run");
  assert.equal(leftover.depth, 0);
  assert.equal(leftover.run, finished);
  assert.equal(rows.filter((row) => row.run === finished).length, 1);
});

/* ----------------------------------------------------- 4. 深度 / 行数 / 省略 */

test("a container at the depth limit is not expanded and reports what it hides", () => {
  const deep = snapshot([
    node({ id: "l0", kind: "workflow", children: [
      node({ id: "l1", kind: "step", children: [
        node({ id: "l2", kind: "step", children: [
          node({ id: "l3a" }), node({ id: "l3b" }), node({ id: "l3c" }),
        ] }),
      ] }),
    ] }),
  ]);
  const { rows, hidden } = buildSubagentRows({ runs: [], snapshot: deep, maxDepth: 2 });
  assert.deepEqual(rows.map((row) => [row.depth, row.isContainer, row.hidden]), [
    [0, true, undefined],
    [1, true, undefined],
    [2, true, 3],
  ]);
  assert.equal(hidden, 3);
  // 上限来自 render-limits（默认与上游 MAX_SNAPSHOT_DEPTH 同一个数）。
  assert.equal(SUBAGENT_TREE_MAX_DEPTH, MAX_SNAPSHOT_DEPTH);
  const atDefault = buildSubagentRows({ runs: [], snapshot: deep });
  assert.deepEqual(atDefault.rows.map((row) => row.depth), [0, 1, 2, 3, 3, 3]);
  assert.equal(atDefault.hidden, 0);
});

test("a cyclic snapshot terminates without drawing phantom duplicates", () => {
  const loop = node({ id: "loop", kind: "workflow", state: "running", children: [] });
  loop.children = [loop, node({ id: "leaf", state: "running" })];
  const { rows, hidden } = buildSubagentRows({ runs: [], snapshot: snapshot([loop]) });
  // 环上的那个节点已经在上面画过，不再作为"子节点"重复一行。
  assert.deepEqual(rows.map((row) => row.key), ["node:loop", "node:leaf"]);
  // rollup 也靠 ancestry 止步：否则 countLeaves 会一直转下去。
  assert.deepEqual(rows[0].rollup, { running: 1, failed: 0, queued: 0, complete: 0, children: 2 });
  assert.equal(hidden, 0);
});

test("maxRows caps the content rows and still prints the honest line", () => {
  const many = snapshot([
    node({
      id: "wf",
      kind: "workflow",
      children: Array.from({ length: 6 }, (_, index) => node({ id: `lane-${index}`, state: "running" })),
    }),
  ]);
  const capped = buildSubagentRows({ runs: [], snapshot: many, maxRows: 4 });
  assert.equal(capped.rows.length, 5, "4 条内容行 + 1 条诚实行");
  assert.equal(capped.rows[4].hidden, 3);
  assert.equal(capped.rows[4].label, "+3 not shown");
  assert.equal(capped.hidden, 3);
  assert.equal(isSubagentHiddenRow(capped.rows[4]), true);
  // 诚实行不受上限约束：哪怕只剩 1 行配额，丢掉的也必须有话说。
  const tiny = buildSubagentRows({ runs: [], snapshot: many, maxRows: 1 });
  assert.equal(tiny.rows.length, 2);
  assert.equal(isSubagentHiddenRow(tiny.rows[1]), true);
  assert.equal(tiny.rows[1].hidden, 6);
});

test("the snapshot's own omission lands once, at the end, and matches the chip", () => {
  const snap = workflowSnapshot();
  snap.omitted = 2;
  snap.omittedDetail = { runs: 0, children: 2, byteLimitExceeded: false };
  const { rows, hidden } = buildSubagentRows({ runs: mergedRuns(), snapshot: snap });
  const marker = rows[rows.length - 1];
  assert.equal(isSubagentHiddenRow(marker), true);
  assert.equal(marker.hidden, 2);
  assert.equal(marker.depth, 0);
  assert.equal(marker.label, "+2 not shown");
  assert.equal(hidden, 2);
  // 与顶部 chip 同一条算式（`summarizeSubagentSnapshot()` 读的是同一个 `omittedDetail`）。
  assert.match(summarizeSubagentSnapshot(snap).text, /\+2 not shown/);
  // marker 是"诚实行"而不是 agent：绝不能带 run。
  assert.equal(marker.run, undefined);
  assert.equal(marker.isContainer, false);
});

/* ------------------------------------------------------------ 5. 面板契约 */

test("marker rows are the only rows without an agent and never claim to be containers", () => {
  const { rows } = buildSubagentRows({
    runs: [run({ id: "r1" })],
    snapshot: snapshot([node({ id: "n1" })], { omitted: 3 }),
  });
  const marker = rows[rows.length - 1];
  assert.equal(isSubagentHiddenRow(rows[0]), false, "叶子行永远不是诚实行");
  assert.equal(isSubagentHiddenRow(marker), true);
  assert.equal(marker.depth, 0, "分不出层的丢弃挂在整棵树末尾");
  assert.equal(hiddenRowLabel(0), "+0 not shown");
  assert.equal(hiddenRowLabel(12), "+12 not shown");
  assert.ok(hiddenRowLabel(10 ** 12).length <= SUBAGENT_HIDDEN_LABEL_MAX_CHARS);
});

test("duplicate node ids still produce unique row keys", () => {
  const dup = snapshot([
    node({ id: "same", kind: "workflow", children: [node({ id: "dup" }), node({ id: "dup" })] }),
    node({ id: "same" }),
  ]);
  const { rows } = buildSubagentRows({ runs: [], snapshot: dup });
  const keys = rows.map((row) => row.key);
  assert.equal(new Set(keys).size, keys.length);
});

test("an oversized snapshot stops traversing and still says something", () => {
  // 节点预算（`max(256, maxRows*8)`）先于"把整棵树走完"生效：真正丢掉的是多少条
  // 没人知道，所以报一个**下限**（至少还有一条），而不是报一个编出来的精确值，
  // 更不是静默 —— 静默就是 chip 当初那个缺陷。
  const huge = snapshot([
    node({
      id: "wf",
      kind: "workflow",
      children: Array.from({ length: 300 }, (_, index) => node({ id: `l-${index}` })),
    }),
  ]);
  const { rows, hidden } = buildSubagentRows({ runs: [], snapshot: huge, maxRows: 2 });
  assert.equal(rows.length, 3);
  assert.equal(rows[1].depth, 1);
  const marker = rows[2];
  assert.equal(isSubagentHiddenRow(marker), true);
  assert.ok(marker.hidden > 200, `lower bound of the rest, got ${marker.hidden}`);
  assert.equal(hidden, marker.hidden);
});

test("a payload parsed from the widget parses and renders identically", () => {
  const payload = JSON.stringify({
    kind: "pi-subagents.async-status-snapshot",
    version: 1,
    caps: { maxRuns: 20, maxChildrenPerNode: 8, maxDepth: 3, maxStringLength: 160, maxSerializedBytes: 32768 },
    omitted: { runs: 0, children: 0, byteLimitExceeded: false },
    runs: [{
      id: "smoke-workflow",
      kind: "workflow",
      label: "reviewer, reviewer, reviewer",
      state: "running",
      children: [
        { id: "lane-a", kind: "step", label: "A", state: "running", agent: "reviewer" },
        { id: "lane-b", kind: "step", label: "B", state: "failed", agent: "reviewer" },
      ],
    }],
  });
  const parsed = parseSubagentAsyncWidget([`PI_SUBAGENT_ASYNC_JSON:${payload}`]);
  assert.ok(parsed);
  const { rows } = buildSubagentRows({ runs: [], snapshot: parsed });
  assert.deepEqual(rows.map((row) => [row.kind, row.depth, row.isContainer]), [
    ["workflow", 0, true],
    ["step", 1, false],
    ["step", 1, false],
  ]);
  assert.deepEqual(rows[0].rollup, { running: 1, failed: 1, queued: 0, complete: 0, children: 2 });
  // 面板的默认上限比一个正常快照大得多 —— 正常路径永远不会触发钳制。
  assert.ok(SUBAGENT_TREE_MAX_ROWS > 20);
});

test("defaults come from render-limits, and explicit values win", () => {
  const wide = snapshot([
    node({
      id: "wf",
      kind: "workflow",
      children: Array.from({ length: 20 }, (_, index) => node({ id: `l-${index}` })),
    }),
  ]);
  const fallback = buildSubagentRows({ runs: [], snapshot: wide });
  assert.equal(fallback.rows.length, 21, "正常快照不会碰到默认上限");
  assert.equal(fallback.hidden, 0);
  // 显式传入的值优先：`maxDepth: 0` 让顶层容器自己就收口（直接子节点数即 hidden）。
  const shallow = buildSubagentRows({ runs: [], snapshot: wide, maxDepth: 0 });
  assert.deepEqual(shallow.rows.map((row) => [row.isContainer, row.hidden]), [[true, 20]]);
  assert.equal(shallow.hidden, 20);
});

/* ------------------------------------------------------------------ C4：rollup 的预算
 *
 * 审计 R8-F3：`countLeaves()` 是**唯一**没有预算的遍历（`maxVisits` 只覆盖渲染），
 * 而且它对每个容器都从头递归一遍整棵子树 —— 深度 ≥ ~4k 的链会在内部爆栈、被
 * `buildSubagentRows()` 的 catch 吞掉，整棵树静默退化成平铺（`runs` 为空时面板
 * 什么都不画，看起来就像"没有子 agent"）。
 */

/** 一条 `depth` 层、每层一个子节点的链。 */
function chain(depth) {
  let tail = node({ id: `leaf-${depth}`, state: "failed" });
  for (let level = depth - 1; level >= 0; level -= 1) {
    tail = node({ id: `c-${level}`, kind: "step", children: [tail] });
  }
  return snapshot([tail]);
}

test("a very deep chain renders instead of silently vanishing (no stack overflow)", () => {
  // 5000 是实测能稳定炸掉旧实现的量级（不同进程阈值在 4000～8000 之间浮动，
  // 所以断言不依赖某一个具体阈值：任何 RangeError 都会让它退化成 0 行）。
  const { rows, hidden } = buildSubagentRows({ runs: [], snapshot: chain(5000) });
  assert.ok(rows.length > 0, "整棵树静默消失了（= 旧实现的 RangeError 被 catch 吞掉）");
  assert.equal(rows[0].isContainer, true);
  assert.equal(rows[0].depth, 0);
  assert.ok(hidden > 0, "诚实行仍然要说出没显示的部分");
});

test("a 8^6 bush stays bounded: the rollup shares one visit budget", () => {
  let counter = 0;
  const bush = (level) =>
    level === 0
      ? [node({ id: `leaf-${counter++}`, state: "running" })]
      : Array.from({ length: 8 }, () => node({ id: `n-${counter++}`, kind: "step", children: bush(level - 1) }));
  // 载荷构造（262k 个节点）在计时之外：这里量的是 `buildTree`。
  const payload = snapshot(bush(6));
  const started = process.hrtime.bigint();
  const { rows } = buildSubagentRows({ runs: [], snapshot: payload });
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  // 旧实现 262k 节点 ≈ 334 ms（`useMemo` 里，主线程）。现在的工作量受 `maxVisits`
  // 约束；这个阈值只用来挡住"又变回 O(n·depth)"，不测绝对性能。
  assert.ok(elapsedMs < 100, `rollup 又变回无界的了：${elapsedMs.toFixed(1)} ms`);
  assert.ok(rows.length > 0);
  // 预算耗尽时 rollup 只报直接子节点数（精确），绝不印一个假的 `0 running`。
  const containers = rows.filter((row) => row.isContainer && row.rollup);
  assert.ok(containers.length > 0);
  for (const row of containers) {
    assert.equal(row.rollup.children, 8);
  }
});

test("the rollup still counts every leaf of a realistic snapshot exactly", () => {
  // 预算的默认值是 `max(256, maxRows * 8)`；一个真实快照（20 run × 8 子节点）远低于它，
  // 所以"降级"只在灌水载荷上发生。
  const lanes = Array.from({ length: 10 }, (_, index) =>
    node({
      id: `wf-${index}`,
      kind: "workflow",
      children: Array.from({ length: 8 }, (_, child) =>
        node({ id: `wf-${index}-l-${child}`, kind: "step", state: child === 0 ? "failed" : "complete" }),
      ),
    }),
  );
  const { rows } = buildSubagentRows({ runs: [], snapshot: snapshot(lanes) });
  // 10 个容器 + 80 条 lane = 90 行，仍在 `SUBAGENT_TREE_MAX_ROWS` 之下（不触发钳制）。
  assert.equal(rows.length, 10 + 10 * 8);
  for (const row of rows.filter((entry) => entry.isContainer)) {
    assert.deepEqual(row.rollup, { running: 0, failed: 1, queued: 0, complete: 7, children: 8 });
  }
});

test("the rollup's recursion depth is capped independently of the visit budget", () => {
  // `maxVisits` 是调用方可放大的（`maxRows * 8`），爆栈只看递归深度。解析器最多 3 层，
  // 所以 20000 层的输入只可能是畸形载荷 —— 它必须返回，而不是被 `catch` 吞成 0 行。
  const { rows } = buildSubagentRows({ runs: [], snapshot: chain(20000), maxRows: 5000 });
  assert.ok(rows.length > 0, "深度上限失效：递归爆栈后整棵树静默消失");
  assert.equal(rows[0].isContainer, true);
});
