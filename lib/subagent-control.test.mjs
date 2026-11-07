import assert from "node:assert/strict";
import test from "node:test";

const {
  ABSENT_SUBAGENT_CONTROL_CAPABILITIES,
  SUBAGENT_GONE_GRACE_MS,
  SUBAGENT_PENDING_TIMEOUT_MS,
  applyAccepted,
  applyAuthoritative,
  applyChildStatus,
  capabilitiesAllow,
  collectAuthoritativeStates,
  createTargetState,
  deriveRowActions,
  formatCostAmount,
  formatCostLine,
  isSubagentControlEvent,
  isTerminalRunState,
  parseControlCapabilities,
  resolveRowStatus,
  rollback,
  toSubagentWireEvent,
} = await import("./subagent-control.ts");

/**
 * 客户端控制面的单测。输入要么是服务端**已经投影过**的形状（`get_state` /
 * `subagent_status`），要么是 `lib/subagent-control-box.ts` 的 `emit()` 载荷。
 *
 * 四条被反复断言的纪律：
 * 1. 能力是闭合枚举，`available: false` 时一条 action 都不留；
 * 2. `stopping` 只能被权威终态（或 60 s 降级）清掉 —— 受理不是终止；
 * 3. 权威快照里消失的 run 有 30 s 宽限，不闪；
 * 4. SSE 载荷只走白名单，路径字段没有入口。
 */

const ASYNC_DIR = "/Users/me/.pi/agent/sessions/--proj--/parent/run-3/async";

function capabilities(overrides = {}) {
  return {
    available: true,
    source: "ready",
    actions: ["status", "steer", "interrupt", "stop", "cost"],
    events: { jobsChanged: true, childStatus: true, asyncComplete: true },
    ...overrides,
  };
}

function target(overrides = {}) {
  return { ...createTargetState("run-1"), ...overrides };
}

function map(...entries) {
  return new Map(entries.map((entry) => [entry.runId, entry]));
}

// ── 事件识别 ─────────────────────────────────────────────────────────────────

test("only the two control event types are recognized", () => {
  assert.equal(isSubagentControlEvent("subagent_activity"), true);
  assert.equal(isSubagentControlEvent("subagent_child_status"), true);
  // Everything else on the SSE wire — including the stream events that DO drive
  // the stall watchdog — must stay unrecognized here.
  for (const type of ["message_update", "heartbeat", "agent_settled", "subagent_control_event", "", undefined, 7]) {
    assert.equal(isSubagentControlEvent(type), false, `type=${String(type)}`);
  }
});

// ── 转发白名单 ───────────────────────────────────────────────────────────────

test("jobs-changed becomes a path-free activity event", () => {
  assert.deepEqual(toSubagentWireEvent({ type: "subagent_control_event", event: "jobsChanged", ts: 5 }), {
    type: "subagent_activity",
    reason: "jobs-changed",
    ts: 5,
  });
});

test("async-complete keeps only runId", () => {
  assert.deepEqual(
    toSubagentWireEvent({
      type: "subagent_control_event",
      event: "asyncComplete",
      runId: "run-9",
      asyncDir: ASYNC_DIR,
      messages: [{ text: "secret" }],
    }),
    { type: "subagent_activity", reason: "async-complete", runId: "run-9" },
  );
});

test("child-status keeps identity + status and drops every path field", () => {
  const event = toSubagentWireEvent({
    type: "subagent_control_event",
    event: "childStatus",
    runId: "run-3",
    childId: "child-2",
    status: "running",
    agent: "reviewer",
    label: "Review runtime",
    stepIndex: 1,
    ts: 1793606376058,
    asyncDir: ASYNC_DIR,
    sessionFile: `${ASYNC_DIR}/session.jsonl`,
    task: "read /Users/me/secret.txt",
  });
  assert.deepEqual(event, {
    type: "subagent_child_status",
    runId: "run-3",
    childId: "child-2",
    status: "running",
    agent: "reviewer",
    label: "Review runtime",
    stepIndex: 1,
    ts: 1793606376058,
  });
  assert.equal(JSON.stringify(event).includes("/Users/me"), false);
});

test("a label carrying an absolute path is redacted, not forwarded", () => {
  const event = toSubagentWireEvent({
    event: "childStatus",
    label: "reading /Users/me/.pi/agent/sessions/x.jsonl now",
  });
  assert.match(event.label, /<path>/);
  assert.equal(event.label.includes("/Users/me"), false);
});

test("events outside the forwarded three, and non-objects, are dropped", () => {
  for (const payload of [
    null,
    undefined,
    "jobs-changed",
    {},
    { event: "asyncStarted", runId: "run-1" },
    { event: "processTerminal", runId: "run-1" },
    { event: "steeringNotice" },
    { event: "controlEvent" },
  ]) {
    assert.equal(toSubagentWireEvent(payload), null, JSON.stringify(payload));
  }
});

// ── 能力快照 ─────────────────────────────────────────────────────────────────

test("a missing payload is unavailable, never a throw", () => {
  for (const input of [undefined, null, "ready", [], 7]) {
    const parsed = parseControlCapabilities(input);
    assert.equal(parsed.available, false);
    assert.deepEqual(parsed.actions, []);
    assert.deepEqual(parsed.events, { jobsChanged: false, childStatus: false, asyncComplete: false });
  }
});

test("the projected server shape is taken as-is", () => {
  const parsed = parseControlCapabilities(capabilities());
  assert.equal(parsed.available, true);
  assert.equal(parsed.source, "ready");
  assert.deepEqual(parsed.actions, ["status", "steer", "interrupt", "stop", "cost"]);
  assert.deepEqual(parsed.events, { jobsChanged: true, childStatus: true, asyncComplete: true });
});

test("unknown actions, sources and reasons are dropped (closed enums)", () => {
  const parsed = parseControlCapabilities({
    available: true,
    source: "telepathy",
    reason: "because",
    actions: ["status", "stop", "delete_everything", 42],
    events: { jobsChanged: "yes", childStatus: true },
  });
  assert.equal(parsed.source, "absent");
  assert.equal(parsed.reason, undefined);
  assert.deepEqual(parsed.actions, ["status", "stop"]);
  assert.deepEqual(parsed.events, { jobsChanged: false, childStatus: true, asyncComplete: false });
});

test("available: false never leaves an action behind", () => {
  const parsed = parseControlCapabilities(capabilities({ available: false, reason: "stale-context" }));
  assert.equal(parsed.available, false);
  assert.equal(parsed.reason, "stale-context");
  assert.deepEqual(parsed.actions, []);
  assert.deepEqual(parsed.events, { jobsChanged: false, childStatus: false, asyncComplete: false });
  assert.equal(capabilitiesAllow(parsed, "stop"), false);
});

test("available but nothing advertised degrades to unavailable", () => {
  const parsed = parseControlCapabilities({ available: true, source: "ping", actions: [] });
  assert.equal(parsed.available, false);
  assert.equal(parsed.reason, "no-rpc");
});

test("raw pingData() shape: cost needs version 1", () => {
  const v1 = parseControlCapabilities({
    version: 1,
    capabilities: { status: true, steer: true, interrupt: true, stop: true, cost: { version: 1 } },
  });
  assert.ok(v1.actions.includes("cost"));
  assert.equal(capabilitiesAllow(v1, "cost"), true);

  const v2 = parseControlCapabilities({
    version: 1,
    capabilities: { status: true, cost: { version: 2 } },
  });
  assert.deepEqual(v2.actions, ["status"]);
  assert.equal(capabilitiesAllow(v2, "cost"), false);
});

test("the shared absent snapshot is frozen", () => {
  assert.equal(ABSENT_SUBAGENT_CONTROL_CAPABILITIES.available, false);
  assert.throws(() => {
    "use strict";
    ABSENT_SUBAGENT_CONTROL_CAPABILITIES.available = true;
  }, TypeError);
});

// ── 能力 × 状态 → 动作 ───────────────────────────────────────────────────────

test("every button needs both the capability and the right state", () => {
  const full = parseControlCapabilities(capabilities());
  const noStop = parseControlCapabilities(capabilities({ actions: ["status", "steer", "interrupt"] }));

  assert.deepEqual(deriveRowActions({ state: "running", kind: "subagent" }, full), {
    stop: true, steer: true, interrupt: true,
  });
  assert.deepEqual(deriveRowActions({ state: "queued", kind: "subagent" }, full), {
    stop: true, steer: true, interrupt: false,
  });
  assert.deepEqual(deriveRowActions({ state: "paused", kind: "subagent", isRoot: true }, full), {
    stop: true, steer: false, interrupt: false,
  });
  // A paused *child* has no process of its own: only the run root can stop it.
  assert.deepEqual(deriveRowActions({ state: "paused", kind: "step", isRoot: false }, full), {
    stop: false, steer: false, interrupt: false,
  });
  // A workflow container has no current step to interrupt; its step children do.
  assert.deepEqual(deriveRowActions({ state: "running", kind: "workflow", isRoot: true }, full), {
    stop: true, steer: true, interrupt: false,
  });
  // Terminal and in-flight-overlay states expose nothing.
  for (const state of ["completed", "failed", "stopped", "complete", "partial", "rejected", "unknown", "stopping", "interrupting", "gone"]) {
    assert.deepEqual(
      deriveRowActions({ state, kind: "subagent", isRoot: true }, full),
      { stop: false, steer: false, interrupt: false },
      state,
    );
  }
  assert.equal(deriveRowActions({ state: "running" }, noStop).stop, false);
  assert.equal(deriveRowActions({ state: "running" }, noStop).steer, true);

  // No capabilities / absent node = nothing to render at all.
  const absent = parseControlCapabilities(undefined);
  for (const node of [{ state: "running", kind: "subagent", isRoot: true }, null, undefined]) {
    assert.deepEqual(deriveRowActions(node, absent), { stop: false, steer: false, interrupt: false });
    assert.deepEqual(deriveRowActions(node, undefined), { stop: false, steer: false, interrupt: false });
  }
});

// ── 状态机 ───────────────────────────────────────────────────────────────────

const T0 = 1_000_000;

test("accepted sets stopping and never touches the authoritative status", () => {
  const accepted = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
  const row = accepted.get("run-1");
  assert.equal(row.pending, "stop");
  assert.equal(row.pendingSince, T0);
  assert.equal(row.status, null);
  assert.equal(resolveRowStatus(row, "running"), "stopping");
  assert.equal(resolveRowStatus(row, "running") === "stopped", false);
});

test("a still-running snapshot does NOT clear stopping", () => {
  // This is the whole point: `running` is not a terminal state, so a status poll
  // that lands right after the receipt must keep the row in `stopping`.
  let targets = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
  targets = applyAuthoritative(targets, [{ runId: "run-1", state: "running" }], T0 + 200);
  assert.equal(targets.get("run-1").status, "running");
  assert.equal(resolveRowStatus(targets.get("run-1"), "running"), "stopping");

  // A later snapshot may report something else entirely; the pending action is
  // still not cleared by it.
  targets = applyAuthoritative(targets, [{ runId: "run-1", state: "queued" }], T0 + 400);
  const row = targets.get("run-1");
  assert.equal(row.pending, "stop");
  assert.equal(row.status, "queued");
  assert.equal(resolveRowStatus(row, "queued"), "stopping");
});

test("only an authoritative terminal state clears stopping", () => {
  for (const state of ["stopped", "failed", "complete", "completed"]) {
    const accepted = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
    const settled = applyAuthoritative(accepted, [{ runId: "run-1", state }], T0 + 1_000);
    const row = settled.get("run-1");
    assert.equal(row.pending, null, state);
    assert.equal(row.pendingSince, null, state);
    assert.equal(row.expired, false, state);
    assert.equal(resolveRowStatus(row, state), state);
    assert.equal(isTerminalRunState(state), true);
  }
});

test("a terminal observation from the control plane beats a stale run-list row", () => {
  // After a successful stop the panel's run list (transcript / 3 s disk poll) can
  // still say `running` for a moment. Showing that would bounce the row
  // stopping -> running, i.e. look like the stop did nothing.
  let targets = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
  targets = applyAuthoritative(targets, [{ runId: "run-1", state: "stopped" }], T0 + 1_000);
  assert.equal(resolveRowStatus(targets.get("run-1"), "running"), "stopped");
  // A run list that already agrees wins: its words are the ones the panel uses
  // everywhere else (`completed`, not `complete`).
  assert.equal(resolveRowStatus(targets.get("run-1"), "completed"), "completed");
  // A non-terminal observation never overrides the live list.
  const idle = map(target({ runId: "run-2", status: "running" }));
  assert.equal(resolveRowStatus(idle.get("run-2"), "completed"), "completed");
});

test("60 s without a terminal state downgrades instead of hanging in stopping", () => {
  let targets = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
  targets = applyAuthoritative(targets, [{ runId: "run-1", state: "running" }], T0 + SUBAGENT_PENDING_TIMEOUT_MS - 1);
  assert.equal(targets.get("run-1").pending, "stop");

  targets = applyAuthoritative(targets, [{ runId: "run-1", state: "running" }], T0 + SUBAGENT_PENDING_TIMEOUT_MS);
  const row = targets.get("run-1");
  assert.equal(row.pending, null);
  assert.equal(row.expired, true);
  // "已请求，仍在运行": the row shows the authoritative state again and the
  // buttons come back, so the operator can retry instead of staring at a lie.
  assert.equal(resolveRowStatus(row, "running"), "running");
});

test("a run that vanished from the snapshot has a 30 s grace, then goes", () => {
  let targets = applyAuthoritative(
    map(target({ runId: "run-1", status: "running" })),
    [],
    T0,
  );
  assert.equal(targets.get("run-1").missingSince, T0);
  assert.equal(resolveRowStatus(targets.get("run-1"), "running"), "running");

  targets = applyAuthoritative(targets, [], T0 + SUBAGENT_GONE_GRACE_MS - 1);
  assert.equal(resolveRowStatus(targets.get("run-1"), "running"), "running");

  targets = applyAuthoritative(targets, [], T0 + SUBAGENT_GONE_GRACE_MS);
  assert.equal(targets.get("run-1").status, "gone");
  assert.equal(resolveRowStatus(targets.get("run-1"), "running"), "gone");
});

test("a run with a known terminal state is never relabelled gone", () => {
  // A bounded snapshot (`omitted` / list caps) can drop a finished run. "gone"
  // means "fate unknown"; printing it over an observed `stopped` would erase a
  // fact we already have.
  let targets = applyAuthoritative(
    map(target({ runId: "run-1", status: "stopped" })),
    [],
    T0 + SUBAGENT_GONE_GRACE_MS * 2,
  );
  assert.equal(targets.get("run-1").status, "stopped");
  assert.equal(resolveRowStatus(targets.get("run-1"), "running"), "stopped");
});

test("reappearing inside the grace window cancels gone", () => {
  let targets = applyAuthoritative(map(target({ runId: "run-1", status: "running" })), [], T0);
  targets = applyAuthoritative(targets, [{ runId: "run-1", state: "complete" }], T0 + 1_000);
  assert.equal(targets.get("run-1").missingSince, null);
  assert.equal(targets.get("run-1").status, "complete");
});

test("a failed request rolls back to the authoritative state and keeps the error", () => {
  let targets = applyAccepted(new Map(), { runId: "run-1", action: "interrupt", now: T0 });
  targets = rollback(targets, "run-1", "run 已在终态");
  const row = targets.get("run-1");
  assert.equal(row.pending, null);
  assert.equal(row.pendingSince, null);
  assert.equal(row.lastError, "run 已在终态");
  assert.equal(resolveRowStatus(row, "running"), "running");
  // An unknown run is not invented by a rollback.
  assert.equal(rollback(new Map(), "nope", "e").has("nope"), false);
});

test("interrupt uses its own overlay word", () => {
  const targets = applyAccepted(new Map(), { runId: "run-1", action: "interrupt", now: T0 });
  assert.equal(resolveRowStatus(targets.get("run-1"), "running"), "interrupting");
});

test("the maps stay immutable (React state)", () => {
  const before = map(target({ runId: "run-1", status: "running" }));
  const after = applyAccepted(before, { runId: "run-1", action: "stop", now: T0 });
  assert.notEqual(before, after);
  assert.equal(before.get("run-1").pending, null);
  assert.equal(after.get("run-1").pending, "stop");
});

test("child-status updates in place but never invents a run or a status", () => {
  const before = map(target({ runId: "run-1", status: "running" }));
  const after = applyChildStatus(before, { runId: "run-1", childId: "c-1", status: "failed", ts: 7 });
  assert.deepEqual(after.get("run-1").childStatus, { childId: "c-1", status: "failed", ts: 7 });
  assert.equal(after.get("run-1").status, "running");

  assert.equal(applyChildStatus(before, { runId: "other", childId: "c-1", status: "failed" }).has("other"), false);
  assert.equal(applyChildStatus(before, { childId: "c-1", status: "failed" }).get("run-1").childStatus, undefined);
});

// ── 权威状态提取 ─────────────────────────────────────────────────────────────

test("collectAuthoritativeStates reads async nodes and foreground exit codes", () => {
  const states = collectAuthoritativeStates({
    snapshot: {
      runId: "run-root",
      results: [
        { runId: "run-a", exitCode: 0, usage: {} },
        { runId: "run-b", exitCode: 1, usage: {} },
        { runId: "run-c", stopped: true, usage: {} },
        { runId: "run-d", usage: {} },
        // A detached receipt is not an observation: no state is derived from it.
        { runId: "run-e", exitCode: -2, detached: true, usage: {} },
      ],
      asyncSnapshot: {
        runs: [{ id: "async-1", state: "running", children: [] }],
      },
    },
  });
  const byId = new Map(states.map((state) => [state.runId, state.state]));
  assert.equal(byId.get("run-a"), "complete");
  assert.equal(byId.get("run-b"), "failed");
  assert.equal(byId.get("run-c"), "stopped");
  assert.equal(byId.get("run-d"), "running");
  assert.equal(byId.has("run-e"), false);
  assert.equal(byId.get("async-1"), "running");
  assert.equal(byId.has("run-root"), false);
});

test("collectAuthoritativeStates tolerates junk", () => {
  assert.deepEqual(collectAuthoritativeStates(undefined), []);
  assert.deepEqual(collectAuthoritativeStates({}), []);
  assert.deepEqual(collectAuthoritativeStates({ snapshot: { results: "nope", asyncSnapshot: [] } }), []);
});

// ── 成本行 ───────────────────────────────────────────────────────────────────

test("cost amounts keep four decimals and never print NaN", () => {
  assert.equal(formatCostAmount(0.0123), "$0.0123");
  assert.equal(formatCostAmount(1.5), "$1.5000");
  for (const junk of [undefined, null, "2", Number.NaN, Infinity, -3]) {
    assert.equal(formatCostAmount(junk), "$0.0000", String(junk));
  }
});

test("the cost line marks a lower bound when an async child is unresolved", () => {
  const line = formatCostLine({
    version: 1,
    parent: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0.5, turns: 1 },
    children: [],
    childTotal: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0.25, turns: 2 },
    total: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0.75, turns: 3 },
    unresolvedAsyncChildren: 2,
  });
  assert.equal(line.parent, "$0.5000");
  assert.equal(line.children, "$0.2500");
  assert.equal(line.total, "$0.7500");
  assert.equal(line.lowerBound, true);
  assert.equal(line.text, "parent $0.5000 · children $0.2500 · total $0.7500 (下界)");
  assert.equal(formatCostLine(null), null);
});

// ── 事件模型的护栏（跨文件，但不改 `agent-event-model.ts` 的契约） ─────────────
//
// 这三条钉的是「控制面事件不污染流式状态」。放在这里而不是
// `agent-event-model.test.mjs`：`lib/subagent-control.ts` 才是「哪些事件是控制面
// 事件」的定义处，两边一起改的时候这个文件会先红。

const { INITIAL_AGENT_EVENT_STATE, reduceAgentEvent } = await import("./agent-event-model.ts");
const MODEL_CONTEXT = { sessionId: "sid-1", toolProgress: () => undefined };

test("control events never touch runtime / phase, even from idle", () => {
  for (const event of [
    { type: "subagent_activity", reason: "jobs-changed" },
    { type: "subagent_child_status", runId: "run-1", childId: "c-1", status: "running" },
  ]) {
    const fromIdle = reduceAgentEvent(INITIAL_AGENT_EVENT_STATE, event, MODEL_CONTEXT);
    assert.deepEqual(fromIdle.patch, {}, `${event.type} from idle`);
    assert.equal(fromIdle.streamAction, undefined);
    assert.deepEqual(fromIdle.effects.map((effect) => effect.type), ["delegate-subagent"]);

    // A running state is not disturbed either: no phase churn, no clear-stream.
    const running = { ...INITIAL_AGENT_EVENT_STATE, runtime: "running", phase: { kind: "waiting_model" } };
    const fromRunning = reduceAgentEvent(running, event, MODEL_CONTEXT);
    assert.deepEqual(fromRunning.patch, {}, `${event.type} from running`);
    assert.equal(fromRunning.streamAction, undefined);
  }
});

test("agent_settled still finalizes the run and now also tells the control plane", () => {
  const running = { ...INITIAL_AGENT_EVENT_STATE, runtime: "running", phase: { kind: "running_tools", tools: [] } };
  const settled = reduceAgentEvent(running, { type: "agent_settled" }, MODEL_CONTEXT);
  assert.equal(settled.patch.runtime, "idle");
  assert.deepEqual(settled.streamAction, { type: "end" });
  // The cost ledger changes when a run ends; this is the one extra budget-free
  // signal the panel gets (it is still gated on the drawer being open).
  assert.deepEqual(settled.effects.map((effect) => effect.type), ["delegate-subagent"]);

  const idle = reduceAgentEvent(INITIAL_AGENT_EVENT_STATE, { type: "agent_settled" }, MODEL_CONTEXT);
  assert.deepEqual(idle.patch, { phase: null, retry: null });
});
