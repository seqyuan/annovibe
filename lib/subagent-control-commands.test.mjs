import assert from "node:assert/strict";
import test from "node:test";

const {
  SUBAGENT_CONTROL_COMMANDS,
  SUBAGENT_CONTROL_ERROR_CODES,
  SubagentControlError,
  isSubagentControlCommand,
  isSubagentControlError,
  parseSubagentStatusParams,
  parseSubagentSteerParams,
  runSubagentControlCommand,
} = await import("./subagent-control-commands.ts");
const {
  SubagentRpcRemoteError,
  SubagentRpcTimeoutError,
  SubagentRpcUnavailableError,
} = await import("./subagent-rpc-client.ts");
const { ABSENT_SUBAGENT_CAPABILITIES } = await import("./subagent-control-box.ts");

const SESSION_FILE = "/Users/me/.pi/agent/sessions/--proj--/2026-11-05T00-00-00-000Z_abc.jsonl";

/**
 * 假 box：每个方法都是一次「RPC」。`calls` 就是调用计数 —— 校验失败的用例断言它
 * 全零（= 一次 RPC 都没发），这是本文件最核心的验收点。
 */
function createFakeBox({ capabilities, results = {}, throws = {} } = {}) {
  const calls = { capabilities: 0, status: 0, steer: 0, interrupt: 0, stop: 0, cost: 0 };
  const args = { status: [], steer: [], interrupt: [], stop: [] };
  const caps = capabilities ?? {
    available: true,
    source: "ping",
    actions: ["status", "steer", "interrupt", "stop", "cost"],
    events: { jobsChanged: true, childStatus: true, asyncComplete: true },
  };

  const run = (name, value) => {
    calls[name] += 1;
    if (throws[name]) throw throws[name];
    return value;
  };

  return {
    calls,
    args,
    async capabilities() {
      calls.capabilities += 1;
      if (throws.capabilities) throw throws.capabilities;
      return caps;
    },
    async status(target) {
      args.status.push(target);
      return run("status", results.status ?? { snapshot: { results: [] } });
    },
    async steer(input) {
      args.steer.push(input);
      return run("steer", results.steer ?? { ok: true, runId: input.id });
    },
    async interrupt(input) {
      args.interrupt.push(input);
      return run("interrupt", results.interrupt ?? { ok: true, runId: input.id });
    },
    async stop(input) {
      args.stop.push(input);
      return run("stop", results.stop ?? { ok: true, runId: input.id, state: "stopping" });
    },
    async cost() {
      return run("cost", results.cost ?? { version: 1 });
    },
  };
}

async function expectError(promise, { status, code }) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof SubagentControlError, `expected SubagentControlError, got ${error}`);
    assert.equal(error.status, status, error.message);
    assert.equal(error.code, code, error.message);
    assert.equal(error.expose, true);
    assert.ok(isSubagentControlError(error));
    return true;
  });
}

// ── 校验矩阵：422 且零 RPC ───────────────────────────────────────────────────

const INVALID_INPUTS = [
  ["status: empty id", { type: "subagent_status", id: "" }],
  ["status: whitespace id", { type: "subagent_status", id: "   " }],
  ["status: id with newline", { type: "subagent_status", id: "run-1\nrun-2" }],
  ["status: id over 200 chars", { type: "subagent_status", id: "x".repeat(201) }],
  ["status: negative index", { type: "subagent_status", id: "r1", index: -1 }],
  ["status: fractional index", { type: "subagent_status", id: "r1", index: 1.5 }],
  ["status: string index", { type: "subagent_status", id: "r1", index: "1" }],
  ["status: index above the cap", { type: "subagent_status", id: "r1", index: 1_000_001 }],
  ["status: extra dir param", { type: "subagent_status", id: "r1", dir: "/tmp/agents/run-3" }],
  ["steer: blank message", { type: "subagent_steer", id: "r1", message: "   \n  " }],
  ["steer: empty message", { type: "subagent_steer", id: "r1", message: "" }],
  ["steer: non-string message", { type: "subagent_steer", id: "r1", message: 42 }],
  ["steer: message over 4000 chars", { type: "subagent_steer", id: "r1", message: "x".repeat(4_001) }],
  ["steer: unknown mode", { type: "subagent_steer", id: "r1", message: "hi", mode: "nudge" }],
  ["steer: missing id", { type: "subagent_steer", message: "hi" }],
  ["steer: extra runId param", { type: "subagent_steer", id: "r1", message: "hi", runId: "r2" }],
  ["interrupt: empty id", { type: "subagent_interrupt", id: " " }],
  ["interrupt: index -2", { type: "subagent_interrupt", id: "r1", index: -2 }],
  ["interrupt: extra dir param", { type: "subagent_interrupt", id: "r1", dir: "/tmp/agents" }],
  ["stop: empty childId", { type: "subagent_stop", id: "r1", childId: "" }],
  ["stop: childId over 256 chars", { type: "subagent_stop", id: "r1", childId: "c".repeat(257) }],
  ["stop: extra dir param", { type: "subagent_stop", id: "r1", dir: "/tmp/agents" }],
  ["cost: extra param", { type: "subagent_cost", dir: "/tmp/agents" }],
  ["capabilities: extra param", { type: "subagent_capabilities", id: "r1" }],
];

for (const [label, command] of INVALID_INPUTS) {
  test(`${label} -> 422 SUBAGENT_INVALID_PARAMS without any RPC`, async () => {
    const box = createFakeBox();
    await expectError(runSubagentControlCommand(box, command), {
      status: 422,
      code: SUBAGENT_CONTROL_ERROR_CODES.invalidParams,
    });
    // 一次 RPC 都没发：**连 capacities 都没有**（校验在能力探测之前）
    assert.deepEqual(box.calls, {
      capabilities: 0, status: 0, steer: 0, interrupt: 0, stop: 0, cost: 0,
    });
  });
}

test("validation runs before capability gating (a 422 wins over an unavailable box)", async () => {
  const box = createFakeBox({ capabilities: ABSENT_SUBAGENT_CAPABILITIES });
  await expectError(
    runSubagentControlCommand(box, { type: "subagent_steer", id: "r1", message: "" }),
    { status: 422, code: SUBAGENT_CONTROL_ERROR_CODES.invalidParams },
  );
  assert.equal(box.calls.capabilities, 0);
});

// ── 能力门控 ─────────────────────────────────────────────────────────────────

test("unavailable capabilities -> 501 SUBAGENT_UNAVAILABLE without calling the method", async () => {
  const box = createFakeBox({ capabilities: ABSENT_SUBAGENT_CAPABILITIES });
  for (const command of [
    { type: "subagent_status", id: "r1" },
    { type: "subagent_steer", id: "r1", message: "hi" },
    { type: "subagent_interrupt", id: "r1" },
    { type: "subagent_stop", id: "r1" },
    { type: "subagent_cost" },
  ]) {
    await expectError(runSubagentControlCommand(box, command), {
      status: 501,
      code: SUBAGENT_CONTROL_ERROR_CODES.unavailable,
    });
  }
  assert.deepEqual(box.calls, {
    capabilities: 5, status: 0, steer: 0, interrupt: 0, stop: 0, cost: 0,
  });
});

test("a method missing from the capability ad -> 501 SUBAGENT_CAPABILITY_MISSING", async () => {
  const box = createFakeBox({
    capabilities: {
      available: true,
      source: "ping",
      actions: ["status"],
      events: { jobsChanged: false, childStatus: false, asyncComplete: false },
    },
  });
  await expectError(
    runSubagentControlCommand(box, { type: "subagent_steer", id: "r1", message: "hi" }),
    { status: 501, code: SUBAGENT_CONTROL_ERROR_CODES.capabilityMissing },
  );
  await expectError(
    runSubagentControlCommand(box, { type: "subagent_cost" }),
    { status: 501, code: SUBAGENT_CONTROL_ERROR_CODES.capabilityMissing },
  );
  assert.equal(box.calls.status, 0);
  assert.equal(box.calls.steer, 0);
  assert.equal(box.calls.cost, 0);
});

test("an unavailable box (null) degrades instead of throwing an unsupported command", async () => {
  // 未接线 / 已 dispose 的 wrapper：能力快照是「不可用」，命令本身仍被认识。
  assert.deepEqual(
    await runSubagentControlCommand(null, { type: "subagent_capabilities" }),
    ABSENT_SUBAGENT_CAPABILITIES,
  );
  await expectError(
    runSubagentControlCommand(null, { type: "subagent_status" }),
    { status: 501, code: SUBAGENT_CONTROL_ERROR_CODES.unavailable },
  );
});

test("subagent_capabilities returns the snapshot (200) even when unavailable", async () => {
  const box = createFakeBox({ capabilities: { ...ABSENT_SUBAGENT_CAPABILITIES, reason: "not-installed" } });
  const capabilities = await runSubagentControlCommand(box, { type: "subagent_capabilities" });
  assert.equal(capabilities.available, false);
  assert.equal(capabilities.reason, "not-installed");
  assert.deepEqual(capabilities.actions, []);
  assert.equal(box.calls.capabilities, 1);
});

// ── 正常路径：参数规范化 ─────────────────────────────────────────────────────

test("status trims the id and forwards an optional index", async () => {
  const box = createFakeBox();
  await runSubagentControlCommand(box, { type: "subagent_status", id: "  r1  " });
  await runSubagentControlCommand(box, { type: "subagent_status", id: "r1", index: 3 });
  await runSubagentControlCommand(box, { type: "subagent_status" });
  assert.deepEqual(box.args.status, [{ id: "r1" }, { id: "r1", index: 3 }, {}]);
});

test("steer normalizes message/mode and keeps index out when absent", async () => {
  const box = createFakeBox();
  await runSubagentControlCommand(box, {
    type: "subagent_steer", id: "r1 ", message: "  narrow the scope  ", mode: "follow_up",
  });
  await runSubagentControlCommand(box, { type: "subagent_steer", id: "r1", message: "hi", index: 0 });
  assert.deepEqual(box.args.steer, [
    { id: "r1", message: "narrow the scope", mode: "follow_up" },
    { id: "r1", message: "hi", index: 0 },
  ]);
});

test("stop forwards childId and interrupt forwards only the id", async () => {
  const box = createFakeBox();
  await runSubagentControlCommand(box, { type: "subagent_stop", id: "r1", childId: " c0 " });
  await runSubagentControlCommand(box, { type: "subagent_interrupt", id: "r1" });
  assert.deepEqual(box.args.stop, [{ id: "r1", childId: "c0" }]);
  assert.deepEqual(box.args.interrupt, [{ id: "r1" }]);
});

test("the six command names are exactly the documented set", () => {
  assert.deepEqual([...SUBAGENT_CONTROL_COMMANDS], [
    "subagent_capabilities",
    "subagent_status",
    "subagent_steer",
    "subagent_interrupt",
    "subagent_stop",
    "subagent_cost",
  ]);
  for (const command of SUBAGENT_CONTROL_COMMANDS) {
    assert.equal(isSubagentControlCommand(command), true, command);
  }
  for (const other of ["", "status", "SUBAGENT_STATUS", "subagent_status ", "__proto__", "toString"]) {
    assert.equal(isSubagentControlCommand(other), false, other);
  }
});

test("an unknown command type is a plain error, not a domain error", async () => {
  await assert.rejects(
    runSubagentControlCommand(createFakeBox(), { type: "subagent_nope" }),
    (error) => {
      assert.equal(isSubagentControlError(error), false);
      assert.match(error.message, /Unsupported subagent control command/);
      return true;
    },
  );
});

test("the exported parsers are usable on their own (pure, no bus)", () => {
  assert.deepEqual(parseSubagentStatusParams({ type: "subagent_status" }), {});
  assert.deepEqual(parseSubagentSteerParams({ type: "subagent_steer", id: "r1", message: " hi " }), {
    id: "r1", message: "hi",
  });
  assert.throws(
    () => parseSubagentSteerParams({ type: "subagent_steer", id: "r1", message: "hi", dir: "/x" }),
    (error) => isSubagentControlError(error) && error.status === 422,
  );
});

// ── 错误映射表 ───────────────────────────────────────────────────────────────

const ERROR_MAPPINGS = [
  [new SubagentRpcTimeoutError("status", 4_000), 504, "SUBAGENT_RPC_TIMEOUT"],
  [new SubagentRpcUnavailableError("wrapper-destroyed"), 501, "SUBAGENT_UNAVAILABLE"],
  [new SubagentRpcRemoteError("status", "invalid_params", "RPC steer requires a non-empty message."), 422, "SUBAGENT_INVALID_PARAMS"],
  [new SubagentRpcRemoteError("status", "invalid_request", "bad request"), 422, "SUBAGENT_INVALID_PARAMS"],
  [new SubagentRpcRemoteError("status", "unsupported_method", "no such method"), 422, "SUBAGENT_INVALID_PARAMS"],
  [new SubagentRpcRemoteError("stop", "not_found", "Async run not found"), 404, "SUBAGENT_RUN_NOT_FOUND"],
  [new SubagentRpcRemoteError("stop", "invalid_state", "Async run r1 is complete; stop only supports running or queued async runs."), 409, "SUBAGENT_RUN_NOT_CONTROLLABLE"],
  [new SubagentRpcRemoteError("status", "no_active_session", "No active extension context for subagent RPC."), 501, "SUBAGENT_UNAVAILABLE"],
  [new SubagentRpcRemoteError("stop", "execution_failed", "persisted but terminal proof is not ready"), 502, "SUBAGENT_EXECUTION_FAILED"],
];

for (const [thrown, status, code] of ERROR_MAPPINGS) {
  test(`RPC error ${thrown.name}(${thrown.code ?? "-"}) -> ${status} ${code}`, async () => {
    const box = createFakeBox({
      results: { status: undefined },
      throws: { status: thrown },
    });
    // results.status 不会用到：box.status 直接抛
    await expectError(runSubagentControlCommand(box, { type: "subagent_status", id: "r1" }), {
      status,
      code,
    });
  });
}

test("a domain error message never carries an absolute path", async () => {
  const box = createFakeBox({
    throws: {
      stop: new SubagentRpcRemoteError(
        "stop",
        "not_found",
        `Status file not found for async run 'r1' in ${SESSION_FILE}`,
      ),
    },
  });
  await assert.rejects(
    runSubagentControlCommand(box, { type: "subagent_stop", id: "r1" }),
    (error) => {
      assert.equal(error.status, 404);
      assert.doesNotMatch(error.message, /\/Users\//);
      assert.match(error.message, /<path>/);
      return true;
    },
  );
});

test("a non-RPC error is rethrown untouched (routes still answer 500)", async () => {
  const box = createFakeBox({ throws: { cost: new TypeError("boom") } });
  await assert.rejects(
    runSubagentControlCommand(box, { type: "subagent_cost" }),
    (error) => {
      assert.equal(error instanceof TypeError, true);
      assert.equal(isSubagentControlError(error), false);
      return true;
    },
  );
});

test("error codes stay closed (the api smoke and the UI both switch on them)", () => {
  assert.deepEqual(Object.values(SUBAGENT_CONTROL_ERROR_CODES).sort(), [
    "SUBAGENT_CAPABILITY_MISSING",
    "SUBAGENT_EXECUTION_FAILED",
    "SUBAGENT_INVALID_PARAMS",
    "SUBAGENT_RPC_TIMEOUT",
    "SUBAGENT_RUN_NOT_CONTROLLABLE",
    "SUBAGENT_RUN_NOT_FOUND",
    "SUBAGENT_UNAVAILABLE",
  ]);
});
