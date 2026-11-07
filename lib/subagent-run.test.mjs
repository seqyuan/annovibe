import assert from "node:assert/strict";
import test from "node:test";

const {
  extractSubagentRuns,
  mergeSnapshotRuns,
  mergeSubagentDetails,
  runStatusFromResult,
} = await import("./subagent-run.ts");
const { formatRunUsageLine } = await import("./subagent-run-format.ts");

function snapshot(runs) {
  return { runs, omitted: 0 };
}

function node(id, state, extra = {}) {
  return { id, kind: "step", label: id, state, children: [], ...extra };
}

test("the snapshot adds lanes the transcript does not know about yet", () => {
  const merged = mergeSnapshotRuns([], snapshot([
    { id: "wf", kind: "workflow", label: "wf", state: "running", children: [node("lane-a", "running"), node("lane-b", "running")] },
  ]));
  assert.deepEqual(merged.map((run) => run.id).sort(), ["lane-a", "lane-b"]);
  assert.equal(merged.every((run) => run.status === "running"), true);
  // The workflow container is context, not a run.
  assert.equal(merged.some((run) => run.id === "wf"), false);
  // The container id goes to `parentNodeId`; `runId` is the on-disk run uuid and
  // must never be overwritten by a snapshot node id (that destroyed the
  // drill-down key). This assertion used to pin the defect.
  assert.equal(merged[0].parentNodeId, "wf");
  assert.equal(merged[0].runId, undefined);
  assert.equal(merged[0].nodeId, "lane-a");
});

test("a snapshot failure overrides a file-derived running status", () => {
  const fromMessages = [
    { id: "lane-a", agent: "reviewer", status: "running", task: "check the runtime", timestamp: 10 },
  ];
  const merged = mergeSnapshotRuns(fromMessages, snapshot([
    { id: "wf", kind: "workflow", label: "wf", state: "running", children: [node("lane-a", "failed", { model: "m/1" })] },
  ]));
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, "failed");
  // Message-derived detail is preserved, snapshot detail is added.
  assert.equal(merged[0].task, "check the runtime");
  assert.equal(merged[0].model, "m/1");
});

test("runs the bounded snapshot has already forgotten are kept", () => {
  const fromMessages = [
    { id: "old", agent: "worker", status: "completed", timestamp: 1 },
    { id: "lane-a", agent: "reviewer", status: "running", timestamp: 2 },
  ];
  const merged = mergeSnapshotRuns(fromMessages, snapshot([node("lane-a", "complete")]));
  assert.deepEqual(merged.map((run) => run.id), ["lane-a", "old"]);
  assert.equal(merged[0].status, "completed");
  assert.equal(merged[1].status, "completed");
});

test("state mapping covers every documented snapshot state", () => {
  const states = ["queued", "running", "complete", "partial", "paused", "failed", "stopped", "rejected", "unknown"];
  const merged = mergeSnapshotRuns([], snapshot(states.map((state, index) => node(`n${index}`, state))));
  const byId = new Map(merged.map((run) => [run.id, run.status]));
  assert.equal(byId.get("n0"), "queued");
  assert.equal(byId.get("n1"), "running");
  assert.equal(byId.get("n2"), "completed");
  assert.equal(byId.get("n3"), "completed");
  assert.equal(byId.get("n4"), "paused");
  assert.equal(byId.get("n5"), "failed");
  assert.equal(byId.get("n6"), "failed");
  assert.equal(byId.get("n7"), "failed");
  // An unparsable state must not be invented into a real one.
  assert.equal(byId.get("n8"), "queued");
});

test("an unknown state keeps the status the transcript already established", () => {
  const merged = mergeSnapshotRuns(
    [{ id: "lane-a", agent: "reviewer", status: "completed", timestamp: 5 }],
    snapshot([node("lane-a", "unknown")]),
  );
  assert.equal(merged[0].status, "completed");
});

test("the lane label distinguishes concurrent runs of the same agent", () => {
  const merged = mergeSnapshotRuns([], snapshot([{
    id: "wf", kind: "workflow", label: "reviewer, reviewer, reviewer", state: "running",
    children: [
      { id: "lane-a", kind: "step", label: "Review worker runtime correctness invariants", state: "running", agent: "reviewer", children: [] },
      { id: "lane-b", kind: "step", label: "Review web client state sync and interaction", state: "running", agent: "reviewer", children: [] },
    ],
  }]));
  // Both rows say "reviewer"; without the label they are indistinguishable.
  assert.deepEqual(merged.map((run) => run.agent), ["reviewer", "reviewer"]);
  assert.deepEqual(
    merged.map((run) => run.task).sort(),
    ["Review web client state sync and interaction", "Review worker runtime correctness invariants"],
  );
  // A step's raw kind is not shown as `mode` (it means nothing to the reader).
  assert.equal(merged.every((run) => run.mode === undefined), true);
});

test("a transcript task outranks the snapshot label", () => {
  const merged = mergeSnapshotRuns(
    [{ id: "lane-a", agent: "reviewer", status: "running", task: "the real delegated task" }],
    snapshot([node("lane-a", "running", { label: "lane label" })]),
  );
  assert.equal(merged[0].task, "the real delegated task");
});

test("no snapshot means the message-derived list is returned unchanged", () => {
  const input = [{ id: "a", agent: "w", status: "running" }];
  const merged = mergeSnapshotRuns(input, null);
  assert.deepEqual(merged, input);
  assert.notEqual(merged, input, "a fresh array keeps React memo comparisons honest");
});

/* ------------------------------------------------------------------------- *
 * Transcript extraction — moved here from `components/SubagentPanel.tsx`
 * because `npm test` cannot reach a `.tsx` module. Fixtures mirror the shapes
 * actually found in this host's parent sessions (plan §1.2).
 * ------------------------------------------------------------------------- */

function toolCallMessage({ toolCallId = "call-1", input, timestamp = 100 } = {}) {
  return {
    role: "assistant",
    timestamp,
    content: [{
      type: "toolCall",
      toolCallId,
      toolName: "subagent",
      input: input ?? { agent: "reviewer", task: "review the runtime" },
    }],
  };
}

function toolResultMessage({ toolCallId = "call-1", details, isError = false, text = "child finished" } = {}) {
  return {
    role: "toolResult",
    timestamp: 200,
    toolCallId,
    toolName: "subagent",
    isError,
    details,
    content: [{ type: "text", text }],
  };
}

function childResult(overrides = {}) {
  return {
    index: 0,
    agent: "reviewer",
    task: "review the runtime",
    exitCode: 0,
    usage: { input: 115_000, output: 56_000, cacheRead: 200, cacheWrite: 0, cost: 0, turns: 12 },
    model: "deepseek/deepseek-flash:high",
    thinking: "high",
    outputState: "present",
    progressSummary: { toolCount: 91, tokens: 171_000, durationMs: 372_000 },
    artifactPaths: { outputPath: "/a/output.md", jsonlPath: "/a/session.jsonl" },
    finalOutput: "  looks fine  ",
    detached: false,
    ...overrides,
  };
}

function details(overrides = {}) {
  return {
    mode: "single",
    runId: "3647a564-0000-4000-8000-000000000001",
    context: "fresh",
    totalChildUsage: { input: 115_000, output: 56_000, cacheRead: 200, cacheWrite: 0, cost: 0, turns: 12 },
    totalCost: 0,
    results: [childResult()],
    ...overrides,
  };
}

test("a subagent tool call is running until its toolResult lands", () => {
  const runs = extractSubagentRuns([toolCallMessage()]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "running");
  assert.equal(runs[0].agent, "reviewer");
  assert.equal(runs[0].task, "review the runtime");
  assert.equal(runs[0].timestamp, 100);
});

test("the toolResult fills in the run uuid, usage and exit code", () => {
  const runs = extractSubagentRuns([toolCallMessage(), toolResultMessage({ details: details() })]);
  assert.equal(runs.length, 1);
  const run = runs[0];
  assert.equal(run.status, "completed");
  assert.equal(run.runId, "3647a564-0000-4000-8000-000000000001");
  assert.equal(run.mode, "single");
  assert.equal(run.model, "deepseek/deepseek-flash:high");
  assert.equal(run.childIndex, 0);
  assert.equal(run.exitCode, 0);
  assert.equal(run.detached, undefined);
  assert.deepEqual(run.usage, { input: 115_000, output: 56_000, cacheRead: 200, cacheWrite: 0, cost: 0, turns: 12 });
  assert.deepEqual(run.runUsage, { input: 115_000, output: 56_000, cacheRead: 200, cacheWrite: 0, cost: 0, turns: 12 });
  assert.equal(run.toolCount, 91);
  assert.equal(run.durationMs, 372_000);
  // The fallback text would be "child finished"; the child's own output wins.
  assert.equal(run.summary, "looks fine");
  assert.deepEqual(run.artifacts, ["/a/output.md", "/a/session.jsonl"]);
  assert.equal(run.resultCount, 1);
});

test("a detached receipt is not a failure: the run is still alive", () => {
  const detached = details({
    results: [childResult({ exitCode: -2, detached: true, outputState: "absent", usage: undefined, finalOutput: undefined })],
  });
  const runs = extractSubagentRuns([toolCallMessage(), toolResultMessage({ details: detached })]);
  assert.equal(runs[0].detached, true);
  assert.equal(runs[0].exitCode, -2);
  // P0 has four statuses; a handed-off run belongs under "running", not "failed".
  assert.equal(runs[0].status, "running");
});

test("either marker is enough to call a receipt detached", () => {
  const byFlag = extractSubagentRuns([
    toolCallMessage(),
    toolResultMessage({ details: details({ results: [childResult({ exitCode: 0, detached: true })] }) }),
  ]);
  assert.equal(byFlag[0].detached, true);
  assert.equal(byFlag[0].status, "running");

  const byExitOnly = extractSubagentRuns([
    toolCallMessage(),
    toolResultMessage({ details: details({ results: [childResult({ exitCode: -2, detached: undefined })] }) }),
  ]);
  assert.equal(byExitOnly[0].detached, true);
  assert.equal(byExitOnly[0].status, "running");
});

/**
 * R7-P1: the detached receipt is per child, so it can land on `results[1..n]`.
 * Reading only `results[0]` left such a row with the finished sibling's
 * `exitCode: 0`: the usage line printed `exit 0` for a run that is still going,
 * the disk terminal status was never adopted, and `runningSubagentCount` kept
 * the 3 s polling alive for ever. Deleting the multi-row check in
 * `mergeSubagentDetails()` must turn these two red.
 */
test("a detached lane other than the first still marks the row detached", () => {
  const parallel = details({
    mode: "parallel",
    results: [
      childResult({ index: 0, exitCode: 0 }),
      childResult({ index: 1, exitCode: -2, detached: true, usage: undefined, finalOutput: undefined }),
    ],
  });
  const runs = extractSubagentRuns([toolCallMessage(), toolResultMessage({ details: parallel })]);
  const run = runs[0];
  assert.equal(run.detached, true, "lane 1 detached 必须让整行带 detached 回执");
  assert.equal(run.status, "running", "还在跑的 run 不能是完成态");
  assert.equal(run.resultCount, 2);
  const line = formatRunUsageLine({ mode: run.mode, resultCount: run.resultCount, exitCode: run.exitCode, detached: run.detached });
  assert.match(line, /detached/);
  assert.doesNotMatch(line, /exit 0/, "一个 detached 的 run 不能印成 exit 0");
});

test("the reverse order works too: a normal lane after a detached one", () => {
  const parallel = details({
    mode: "parallel",
    results: [
      childResult({ index: 0, exitCode: -2, detached: true }),
      childResult({ index: 1, exitCode: 0 }),
    ],
  });
  const runs = extractSubagentRuns([toolCallMessage(), toolResultMessage({ details: parallel })]);
  assert.equal(runs[0].detached, true);
  assert.equal(runs[0].status, "running");
  // The row's numbers still describe lane 0 (the pre-existing single-row shape);
  // its `detached` marker outranks that exit code in the usage line.
  assert.equal(runs[0].exitCode, -2, "row numbers still describe lane 0");
});

test("a real non-zero exit code is still a failure", () => {
  const runs = extractSubagentRuns([
    toolCallMessage(),
    toolResultMessage({ details: details({ results: [childResult({ exitCode: 1, detached: false })] }) }),
  ]);
  assert.equal(runs[0].status, "failed");
  assert.equal(runs[0].detached, undefined);
  assert.equal(runs[0].exitCode, 1);
});

test("an errored toolResult is a failure regardless of the child's exit code", () => {
  const runs = extractSubagentRuns([
    toolCallMessage(),
    toolResultMessage({ details: details(), isError: true }),
  ]);
  assert.equal(runs[0].status, "failed");
});

test("a toolResult without details.results degrades instead of throwing", () => {
  // Seen on this host: a `subagent` toolResult carrying only the envelope.
  const runs = extractSubagentRuns([
    toolCallMessage(),
    toolResultMessage({ details: { mode: "single", runId: "b28d0761-0000-4000-8000-000000000002" } }),
  ]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].runId, "b28d0761-0000-4000-8000-000000000002");
  assert.equal(runs[0].status, "completed");
  assert.equal(runs[0].usage, undefined);
  assert.equal(runs[0].runUsage, undefined);
  assert.equal(runs[0].exitCode, undefined);
  assert.equal(runs[0].resultCount, undefined);
  // The tool's own text is all there is to show.
  assert.equal(runs[0].summary, "child finished");
});

test("every child of a chain contributes usage, and the run-level total is kept apart", () => {
  const chain = details({
    mode: "chain",
    results: [
      childResult({ index: 0 }),
      childResult({ index: 1, agent: "auditor", exitCode: 2, detached: false, finalOutput: "second step" }),
    ],
    totalChildUsage: { input: 230_000, output: 112_000, cacheRead: 400, cacheWrite: 0, cost: 0, turns: 24 },
  });
  const runs = extractSubagentRuns([toolCallMessage(), toolResultMessage({ details: chain })]);
  assert.equal(runs[0].resultCount, 2);
  assert.equal(runs[0].status, "failed");
  // Row-level numbers describe the first child; the run total stays separate.
  assert.equal(runs[0].usage.input, 115_000);
  assert.equal(runs[0].runUsage.input, 230_000);
  assert.equal(runs[0].childIndex, 0);
});

test("a missing usage object never becomes a fabricated zero reading", () => {
  const noUsage = details({
    results: [childResult({ usage: undefined })],
    totalChildUsage: undefined,
  });
  const runs = extractSubagentRuns([toolCallMessage(), toolResultMessage({ details: noUsage })]);
  assert.equal(runs[0].usage, undefined);
  assert.equal(runs[0].runUsage, undefined);
  // `progressSummary.tokens` is a different measurement and still arrives.
  assert.equal(runs[0].tokens, 171_000);
});

test("the snapshot overlay adds the container id without touching the run uuid", () => {
  const extracted = extractSubagentRuns([toolCallMessage(), toolResultMessage({ details: details() })]);
  const merged = mergeSnapshotRuns(extracted, snapshot([
    { id: "wf", kind: "workflow", label: "wf", state: "running", children: [node("call-1", "running")] },
  ]));
  assert.equal(merged[0].runId, "3647a564-0000-4000-8000-000000000001");
  assert.equal(merged[0].parentNodeId, "wf");
  assert.equal(merged[0].nodeId, "call-1");
  // The snapshot state still wins over the (older) file copy.
  assert.equal(merged[0].status, "running");
});

test("mergeSubagentDetails tolerates a completely unreadable details payload", () => {
  const base = { id: "x", agent: "reviewer", status: "running" };
  for (const value of [undefined, null, "nope", 42, []]) {
    const merged = mergeSubagentDetails(base, value, "  fallback text  ");
    assert.equal(merged.status, "running");
    assert.equal(merged.runId, undefined);
    assert.equal(merged.summary, "fallback text");
  }
});

test("runStatusFromResult answers for a toolResult with no details at all", () => {
  assert.equal(runStatusFromResult({ role: "toolResult", toolCallId: "c", content: [] }), "completed");
});

test("a subagent query is not a run", async () => {
  // `{action:"status"}` asks about runs; it must not appear as a failed row.
  const messages = [
    {
      role: "assistant",
      content: [
        { type: "toolCall", toolCallId: "query-1", toolName: "subagent", input: { action: "status" } },
        { type: "toolCall", toolCallId: "query-2", toolName: "subagent", input: { action: "list", id: "x" } },
        { type: "toolCall", toolCallId: "run-1", toolName: "subagent", input: { agent: "worker", task: "do it" } },
        { type: "toolCall", toolCallId: "run-2", toolName: "subagent", input: { action: "run", agent: "worker" } },
      ],
      timestamp: 1,
    },
    { role: "toolResult", toolName: "subagent", toolCallId: "query-1", content: [{ type: "text", text: "no active runs" }], isError: true },
    { role: "toolResult", toolName: "subagent", toolCallId: "run-1", content: [{ type: "text", text: "done" }], details: { runId: "r1", results: [] } },
  ];
  const runs = extractSubagentRuns(messages);
  assert.deepEqual(runs.map((run) => run.id).sort(), ["run-1", "run-2"]);
  // An action-carrying call that also names work is still a run.
  assert.equal(runs.find((run) => run.id === "run-2")?.agent, "worker");
});

/* ------------------------------------------------------------------------- *
 * mergeSubagentRuns — the disk overlay
 * ------------------------------------------------------------------------- */

const {
  mergeSubagentRuns,
} = await import("./subagent-run.ts");

function diskRun(runId, children = [], extra = {}) {
  return { runId, children, sources: ["artifact-meta"], hasRunDir: true, ...extra };
}

function diskChild(childIndex, extra = {}) {
  return { childIndex, agent: "reviewer", status: "completed", hasSession: true, ...extra };
}

test("a matched run row gains the facts only the disk knows", () => {
  const rows = [{ id: "row-1", agent: "reviewer", status: "running", runId: "run-a", childIndex: 0 }];
  const merged = mergeSubagentRuns(rows, [
    diskRun("run-a", [
      diskChild(0, {
        usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 3 },
        exitCode: 0,
        model: "deepseek/flash:high",
        durationMs: 61_000,
        toolCount: 9,
        sessionBytes: 734_545,
      }),
    ]),
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].onDisk, true);
  assert.equal(merged[0].model, "deepseek/flash:high");
  assert.equal(merged[0].exitCode, 0);
  assert.equal(merged[0].toolCount, 9);
  assert.equal(merged[0].durationMs, 61_000);
  assert.equal(merged[0].sessionBytes, 734_545);
  assert.equal(merged[0].usage?.input, 100);
  // Status is never taken from the disk: a meta is written at one instant.
  assert.equal(merged[0].status, "running");
  // ... and the row identity is preserved so callers can key on it.
  assert.equal(merged[0].id, "row-1");
  assert.equal(merged[0].agent, "reviewer");
});

test("a row whose runId is not on disk is returned untouched", () => {
  const rows = [
    { id: "row-1", agent: "reviewer", status: "running", runId: "run-missing" },
  ];
  const merged = mergeSubagentRuns(rows, [diskRun("run-a", [diskChild(0)])]);
  assert.equal(merged.length, 1);
  // Same object: nothing matched, so nothing was rewritten.
  assert.equal(merged[0], rows[0]);
  assert.equal(merged[0].onDisk, undefined);
});

test("rows without a runId, and an empty / absent disk list, change nothing", () => {
  const rows = [
    { id: "snapshot-lane", agent: "reviewer", status: "running" },
    { id: "row-1", agent: "worker", status: "completed", runId: "run-a" },
  ];
  for (const disk of [null, undefined, [], [diskRun("run-a", [diskChild(0)])]]) {
    const merged = mergeSubagentRuns(rows, disk);
    assert.equal(merged.length, 2);
    assert.equal(merged[0], rows[0]);
  }
  // The one row that does match picked up its disk facts; the lane beside it did not.
  const withDisk = mergeSubagentRuns(rows, [diskRun("run-a", [diskChild(0, { exitCode: 0 })])]);
  assert.equal(withDisk[0].onDisk, undefined);
  assert.equal(withDisk[1].onDisk, true);
  assert.equal(withDisk[1].exitCode, 0);
});

test("an existing value is never overwritten by the disk copy", () => {
  const rows = [{
    id: "row-1",
    agent: "reviewer",
    status: "completed",
    runId: "run-a",
    childIndex: 0,
    task: "transcript task",
    summary: "transcript summary",
    model: "transcript/model",
    toolCount: 3,
    durationMs: 1_000,
    exitCode: 1,
    usage: { input: 5, output: 6, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
  }];
  const merged = mergeSubagentRuns(rows, [
    diskRun("run-a", [
      diskChild(0, {
        model: "disk/model",
        toolCount: 91,
        durationMs: 372_000,
        exitCode: 0,
        usage: { input: 115_000, output: 56_000, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 9 },
        sessionBytes: 12_345,
      }),
    ]),
  ]);
  assert.equal(merged[0].task, "transcript task");
  assert.equal(merged[0].summary, "transcript summary");
  assert.equal(merged[0].model, "transcript/model");
  assert.equal(merged[0].toolCount, 3);
  assert.equal(merged[0].durationMs, 1_000);
  assert.equal(merged[0].exitCode, 1);
  assert.equal(merged[0].usage?.input, 5);
  // Only the genuinely empty slot was filled, and the row is still marked on disk.
  assert.equal(merged[0].sessionBytes, 12_345);
  assert.equal(merged[0].onDisk, true);
});

test("with several children the row's own childIndex picks the child", () => {
  const rows = [
    { id: "row-0", agent: "reviewer", status: "completed", runId: "run-a", childIndex: 0 },
    { id: "row-2", agent: "reviewer", status: "completed", runId: "run-a", childIndex: 2 },
  ];
  const merged = mergeSubagentRuns(rows, [
    diskRun("run-a", [
      diskChild(0, { exitCode: 0, toolCount: 10 }),
      diskChild(1, { exitCode: 7, toolCount: 20 }),
      diskChild(2, { exitCode: 3, toolCount: 30 }),
    ]),
  ]);
  assert.equal(merged[0].toolCount, 10);
  assert.equal(merged[0].exitCode, 0);
  assert.equal(merged[1].toolCount, 30);
  assert.equal(merged[1].exitCode, 3);
});

test("a row without childIndex only borrows from a single-child run", () => {
  const rows = [
    { id: "single", agent: "reviewer", status: "completed", runId: "run-one" },
    { id: "multi", agent: "reviewer", status: "completed", runId: "run-many" },
  ];
  const merged = mergeSubagentRuns(rows, [
    diskRun("run-one", [diskChild(0, { toolCount: 4, exitCode: 0 })]),
    diskRun("run-many", [diskChild(0, { toolCount: 40 }), diskChild(1, { toolCount: 41 })]),
  ]);
  assert.equal(merged[0].toolCount, 4);
  assert.equal(merged[0].childIndex, 0);
  // Siblings make every guess wrong: report "on disk" but no child-level numbers.
  assert.equal(merged[1].onDisk, true);
  assert.equal(merged[1].toolCount, undefined);
  assert.equal(merged[1].childIndex, undefined);
});

test("a disk-side detached receipt is not rendered as an exit status", () => {
  const rows = [{ id: "row-1", agent: "reviewer", status: "running", runId: "run-a", childIndex: 0 }];
  const fromFlag = mergeSubagentRuns(rows, [
    diskRun("run-a", [diskChild(0, { detached: true, exitCode: -2 })]),
  ]);
  assert.equal(fromFlag[0].detached, true);
  // The meta can carry the receipt marker without the flag; `-2` is not an exit code.
  const fromMarker = mergeSubagentRuns(
    [{ id: "row-2", agent: "reviewer", status: "running", runId: "run-b", childIndex: 0 }],
    [diskRun("run-b", [diskChild(0, { exitCode: -2 })])],
  );
  assert.equal(fromMarker[0].detached, true);
});

test("a detached row adopts the terminal status the artifact meta recorded", async () => {
  // Transcript says `running / detached` (pi-subagents rewrites the result as
  // exitCode -2 and never learns the outcome); the meta on disk says exitCode 0.
  const runs = [
    { id: "row-1", agent: "worker", status: "running", detached: true, runId: "run-a" },
    { id: "row-2", agent: "worker", status: "running", runId: "run-b" },
    { id: "row-3", agent: "worker", status: "running", detached: true, runId: "run-c" },
  ];
  const disk = [
    { runId: "run-a", children: [{ childIndex: 0, agent: "worker", status: "completed", detached: false, exitCode: 0, hasSession: true }], sources: ["artifact-meta"], hasRunDir: true },
    // Not detached: the transcript stays authoritative even when disk disagrees.
    { runId: "run-b", children: [{ childIndex: 0, agent: "worker", status: "completed", detached: false, exitCode: 0, hasSession: true }], sources: ["artifact-meta"], hasRunDir: true },
    // Still running on disk (the -2 receipt it wrote itself): nothing to adopt.
    { runId: "run-c", children: [{ childIndex: 0, agent: "worker", status: "unknown", detached: true, exitCode: -2, hasSession: true }], sources: ["artifact-meta"], hasRunDir: true },
  ];

  const merged = mergeSubagentRuns(runs, disk);
  assert.equal(merged[0].status, "completed", "detached + terminal disk status → completed");
  assert.equal(merged[0].detached, true, "the receipt is still worth remembering");
  assert.equal(merged[1].status, "running", "a live row keeps the transcript's status");
  assert.equal(merged[2].status, "running", "no terminal disk status → keep running");
});
