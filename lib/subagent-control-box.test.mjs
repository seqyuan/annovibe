import assert from "node:assert/strict";
import test from "node:test";

const {
  ABSENT_SUBAGENT_CAPABILITIES,
  SUBAGENT_CONTROL_TIMEOUTS,
  createSubagentControlBox,
} = await import("./subagent-control-box.ts");
const {
  SUBAGENT_RPC_READY_EVENT,
  SUBAGENT_RPC_REPLY_PREFIX,
  SUBAGENT_RPC_REQUEST_EVENT,
  SubagentRpcUnavailableError,
} = await import("./subagent-rpc-client.ts");

const SESSION_ID = "session-under-test";
const OTHER_SESSION_ID = "someone-elses-session";
const SESSION_FILE = "/Users/me/.pi/agent/sessions/--proj--/2026-11-05T00-00-00-000Z_abc.jsonl";
const ASYNC_DIR = "/Users/me/.pi/agent/sessions/--proj--/parent/run-3/async";

/**
 * 假 bus + 假扩展：不做网络、不做 SDK。`onRequest` 决定这次「扩展」怎么应答，
 * 没配就是**没有桥**（超时）。订阅/退订计数用来断言「事件只订一次、dispose 全退」。
 */
function createFakeExtension() {
  const handlers = new Map();
  const counts = { on: 0, off: 0 };
  const requests = [];
  let onRequest = null;

  const bus = {
    on(channel, handler) {
      counts.on += 1;
      let set = handlers.get(channel);
      if (!set) {
        set = new Set();
        handlers.set(channel, set);
      }
      set.add(handler);
      return () => {
        counts.off += 1;
        set.delete(handler);
      };
    },
    emit(channel, data) {
      if (channel === SUBAGENT_RPC_REQUEST_EVENT) {
        requests.push(data);
        onRequest?.(data);
        return;
      }
      for (const handler of [...(handlers.get(channel) ?? [])]) handler(data);
    },
  };

  const deliver = (channel, data) => bus.emit(channel, data);

  return {
    bus,
    counts,
    requests,
    onRequest(fn) {
      onRequest = fn;
    },
    /** 从此刻起「扩展」回 success 应答。 */
    replyOk(build) {
      onRequest = (request) => {
        deliver(SUBAGENT_RPC_REPLY_PREFIX + request.requestId, {
          version: 1,
          requestId: request.requestId,
          method: request.method,
          success: true,
          data: build(request),
        });
      };
    },
    replyError(code, message) {
      onRequest = (request) => {
        deliver(SUBAGENT_RPC_REPLY_PREFIX + request.requestId, {
          version: 1,
          requestId: request.requestId,
          method: request.method,
          success: false,
          error: { code, message },
        });
      };
    },
    ready(payload) {
      deliver(SUBAGENT_RPC_READY_EVENT, payload);
    },
    emitEvent(channel, payload) {
      deliver(channel, payload);
    },
    listenerCount() {
      let total = 0;
      for (const set of handlers.values()) total += set.size;
      return total;
    },
    channels() {
      return [...handlers.keys()];
    },
  };
}

/** `pingData()` 的形状（照 pi-subagents 0.84.0 实测抄的）。 */
function pingPayload({ sessionId, capabilities, events } = {}) {
  return {
    version: 1,
    methods: ["ping", "status", "manage", "spawn", "steer", "interrupt", "stop", "resume", "cost"],
    capabilities: capabilities ?? {
      status: true,
      statusProjection: { version: 1 },
      fleetStatus: { version: 1 },
      asyncStatusSnapshot: { kind: "pi-subagents.async-status-snapshot", version: 1 },
      asyncSpawn: true,
      steer: true,
      nonRecoveringSteer: true,
      interrupt: true,
      stop: true,
      resume: true,
      processTerminalProof: { version: 1 },
      cost: { version: 1 },
    },
    events: events ?? {
      ready: SUBAGENT_RPC_READY_EVENT,
      request: SUBAGENT_RPC_REQUEST_EVENT,
      replyPrefix: SUBAGENT_RPC_REPLY_PREFIX,
      asyncComplete: "subagent:async-complete",
      asyncStarted: "subagent:async-started",
      childStatus: "subagent:child-status",
      processTerminal: "subagent:process-terminal",
      jobsChanged: "subagent:jobs-changed",
    },
    session: sessionId === undefined ? {} : { cwd: "/proj", sessionId, sessionFile: SESSION_FILE },
  };
}

function createBox(extension, emitted = []) {
  return createSubagentControlBox({
    bus: extension.bus,
    sessionId: SESSION_ID,
    emit: (event) => emitted.push(event),
  });
}

// ── 能力探测 ─────────────────────────────────────────────────────────────────

test("capabilities come from a ping when no ready event arrived (and are cached)", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({ sessionId: SESSION_ID }));
  const box = createBox(extension);

  const first = await box.capabilities();
  assert.equal(first.available, true);
  assert.equal(first.source, "ping");
  assert.equal(first.reason, undefined);
  assert.deepEqual(first.actions, ["status", "steer", "interrupt", "stop", "cost"]);
  assert.deepEqual(first.events, { jobsChanged: true, childStatus: true, asyncComplete: true });

  const second = await box.capabilities();
  assert.deepEqual(second, first);
  assert.equal(extension.requests.length, 1, "capabilities are cached, not re-pinged");
  assert.equal(extension.requests[0].method, "ping");
  assert.deepEqual(extension.requests[0].params, {});
  assert.equal(extension.requests[0].version, 1);
  box.dispose("test-done");
});

test("a ready event answers capabilities without a ping (source: ready)", async () => {
  const extension = createFakeExtension();
  const box = createBox(extension);
  // 没有 replyOk：一个 ping 都不会被应答。如果 box 去 ping，它会 1.5 s 后判不可用。
  // `ready` 在 box 订阅之后才到 —— 这也是真实顺序（订阅先于 session_start）。
  extension.ready(pingPayload({ sessionId: SESSION_ID }));

  const capabilities = await box.capabilities();
  assert.equal(capabilities.available, true);
  assert.equal(capabilities.source, "ready");
  assert.equal(extension.requests.length, 0, "ready must short-circuit the ping");
  box.dispose("test-done");
});

test("a ready event upgrades an earlier ping-only answer (session identity)", async () => {
  const extension = createFakeExtension();
  // 会话还没起来时 ping 的 session 是 {}（实测形态）
  extension.replyOk(() => pingPayload());
  const box = createBox(extension);
  const fromPing = await box.capabilities();
  assert.equal(fromPing.source, "ping");

  extension.ready(pingPayload({ sessionId: SESSION_ID }));
  const upgraded = await box.capabilities();
  assert.equal(upgraded.source, "ready");
  assert.equal(upgraded.available, true);
  box.dispose("test-done");
});

test("a bridge answering for another session is stale-context, not available", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({ sessionId: OTHER_SESSION_ID }));
  const box = createBox(extension);

  const capabilities = await box.capabilities();
  assert.equal(capabilities.available, false);
  assert.equal(capabilities.reason, "stale-context");
  assert.deepEqual(capabilities.actions, []);
  assert.deepEqual(capabilities.events, {
    jobsChanged: false, childStatus: false, asyncComplete: false,
  });
  box.dispose("test-done");
});

test("no bridge at all (ping times out) is not-installed, and the client is not left pending", async () => {
  const extension = createFakeExtension();
  const box = createBox(extension);
  const startedAt = Date.now();
  const capabilities = await box.capabilities();
  const elapsed = Date.now() - startedAt;
  assert.equal(capabilities.available, false);
  assert.equal(capabilities.reason, "not-installed");
  assert.equal(capabilities.source, "absent");
  assert.equal(extension.requests.length, 1);
  assert.ok(elapsed >= SUBAGENT_CONTROL_TIMEOUTS.ping - 50, `waited ${elapsed}ms for the ping budget`);
  assert.ok(elapsed < SUBAGENT_CONTROL_TIMEOUTS.ping + 2_000, `did not hang: ${elapsed}ms`);
  box.dispose("test-done");
});

test("a malformed ready payload never poisons the capability cache", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({ sessionId: SESSION_ID }));
  const box = createBox(extension);
  // 版本不对 / 没有 capabilities：丢弃，然后照常 ping
  extension.ready({ version: 2, methods: ["ping"] });
  extension.ready({ version: 1, session: { sessionId: OTHER_SESSION_ID } });
  const capabilities = await box.capabilities();
  assert.equal(capabilities.available, true);
  assert.equal(capabilities.source, "ping");
  box.dispose("test-done");
});

test("peekCapabilities never triggers RPC and reports the absent snapshot before probing", () => {
  const extension = createFakeExtension();
  const box = createBox(extension);
  const peeked = box.peekCapabilities();
  assert.deepEqual(peeked, ABSENT_SUBAGENT_CAPABILITIES);
  assert.equal(peeked.available, false);
  assert.equal(peeked.source, "absent");
  assert.deepEqual(peeked.actions, []);
  assert.equal(extension.requests.length, 0);
  box.dispose("test-done");
});

test("only advertised event names are subscribed, and a projected payload is emitted", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({
    sessionId: SESSION_ID,
    // childStatus 没广告 → 绝不订阅它
    events: { jobsChanged: "subagent:jobs-changed", asyncComplete: "subagent:async-complete" },
  }));
  const emitted = [];
  const box = createBox(extension, emitted);
  await box.capabilities();
  const subscribedEvents = extension.channels()
    .filter((channel) => channel.startsWith("subagent:"))
    .sort();
  assert.deepEqual(subscribedEvents, ["subagent:async-complete", "subagent:jobs-changed"]);
  assert.equal(extension.channels().includes("subagent:child-status"), false);

  extension.emitEvent("subagent:jobs-changed", { version: 1 });
  extension.emitEvent("subagent:child-status", { runId: "r1", asyncDir: ASYNC_DIR });
  assert.equal(emitted.length, 1, "unadvertised channel must not be forwarded");
  assert.deepEqual(emitted[0], { type: "subagent_control_event", event: "jobsChanged" });

  // 再探测一次不能重复订阅（否则一次事件变两条 SSE）
  await box.capabilities();
  const onBefore = extension.counts.on;
  await box.capabilities();
  assert.equal(extension.counts.on, onBefore);
  box.dispose("test-done");
});

test("child-status is forwarded without its asyncDir path", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({ sessionId: SESSION_ID }));
  const emitted = [];
  const box = createBox(extension, emitted);
  await box.capabilities();
  extension.emitEvent("subagent:child-status", {
    runId: "async-1",
    childId: "c0",
    status: "stopping",
    stepIndex: 0,
    asyncDir: ASYNC_DIR,
  });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].event, "childStatus");
  assert.equal(emitted[0].runId, "async-1");
  assert.equal(emitted[0].childId, "c0");
  assert.doesNotMatch(JSON.stringify(emitted), /\/Users\//);
  box.dispose("test-done");
});

// ── 方法：参数与投影 ─────────────────────────────────────────────────────────

test("status projects the reply and omits undefined targets from the params", async () => {
  const extension = createFakeExtension();
  extension.replyOk((request) => {
    if (request.method === "ping") return pingPayload({ sessionId: SESSION_ID });
    return {
      text: `child running in ${ASYNC_DIR}`,
      details: { mode: "single", runId: "r1", asyncDir: ASYNC_DIR, results: [{ index: 0, agent: "reviewer" }] },
    };
  });
  const box = createBox(extension);

  const untargeted = await box.status();
  assert.equal(untargeted.snapshot.runId, "r1");
  assert.equal(untargeted.snapshot.asyncDir, undefined);
  assert.equal(untargeted.text, "child running in <path>");
  const statusRequest = extension.requests.find((request) => request.method === "status");
  assert.deepEqual(statusRequest.params, {}, "no `index: null` / `id: undefined` leaks through");

  await box.status({ id: "async-1", index: 2 });
  const targeted = extension.requests.filter((request) => request.method === "status")[1];
  assert.deepEqual(targeted.params, { id: "async-1", index: 2 });
  box.dispose("test-done");
});

test("steer / interrupt / stop / cost send only the documented params", async () => {
  const extension = createFakeExtension();
  extension.replyOk((request) => {
    if (request.method === "ping") return pingPayload({ sessionId: SESSION_ID });
    if (request.method === "steer") {
      return { text: "ok", details: { runId: "r1", steering: { deliveryStatus: "queued" } } };
    }
    if (request.method === "interrupt") return { text: "ok", details: { runId: "r1" } };
    if (request.method === "stop") {
      return { runId: "r1", asyncDir: ASYNC_DIR, previousState: "running", state: "stopping" };
    }
    if (request.method === "cost") {
      return {
        version: 1,
        parent: { input: 1, output: 2 },
        children: [{ label: "reviewer", usage: { cost: 0.25 }, sessionFile: SESSION_FILE }],
        childTotal: {},
        total: {},
        unresolvedAsyncChildren: 0,
      };
    }
    return {};
  });
  const box = createBox(extension);

  assert.deepEqual(await box.steer({ id: "r1", message: "narrow the scope", mode: "auto" }), {
    ok: true, runId: "r1", deliveryStatus: "queued",
  });
  assert.deepEqual(await box.interrupt({ id: "r1" }), { ok: true, runId: "r1" });
  assert.deepEqual(await box.stop({ id: "r1", childId: "c0" }), {
    ok: true, runId: "r1", state: "stopping",
  });
  const cost = await box.cost();
  assert.equal(cost.children[0].sessionFile, undefined);
  assert.equal(cost.children[0].usage.cost, 0.25);

  const params = Object.fromEntries(extension.requests.map((request) => [request.method, request.params]));
  assert.deepEqual(params.steer, { id: "r1", message: "narrow the scope", mode: "auto" });
  assert.deepEqual(params.interrupt, { id: "r1" });
  assert.deepEqual(params.stop, { id: "r1", childId: "c0" });
  assert.deepEqual(params.cost, {});
  box.dispose("test-done");
});

test("dispose fails an in-flight control call immediately (no 15 s wait)", async () => {
  const extension = createFakeExtension();
  extension.replyOk((request) => (request.method === "ping" ? pingPayload({ sessionId: SESSION_ID }) : {}));
  const box = createBox(extension);
  await box.capabilities();
  // 从此刻起**不**应答：一次 steer 会挂满 15 s 预算
  extension.onRequest(null);
  const startedAt = Date.now();
  const pending = box.steer({ id: "r1", message: "go" });
  box.dispose("wrapper-destroyed");
  await assert.rejects(pending, (error) => {
    assert.ok(error instanceof SubagentRpcUnavailableError, String(error));
    assert.match(error.reason, /wrapper-destroyed/);
    return true;
  });
  assert.ok(Date.now() - startedAt < 1_000, "in-flight call must not wait for its budget");
});

test("after dispose every capability answer is unavailable and no listener survives", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({ sessionId: SESSION_ID }));
  const box = createBox(extension);
  assert.equal((await box.capabilities()).available, true);
  assert.ok(extension.listenerCount() > 0);

  box.dispose("wrapper-destroyed");
  assert.equal(box.isDisposed(), true);
  assert.equal(extension.listenerCount(), 0, "every subscription is released");
  assert.equal(extension.counts.off, extension.counts.on);

  const afterDispose = await box.capabilities();
  assert.equal(afterDispose.available, false);
  assert.equal(afterDispose.source, "absent");
  assert.deepEqual(box.peekCapabilities().actions, []);

  await assert.rejects(box.status(), (error) => error instanceof SubagentRpcUnavailableError);
  await assert.rejects(box.steer({ id: "r1", message: "x" }), (error) => error instanceof SubagentRpcUnavailableError);
  await assert.rejects(box.stop({ id: "r1" }), (error) => error instanceof SubagentRpcUnavailableError);
  await assert.rejects(box.cost(), (error) => error instanceof SubagentRpcUnavailableError);
  // dispose 幂等
  box.dispose("again");
  assert.equal(extension.counts.off, extension.counts.on);
});

// ── 能力上限搭在能力应答上（§23 第 1 条后半的服务端一半）────────────────────
//
// 面板本来就会因为打开抽屉发一次 `subagent_capabilities`，所以把上限快照挂在这里
// 是零额外请求。三条纪律：投影（闭集 / 计数 / 无路径）、读快照抛错不能弄坏应答、
// 没接线时**没有** `ceiling` 键（而不是 `{mode:"off"}` —— 那会把“没这功能”说成
// “上限关着”）。

test("the capability answer carries the ceiling snapshot, projected", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({ sessionId: SESSION_ID }));
  let snapshot = {
    mode: "enforce",
    status: "not-synced",
    allowedTools: 0,
    applied: false,
    version: "0.84.0",
    reason: undefined,
    sessionFile: SESSION_FILE,
  };
  const box = createSubagentControlBox({
    bus: extension.bus,
    sessionId: SESSION_ID,
    emit: () => {},
    ceiling: () => snapshot,
  });

  const first = await box.capabilities();
  assert.equal(first.available, true);
  assert.deepEqual(first.ceiling, {
    mode: "enforce",
    status: "not-synced",
    allowedTools: 0,
    denyExtensions: false,
  });

  // The snapshot moves with the box (a `set_tools` re-sync is a new count) — the
  // reply is re-read every time, never memoized alongside the capability cache.
  snapshot = { mode: "enforce", status: "registered", allowedTools: 19, applied: true };
  assert.deepEqual((await box.capabilities()).ceiling, {
    mode: "enforce",
    status: "registered",
    allowedTools: 19,
    denyExtensions: false,
  });
  // `get_state`'s path uses `peekCapabilities()` (no RPC) and gets the same field.
  assert.deepEqual(box.peekCapabilities().ceiling, {
    mode: "enforce",
    status: "registered",
    allowedTools: 19,
    denyExtensions: false,
  });
});

test("a ceiling reader that throws degrades to null instead of breaking the reply", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({ sessionId: SESSION_ID }));
  const box = createSubagentControlBox({
    bus: extension.bus,
    sessionId: SESSION_ID,
    emit: () => {},
    ceiling: () => {
      throw new Error("snapshot exploded");
    },
  });
  const capabilities = await box.capabilities();
  assert.equal(capabilities.available, true, "a status reader must not be the thing that breaks a poll");
  assert.equal(capabilities.ceiling, null);
});

test("a malformed ceiling snapshot is dropped, and no reader means no ceiling field", async () => {
  const extension = createFakeExtension();
  extension.replyOk(() => pingPayload({ sessionId: SESSION_ID }));
  const box = createSubagentControlBox({
    bus: extension.bus,
    sessionId: SESSION_ID,
    emit: () => {},
    ceiling: () => ({ mode: "enforced", status: "registered", allowedTools: 3 }),
  });
  assert.equal((await box.capabilities()).ceiling, null);

  // Not wired: the field is absent, so the client renders no hint at all (the
  // pre-ceiling experience, byte for byte).
  const unwired = createBox(extension);
  assert.equal("ceiling" in (await unwired.capabilities()), false);
  assert.equal("ceiling" in unwired.peekCapabilities(), false);
});
