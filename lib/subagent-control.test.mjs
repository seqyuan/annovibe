import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const {
  ABSENT_SUBAGENT_CONTROL_CAPABILITIES,
  SUBAGENT_GONE_GRACE_MS,
  SUBAGENT_PENDING_TIMEOUT_MS,
  SUBAGENT_TERMINAL_STATES,
  SUBAGENT_UNAVAILABLE_NOTICE,
  applyAccepted,
  applyAuthoritative,
  applyChildStatus,
  capabilitiesAllow,
  collectAuthoritativeStates,
  controlErrorNotice,
  createTargetState,
  deriveRowActions,
  describeCeilingHint,
  expirePending,
  formatCostAmount,
  formatCostLine,
  MAX_COST_AMOUNT,
  isSubagentControlEvent,
  isTerminalRunState,
  nextPendingExpiry,
  parseControlCapabilities,
  resolveRowStatus,
  rollback,
  toSubagentWireEvent,
  visibleCostLine,
} = await import("./subagent-control.ts");

const { SUBAGENT_LIVE_RUN_STATES, SUBAGENT_UPSTREAM_RUN_STATES } = await import("./subagent-run-states.ts");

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
  // paused 是终态（与上游 `terminalState()` 一致）：**没有** stop。
  // 之前这里钉的是 `stop: true`（paused 的根节点可以停）—— 那正是 60 s 灰按钮
  // 循环的入口（审计 R6-F1）：受理 `stop` 的 paused run 永远等不到一个非 paused
  // 的权威状态，降级后按钮又回来，可以再点一次。
  assert.deepEqual(deriveRowActions({ state: "paused", kind: "subagent", isRoot: true }, full), {
    stop: false, steer: false, interrupt: false,
  });
  assert.deepEqual(deriveRowActions({ state: "paused", kind: "step", isRoot: false }, full), {
    stop: false, steer: false, interrupt: false,
  });
  // A workflow container has no current step to interrupt; its step children do.
  assert.deepEqual(deriveRowActions({ state: "running", kind: "workflow", isRoot: true }, full), {
    stop: true, steer: true, interrupt: false,
  });
  // Terminal and in-flight-overlay states expose nothing.
  for (const state of ["completed", "failed", "stopped", "complete", "partial", "paused", "rejected", "unknown", "stopping", "interrupting", "gone"]) {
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

test("cost amounts are clamped to a printable magnitude, never exponential", () => {
  // `toFixed(4)` 在 |x| ≥ 1e21 退回指数写法（`$1e+21`）—— 账本是最容易被截图引用的
  // 东西（审计 R6-F8），所以钳在 MAX_COST_AMOUNT。
  assert.equal(formatCostAmount(1e21), formatCostAmount(MAX_COST_AMOUNT));
  assert.equal(formatCostAmount(1e21).includes("e+"), false);
  assert.equal(formatCostAmount(MAX_COST_AMOUNT), "$1000000000000000.0000");
  assert.equal(formatCostAmount(Number.MAX_VALUE), "$1000000000000000.0000");
  // 上限之下的值一位都不动（钳制不能顺手把正常金额改成 1e15）。
  assert.equal(formatCostAmount(0.0123), "$0.0123");
});

test("a missing total falls back to parent + children instead of printing $0.0000", () => {
  const base = {
    version: 1,
    parent: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 1, turns: 1 },
    children: [],
    childTotal: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0.5, turns: 1 },
  };
  // 没有 `total` 字段：parent 是 $1.0000，账本不能报 total $0.0000。
  const noTotal = formatCostLine(base);
  assert.equal(noTotal.parent, "$1.0000");
  assert.equal(noTotal.children, "$0.5000");
  assert.equal(noTotal.total, "$1.5000", "total 缺失 → parent + children");
  assert.equal(noTotal.text, "parent $1.0000 · children $0.5000 · total $1.5000");

  // 明确的 0 是上游的读数，照抄（不能把"确实没花钱"改成 parent+children）。
  const zeroTotal = formatCostLine({ ...base, total: { ...base.childTotal, cost: 0 } });
  assert.equal(zeroTotal.total, "$0.0000");

  // 两边都缺：0 + 0 仍是 $0.0000，不是 NaN。
  const nothing = formatCostLine({ version: 1, children: [] });
  assert.equal(nothing.total, "$0.0000");
  assert.equal(nothing.text.includes("NaN"), false);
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

// ── 无变化 → 同一个 Map 引用（R4-F2：整窗重渲染）──────────────────────────────

test("no-op overlays return the SAME Map reference (per-event re-render guard)", () => {
  // `hooks/useSubagentControl.ts` 每条 `jobs-changed` / `child-status` 都
  // `setTargets()`；返回新 Map 就等于把整窗聊天区按事件速率重渲染（0.8.190 实测：
  // 空表也 `new Map()`）。identity 是这条路径唯一的护栏。
  const empty = new Map();
  assert.equal(applyAuthoritative(empty, [], T0), empty, "空表 + 空快照");
  assert.equal(applyChildStatus(empty, { runId: "run-1", status: "running" }), empty, "没有跟踪的 run");
  assert.equal(applyChildStatus(empty, { status: "running" }), empty, "没有 runId");
  assert.equal(rollback(empty, "run-1", "boom"), empty, "回滚一个没跟踪的 run");
  assert.equal(expirePending(empty, T0 + SUBAGENT_PENDING_TIMEOUT_MS * 2), empty, "空表无从降级");

  const settled = map(target({ runId: "run-1", status: "stopped" }));
  assert.equal(
    applyAuthoritative(settled, [{ runId: "run-1", state: "stopped" }], T0 + 5_000),
    settled,
    "权威状态和 overlay 完全一致 → 同一个引用",
  );
  assert.equal(
    applyAuthoritative(settled, [{ runId: "run-1", state: "stopped" }, { runId: "run-2", state: "running" }], T0),
    settled,
    "快照里多一个别的 run 不影响这一条",
  );

  // 从快照里消失是一次真的变化（记下 missingSince）……
  const missing = applyAuthoritative(settled, [], T0);
  assert.notEqual(missing, settled);
  assert.equal(missing.get("run-1").missingSince, T0);
  // ……但已观测到终态的 run 不会被改写成 `gone`，所以宽限期过后仍然没有变化。
  assert.equal(
    applyAuthoritative(missing, [], T0 + SUBAGENT_GONE_GRACE_MS + 1),
    missing,
    "已知终态的 run 从快照滑出去不标 gone（也就没有变化）",
  );

  const withChild = applyChildStatus(settled, { runId: "run-1", childId: "c-1", status: "running", ts: 5 });
  assert.notEqual(withChild, settled, "真的变了就给新 Map");
  assert.equal(
    applyChildStatus(withChild, { runId: "run-1", childId: "c-1", status: "running", ts: 5 }),
    withChild,
    "同一条 child-status 重复到达是 no-op",
  );
});

// ── R4-F4：rejected / partial 也是终态 ───────────────────────────────────────

test("rejected / partial are terminal: they clear stopping instead of leaving it grey", () => {
  for (const state of ["rejected", "partial"]) {
    const accepted = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
    assert.equal(resolveRowStatus(accepted.get("run-1"), "running"), "stopping", state);
    const settled = applyAuthoritative(accepted, [{ runId: "run-1", state }], T0 + 1_000);
    const row = settled.get("run-1");
    assert.equal(row.pending, null, `${state} 必须清掉 pending`);
    assert.equal(row.pendingSince, null, state);
    assert.equal(row.expired, false, state);
    assert.equal(resolveRowStatus(row, "running"), state);
  }
});

test("上游状态集合与终态表由同一张表派生（两份枚举不允许再漂移）", async () => {
  // 这条只该管一件事：**两份枚举同源**。它不该管某个具体状态归哪一边。
  //
  // 上一版把"非终态集合"硬编码成 `["queued", "running"]`（再加上 `paused`），于是
  // 只能「冻结」当时的判据 —— 把 `paused` 改对反而变红（审计 R6-F12）。现在期望值
  // 本身也从 `SUBAGENT_RUN_STATE_TABLE` 派生，所以翻转任何一格 `terminal` 都不会让
  // 这条测试变红；`paused` 的取值由行为测试钉（`deriveRowActions()` 不给它按钮 +
  // 权威状态是 paused 时清 pending）。
  //
  // 它仍然有牙：`isTerminalRunState()` / `SUBAGENT_TERMINAL_STATES` /
  // `SUBAGENT_LIVE_RUN_STATES` 任何一处改成手写列表并与表分叉，断言就红。
  const { SUBAGENT_RUN_STATE_TABLE } = await import("./subagent-run-states.ts");
  const tableTerminal = SUBAGENT_RUN_STATE_TABLE.filter((entry) => entry.terminal).map((entry) => entry.state);
  const tableLive = SUBAGENT_RUN_STATE_TABLE.filter((entry) => !entry.terminal).map((entry) => entry.state);

  assert.deepEqual(
    [...SUBAGENT_TERMINAL_STATES].sort(),
    [...tableTerminal].sort(),
    "终态集合必须逐项等于表里 terminal: true 的那些",
  );
  assert.deepEqual(
    [...SUBAGENT_LIVE_RUN_STATES].sort(),
    [...tableLive].sort(),
    "非终态集合必须逐项等于表里 terminal: false 的那些",
  );
  for (const entry of SUBAGENT_RUN_STATE_TABLE) {
    assert.equal(isTerminalRunState(entry.state), entry.terminal, `${entry.state} 的判据必须与表一致`);
  }

  // 两组都非空：一张全终态或全非终态的表不是"同源"，而是"算错"。
  const upstreamTerminal = SUBAGENT_UPSTREAM_RUN_STATES.filter((state) => isTerminalRunState(state));
  const upstreamLive = SUBAGENT_UPSTREAM_RUN_STATES.filter((state) => !isTerminalRunState(state));
  assert.ok(upstreamTerminal.length > 0, "上游至少要有终态（complete / failed 之类）");
  assert.ok(upstreamLive.length > 0, "上游至少要有非终态（queued / running）");
  assert.equal(
    upstreamTerminal.length + upstreamLive.length,
    SUBAGENT_UPSTREAM_RUN_STATES.length,
    "每个上游状态都必须恰好归入一边",
  );
  // 上游状态必须全部出现在表里（快照解析 / 回执投影的闭合枚举靠它兜住新状态）。
  for (const state of SUBAGENT_UPSTREAM_RUN_STATES) {
    assert.ok(
      SUBAGENT_RUN_STATE_TABLE.some((entry) => entry.state === state),
      `${state} 是上游状态，表里必须有它`,
    );
  }

  // 本地/历史拼写同样算终点（这条与本表无关，是对"本地状态也得是终点"的裁决）。
  for (const state of ["completed", "gone"]) {
    assert.ok(SUBAGENT_TERMINAL_STATES.includes(state), state);
  }
});

// ── R6-F1：paused 的终态判据与上游一致 ───────────────────────────────────────

test("a paused run cannot be stopped, so the 60 s grey-button loop cannot start", () => {
  const full = parseControlCapabilities(capabilities());
  // 以前 paused 的根节点是可停的（`LIVE_STATES.has || paused && isRoot`）。
  assert.equal(deriveRowActions({ state: "paused", kind: "subagent", isRoot: true }, full).stop, false);
  // 即便有人绕过按钮直接发 stop：paused 是终态，paused 的权威状态会立刻清 pending，
  // 不会留下一个等 60 s 的 `stopping`。
  const accepted = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
  const settled = applyAuthoritative(accepted, [{ runId: "run-1", state: "paused" }], T0 + 5_000);
  assert.equal(settled.get("run-1").pending, null, "paused 必须清掉 pending");
  assert.equal(resolveRowStatus(settled.get("run-1"), "paused"), "paused");
});

// ── R6-F3：先降级、后终态——`expired` 必须无条件清掉 ──────────────────────

test("a terminal state that arrives after the downgrade clears expired too", () => {
  // 60 s 降级现在是一个**独立的定时器**（`hooks/useSubagentControl.ts`），所以
  // 「定时器先到、status 应答后到」是正常竞争，不是边角。旧实现把 `expired: false`
  // 写在 `pending !== null` 分支里，而 `expirePending()` 已经把 `pending` 置空 ——
  // 于是这一行会永远同时显示 `stopped` 和「已请求，仍在运行」。
  const accepted = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
  const downgraded = expirePending(accepted, T0 + SUBAGENT_PENDING_TIMEOUT_MS);
  assert.equal(downgraded.get("run-1").expired, true);
  assert.equal(downgraded.get("run-1").pending, null);

  const settled = applyAuthoritative(downgraded, [{ runId: "run-1", state: "stopped" }], T0 + 61_000);
  const row = settled.get("run-1");
  assert.equal(row.status, "stopped");
  assert.equal(row.expired, false, "降级之后到达的终态必须把「已请求，仍在运行」收掉");
  assert.equal(row.pending, null);
  // 对照：「终态先进、降级后到」这个顺序本来就不会留 expired（降级只碰 pending）。
  const terminalFirst = applyAuthoritative(accepted, [{ runId: "run-1", state: "stopped" }], T0 + 1_000);
  assert.equal(terminalFirst.get("run-1").expired, false);
});

// ── R4-F1 的副作用：60 s 降级必须能脱离 RPC 发生 ─────────────────────────────

test("expirePending downgrades without any status read (the panel timer path)", () => {
  const accepted = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
  assert.equal(nextPendingExpiry(accepted), T0 + SUBAGENT_PENDING_TIMEOUT_MS);
  assert.equal(expirePending(accepted, T0 + SUBAGENT_PENDING_TIMEOUT_MS - 1), accepted, "没到点 → 同一引用");

  const expired = expirePending(accepted, T0 + SUBAGENT_PENDING_TIMEOUT_MS);
  assert.notEqual(expired, accepted);
  const row = expired.get("run-1");
  assert.equal(row.pending, null);
  assert.equal(row.pendingSince, null);
  assert.equal(row.expired, true);
  // 「已请求，仍在运行」：按钮回来了，人可以重试。
  assert.equal(resolveRowStatus(row, "running"), "running");
  assert.equal(nextPendingExpiry(expired), null, "降级之后没有下一个到期点");
});

test("nextPendingExpiry reports the earliest deadline and ignores settled rows", () => {
  let targets = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 + 20_000 });
  targets = applyAccepted(targets, { runId: "run-2", action: "interrupt", now: T0 });
  assert.equal(nextPendingExpiry(targets), T0 + SUBAGENT_PENDING_TIMEOUT_MS, "run-2 更早到期");

  targets = applyAuthoritative(targets, [{ runId: "run-2", state: "stopped" }], T0 + 1_000);
  assert.equal(nextPendingExpiry(targets), T0 + 20_000 + SUBAGENT_PENDING_TIMEOUT_MS, "run-2 已终态，不再计时");
  assert.equal(nextPendingExpiry(new Map()), null);
});

test("a failed status read cannot keep a row in stopping past the deadline", () => {
  // 旧实现只在 `applyAuthoritative()` 里算降级，而那个函数只有**成功的** status
  // 读才会被调用 → status 一直失败时行永久停在 stopping、按钮全灰（R4-F1）。
  // 这条断言只用手工时间戳，不碰任何 RPC。
  const accepted = applyAccepted(new Map(), { runId: "run-1", action: "stop", now: T0 });
  for (const t of [T0 + 1_000, T0 + 30_000, T0 + 59_000]) {
    assert.equal(resolveRowStatus(expirePending(accepted, t).get("run-1"), "running"), "stopping", `t=${t - T0}`);
  }
  const downgraded = expirePending(accepted, T0 + SUBAGENT_PENDING_TIMEOUT_MS);
  assert.equal(resolveRowStatus(downgraded.get("run-1"), "running"), "running");
  const actions = deriveRowActions(
    { state: resolveRowStatus(downgraded.get("run-1"), "running"), kind: "subagent", isRoot: true },
    { available: true, source: "ready", actions: ["status", "steer", "interrupt", "stop", "cost"], events: {} },
  );
  assert.equal(actions.stop, true, "降级之后 stop 必须重新可点（否则人没法重试）");
});

// ── C2 的接线侧：面板关着时连 state 都不该改 ─────────────────────────────────
//
// `hooks/useSubagentControl.ts` 加载不进 `node --test`（React），所以这条用一个
// 源码守卫钉住（与 `lib/agent-command-gate.test.mjs` 同一个做法）：`handleEvent`
// 必须在**第一处** `setTargets` 之前就因面板关闭而 return，否则一条 child-status
// 会把整窗聊天区按事件速率重渲染（审计 R4-F2）。

const hookSource = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "useSubagentControl.ts"),
  "utf8",
);

test("handleEvent returns before touching state when the drawer is closed", () => {
  const start = hookSource.indexOf("const handleEvent = useCallback(");
  assert.ok(start >= 0, "找不到 handleEvent");
  const end = hookSource.indexOf("const setInflightFor", start);
  assert.ok(end > start, "找不到 handleEvent 的结尾");
  const body = hookSource.slice(start, end);

  const guard = body.indexOf("if (!openRef.current) return;");
  const firstSetState = Math.min(
    ...["setTargets(", "setCost(", "setLastError(", "setInflight("]
      .map((needle) => body.indexOf(needle))
      .filter((index) => index >= 0),
  );
  assert.ok(guard >= 0, "handleEvent 必须有 openRef 守卫");
  assert.ok(firstSetState >= 0, "handleEvent 里应该有 state 更新");
  assert.ok(guard < firstSetState, "守卫必须排在所有 setState 之前");
});

test("a cost ledger never renders without the cost capability", () => {
  // Audit F6: every button was gated on `capabilities.actions`, the ledger was
  // not — a stale cost snapshot printed `$` under "no capabilities".
  const cost = {
    parent: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.5, turns: 1 },
    children: [],
    childTotal: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
    total: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.5, turns: 1 },
    unresolvedAsyncChildren: 0,
  };
  const withCost = { available: true, source: "ready", actions: ["status", "cost"], events: {} };
  const withoutCost = { available: true, source: "ready", actions: ["status"], events: {} };
  const absent = { available: false, source: "absent", actions: [], events: {} };

  assert.equal(visibleCostLine(withCost, cost)?.text.includes("$"), true);
  assert.equal(visibleCostLine(withoutCost, cost), null);
  assert.equal(visibleCostLine(absent, cost), null);
  assert.equal(visibleCostLine(withCost, null), null);
});

// ── R6-F4：「重试」在 501 之后是死按钮 → 不画它 ──────────────────────────────
//
// 两种错误的渲染差异钉在这一个纯决策上（面板照它渲染）：`retryStatus()` 的第一道
// 门就是能力，能力撤了它连 `setLastError(null)` 都不做 —— 画一个按钮就是点了没反应
// 的死按钮，而它会是面板上**唯一**还活着的控件（其余按钮都随能力一起消失）。

test("a retryable failure gets a retry button; an unavailable channel gets a static line", () => {
  const ok = parseControlCapabilities(capabilities());
  const gone = parseControlCapabilities({ available: false, source: "absent", reason: "not-installed", actions: [] });

  assert.deepEqual(controlErrorNotice(ok, "504 upstream timeout"), {
    message: "控制请求失败：504 upstream timeout",
    retryable: true,
  });
  assert.deepEqual(controlErrorNotice(gone, "SUBAGENT_UNAVAILABLE"), {
    message: SUBAGENT_UNAVAILABLE_NOTICE,
    retryable: false,
  });
  // 能力被撤（501 之后 `useSubagentControl` 就是这么做的）→ 同一个答案：不可重试。
  assert.equal(controlErrorNotice(ABSENT_SUBAGENT_CONTROL_CAPABILITIES, "boom").retryable, false);
  // 没有失败就没有错误条。
  assert.equal(controlErrorNotice(ok, null), null);
  assert.equal(controlErrorNotice(ok, "   "), null);
  assert.equal(controlErrorNotice(ok, undefined), null);
  // 面板渲染的分支必须跟着这个布尔走（源码守卫：按钮只在 `retryable` 为真时出现）。
  assert.equal(SUBAGENT_UNAVAILABLE_NOTICE.includes("pi-subagents"), true);
});

test("the panel renders the retry button only behind controlErrorNotice()", () => {
  const panel = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "components", "SubagentPanel.tsx"),
    "utf8",
  );
  // 旧的写法只看 `control?.lastError` —— 那正是 F4 的形状。
  assert.doesNotMatch(panel, /control\?\.lastError\s*&&\s*\(/, "错误条不能再只看 lastError");
  assert.match(panel, /controlErrorNotice\(control\?\.capabilities, control\?\.lastError\)/);
  const retryIndex = panel.indexOf('data-testid="subagent-control-retry"');
  assert.ok(retryIndex > 0, "重试按钮应该还在（可重试的那一半）");
  const noticeIndex = panel.indexOf("notice.retryable && (");
  assert.ok(noticeIndex > 0 && noticeIndex < retryIndex, "重试按钮必须在 retryable 分支里");
});

// ── R6-F7：`capabilities.actions` 非数组时不许抛 TypeError ────────────────────

test("a malformed actions field degrades instead of throwing", () => {
  // 今天从网络进不来（`parseControlCapabilities()` 永远产出数组），但面板**没有**
  // 自己的 error boundary：渲染期抛错会冒到 `app/error.tsx` 的路由边界，整个 app
  // shell 被换成一页「服务似乎挂了」（审计 R6-F7）。
  for (const actions of ["status", null, {}, 42, undefined]) {
    const raw = { available: true, source: "ready", actions };
    const parsed = parseControlCapabilities(raw);
    assert.deepEqual(parsed.actions, [], `parse(${JSON.stringify(actions)}) → 空动作`);
    assert.equal(parsed.available, false, `parse(${JSON.stringify(actions)}) → 不可用`);
    // 更危险的一条：绕过 parse 直接喂给决策函数（纵深防御的最后一层）。
    const malformed = { available: true, source: "ready", actions, events: {} };
    assert.equal(capabilitiesAllow(malformed, "cost"), false);
    assert.deepEqual(deriveRowActions({ state: "running", kind: "subagent" }, malformed), {
      stop: false, steer: false, interrupt: false,
    });
    assert.equal(visibleCostLine(malformed, { parent: { cost: 1 } }), null);
    assert.equal(controlErrorNotice(malformed, "boom").retryable, false);
  }
});

// ── R6-F2 的接线侧：`agent_settled` 是有界复活的一个入口 ──────────────────────
//
// `hooks/useSubagentControl.ts` 加载不进 `node --test`（React），所以这条与上面
// `handleEvent` 面板守卫一样用源码断言：`agent_settled` 分支必须调 `poller.probe()`
// （否则 0.8.191 的「永久挂起」原样存活 —— 一次瞬时 504 之后连 run 结束都不会刷新），
// 且必须仍然被 `openRef` + 能力门控（面板关着 / 通道没了都不许发请求）。

test("agent_settled revives the poller, behind the open + capability gates", () => {
  const start = hookSource.indexOf('if (type === "agent_settled") {');
  assert.ok(start >= 0, "handleEvent 里应有 agent_settled 分支");
  const end = hookSource.indexOf("if (!openRef.current) return;", start);
  assert.ok(end > start, "agent_settled 分支之后应紧跟面板守卫");
  const branch = hookSource.slice(start, end);
  assert.match(branch, /poller\.probe\(\)/, "agent_settled 必须允许一次探测（有界复活）");
  assert.match(branch, /openRef\.current/, "面板关着时不许探测");
  assert.match(branch, /capabilitiesAllow\(capabilitiesRef\.current, "status"\)/, "通道不可用时不许探测");
});

// ── 能力上限的提示行（§23 第 1 条后半）────────────────────────────────────────
//
// ceiling 的失败模式是 **fail-open**：loader 坏掉时子 agent 照旧拿到全部工具，而
// 唯一的痕迹是一个 JSON 字段 + 一行 console.warn。这六种输入就是那句文案的全部协议，
// 语气（tone）与文案同等重要：默认态（off / dry-run）不许画成告警，否则真告警
// （not-synced）会变成背景噪声。

function ceiling(overrides = {}) {
  return { mode: "enforce", status: "registered", allowedTools: 7, ...overrides };
}

test("the ceiling hint: off and dry-run are muted, never warnings", () => {
  assert.deepEqual(describeCeilingHint(ceiling({ mode: "off", status: "off", allowedTools: 0 })), {
    text: "子 agent 能力上限：关闭",
    tone: "muted",
  });
  assert.deepEqual(describeCeilingHint(ceiling({ mode: "dry-run", status: "dry-run" })), {
    text: "子 agent 能力上限：dry-run（只记录，未强制）",
    tone: "muted",
  });
});

test("the ceiling hint: a registered enforce ceiling is the only 'ok'", () => {
  assert.deepEqual(describeCeilingHint(ceiling({ allowedTools: 19 })), {
    text: "子 agent 能力上限：已强制 · 19 个工具",
    tone: "ok",
  });
  // The count is a count: a fractional / negative value is normalised by the
  // projection, not printed raw.
  assert.match(describeCeilingHint(ceiling({ allowedTools: 2.9 })).text, /已强制 · 2 个工具/);
  assert.match(describeCeilingHint(ceiling({ allowedTools: -1 })).text, /已强制 · 0 个工具/);
});

test("the ceiling hint: denyExtensions 只在真的注册了的那一支后面补一句", () => {
  // 未信任项目 → pi-subagents 收到 denyExtensions: true，扩展与 `mcp:` 对子 agent 关闭。
  const untrusted = describeCeilingHint(ceiling({ allowedTools: 19, denyExtensions: true }));
  assert.deepEqual(untrusted, {
    text: "子 agent 能力上限：已强制 · 19 个工具（项目未信任：扩展与 MCP 对子 agent 关闭）",
    tone: "ok",
  });
  assert.equal(untrusted.text.includes("已强制"), true);

  // 已信任：一个字都不多。
  assert.equal(
    describeCeilingHint(ceiling({ allowedTools: 19, denyExtensions: false })).text,
    "子 agent 能力上限：已强制 · 19 个工具",
  );

  // dry-run / not-synced / 不可用三种状态里没有注册可描述，所以**不许**带这句：
  // 前两者什么都没生效，后者连运行时都没有。说了就是拿一个字段冒充事实。
  for (const input of [
    { mode: "dry-run", status: "dry-run", allowedTools: 3, denyExtensions: true },
    { status: "not-synced", allowedTools: 0, denyExtensions: true },
    { status: "unavailable", allowedTools: 0, denyExtensions: true, reason: "not-installed" },
  ]) {
    assert.equal(describeCeilingHint(ceiling(input)).text.includes("未信任"), false, JSON.stringify(input));
  }
});

test("the ceiling hint: enforce + not-synced is a warning, and never says 已强制", () => {
  const hint = describeCeilingHint(ceiling({ status: "not-synced", allowedTools: 0 }));
  assert.deepEqual(hint, {
    text: "子 agent 能力上限：未生效（enforce 已开启但尚未同步）",
    tone: "warn",
  });
  // The whole point of the line: a fail-open window must never read as a constraint.
  assert.equal(hint.text.includes("已强制"), false);
});

test("the ceiling hint: unusable statuses warn with the closed-set code", () => {
  for (const [status, reason, code] of [
    ["too-old", "below-min-version", "below-min-version"],
    ["unavailable", "not-installed", "not-installed"],
    ["failed", "missing-session-id", "missing-session-id"],
  ]) {
    assert.deepEqual(describeCeilingHint(ceiling({ status, reason })), {
      text: `子 agent 能力上限：不可用（${code}）`,
      tone: "warn",
    }, status);
  }
  // No reason at all: fall back to the status, which is also a closed-set value.
  assert.deepEqual(describeCeilingHint(ceiling({ status: "unavailable" })), {
    text: "子 agent 能力上限：不可用（unavailable）",
    tone: "warn",
  });
  // A free-text reason never reaches the line — it would be a module path.
  assert.equal(
    describeCeilingHint(ceiling({ status: "failed", reason: "ENOENT: /home/x/.pi/agent/x" })).text,
    "子 agent 能力上限：不可用（unknown）",
  );
});

test("the ceiling hint: unwired / malformed / incoherent input renders nothing and never throws", () => {
  for (const input of [
    null,
    undefined,
    "enforce",
    42,
    [],
    {},
    { mode: "enforced", status: "registered", allowedTools: 1 },
    { mode: "enforce", status: "enforcing", allowedTools: 1 },
    // Incoherent pairs: `enforce` can never report `off`/`dry-run` (the server maps
    // a missing handle to `not-synced`), so guessing a sentence here would be wrong.
    { mode: "enforce", status: "off", allowedTools: 0 },
    { mode: "enforce", status: "dry-run", allowedTools: 0 },
  ]) {
    assert.equal(describeCeilingHint(input), null, JSON.stringify(input));
  }
});

test("the ceiling rides on the capability reply and is projected, not forwarded", () => {
  // The server attaches it to `subagent_capabilities` (`lib/subagent-control-box.ts`);
  // the client must keep it — and keep only the whitelist.
  const parsed = parseControlCapabilities({
    available: true,
    source: "ready",
    actions: ["status"],
    ceiling: {
      mode: "enforce",
      status: "not-synced",
      allowedTools: 0,
      applied: false,
      version: "0.84.0",
      sessionFile: "/Users/me/.pi/agent/sessions/parent.jsonl",
    },
  });
  assert.deepEqual(parsed.ceiling, {
    mode: "enforce",
    status: "not-synced",
    allowedTools: 0,
    denyExtensions: false,
  });
  // An absent field is "not wired", not "the ceiling is off".
  assert.equal(parseControlCapabilities({ available: true, actions: ["status"] }).ceiling, null);
  assert.equal(parseControlCapabilities({ available: false, reason: "not-installed" }).ceiling, null);
  // `available: false` does not mean "no ceiling": the check above only drops a
  // *malformed* field, and an install without pi-subagents still knows its mode.
  assert.deepEqual(
    parseControlCapabilities({
      available: false,
      reason: "not-installed",
      ceiling: { mode: "enforce", status: "unavailable", allowedTools: 0, reason: "not-installed" },
    }).ceiling,
    { mode: "enforce", status: "unavailable", allowedTools: 0, denyExtensions: false, reason: "not-installed" },
  );
});

test("the panel renders the ceiling hint behind describeCeilingHint(), with a stable testid", () => {
  const panel = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "components", "SubagentPanel.tsx"),
    "utf8",
  );
  assert.match(panel, /describeCeilingHint\(control\?\.capabilities\.ceiling\)/);
  assert.match(panel, /data-testid="subagent-ceiling-hint"/);
  // The tone is a data attribute, not inline string matching: smoke asserts on it.
  assert.match(panel, /data-tone=\{ceilingHint\.tone\}/);
});

test("an enforced ceiling that excludes read warns before the launch fails", () => {
  // `read` is special: pi-subagents throws at launch for an agent that loads skills
  // lazily when the ceiling excludes it, so "3 tools" alone is a lie by omission.
  const excluded = describeCeilingHint({
    mode: "enforce", status: "registered", allowedTools: 3, denyExtensions: false, allowsRead: false,
  });
  assert.equal(excluded?.tone, "warn");
  assert.match(excluded?.text ?? "", /未开 read/);
  assert.match(excluded?.text ?? "", /启动失败/);

  // A server that predates the field makes no claim: `undefined` must not be read
  // as `false` (that would turn a missing field into "children will fail").
  const unknown = describeCeilingHint({
    mode: "enforce", status: "registered", allowedTools: 3, denyExtensions: false,
  });
  assert.equal(unknown?.tone, "ok");
  assert.doesNotMatch(unknown?.text ?? "", /read/);

  // And the normal case stays quiet about it.
  const allowed = describeCeilingHint({
    mode: "enforce", status: "registered", allowedTools: 8, denyExtensions: false, allowsRead: true,
  });
  assert.equal(allowed?.tone, "ok");
  assert.doesNotMatch(allowed?.text ?? "", /read/);
});
