import assert from "node:assert/strict";
import test from "node:test";

const { mergeSnapshotRuns } = await import("./subagent-run.ts");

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
  assert.equal(merged[0].runId, "wf");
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
