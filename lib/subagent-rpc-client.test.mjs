import assert from "node:assert/strict";
import test from "node:test";

const {
  createSubagentRpcClient,
  SubagentRpcDuplicateRequestIdError,
  SubagentRpcRemoteError,
  SubagentRpcTimeoutError,
  SubagentRpcUnavailableError,
  SUBAGENT_RPC_READY_EVENT,
  SUBAGENT_RPC_REPLY_PREFIX,
  SUBAGENT_RPC_REQUEST_EVENT,
  SUBAGENT_RPC_VERSION,
} = await import("./subagent-rpc-client.ts");

/**
 * 假的 bus：不碰网络、不碰 SDK。记录订阅/退订次数与发出的请求，
 * 并把「扩展应答」变成显式的 `reply(requestId, payload)`。
 */
function createFakeBus() {
  const handlers = new Map();
  const counts = { on: 0, off: 0 };
  const requests = [];
  let replyDeliveries = 0;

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
        return;
      }
      const set = handlers.get(channel);
      if (!set) return;
      replyDeliveries += 1;
      for (const handler of [...set]) handler(data);
    },
  };

  return {
    bus,
    counts,
    requests,
    reply(requestId, payload) {
      bus.emit(SUBAGENT_RPC_REPLY_PREFIX + requestId, payload);
    },
    ok(requestId, data, method) {
      bus.emit(SUBAGENT_RPC_REPLY_PREFIX + requestId, {
        version: 1,
        requestId,
        ...(method ? { method } : {}),
        success: true,
        data,
      });
    },
    fail(requestId, code, message) {
      bus.emit(SUBAGENT_RPC_REPLY_PREFIX + requestId, {
        version: 1,
        requestId,
        success: false,
        error: { code, message },
      });
    },
    listenerCount() {
      let total = 0;
      for (const set of handlers.values()) total += set.size;
      return total;
    },
    get replyDeliveries() {
      return replyDeliveries;
    },
  };
}

/** 让 timeouts / 微任务跑完（超时用例用 20–40ms 的真实定时器）。 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("① 一问一答：request() 在对应 reply channel 上结算出 data", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-1" });

  const promise = client.request("ping", { probe: true });
  assert.equal(fake.requests.length, 1);
  assert.deepEqual(fake.requests[0], {
    version: SUBAGENT_RPC_VERSION,
    requestId: "rid-1",
    method: "ping",
    params: { probe: true },
  });
  assert.equal(fake.listenerCount(), 1, "订阅必须在 emit 之前完成，否则应答会丢");

  fake.ok("rid-1", { methods: ["ping", "status"], session: { cwd: "/tmp/x" } }, "ping");

  assert.deepEqual(await promise, { methods: ["ping", "status"], session: { cwd: "/tmp/x" } });
  assert.equal(fake.listenerCount(), 0, "结算后必须退订");
});

test("② 重复应答只取第一条（同一条 bus 上两个 bridge 时的真实形态）", async () => {
  const fake = createFakeBus();
  const settledValues = [];
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-2" });

  const promise = client.request("status", {}).then((value) => {
    settledValues.push(value);
    return value;
  });

  fake.ok("rid-2", { from: "bridge-A" });
  fake.ok("rid-2", { from: "bridge-B" });
  fake.fail("rid-2", "no_active_session", "Late failure must be dropped");

  assert.deepEqual(await promise, { from: "bridge-A" });
  await delay(10);
  assert.deepEqual(settledValues, [{ from: "bridge-A" }], "第二次应答不能再次结算");
  assert.equal(fake.listenerCount(), 0);
});

test("③ 超时抛 TimeoutError，并带上 method / timeoutMs", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-3" });

  const started = Date.now();
  await assert.rejects(
    client.request("steer", {}, { timeoutMs: 25 }),
    (error) => {
      assert.ok(error instanceof SubagentRpcTimeoutError);
      assert.equal(error.method, "steer");
      assert.equal(error.timeoutMs, 25);
      assert.equal(error.name, "SubagentRpcTimeoutError");
      return true;
    },
  );
  assert.ok(Date.now() - started < 2_000);
  assert.equal(fake.listenerCount(), 0, "超时也必须退订");
});

test("④ version !== 1 的应答是畸形：不结算，最终超时", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-4" });

  const promise = client.request("ping", {}, { timeoutMs: 40 });
  fake.reply("rid-4", {
    version: 2,
    requestId: "rid-4",
    success: true,
    data: { methods: ["from-the-future"] },
  });

  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof SubagentRpcTimeoutError, "v2 应答不能被当成结果");
    assert.equal(error.method, "ping");
    return true;
  });
});

test("④b requestId 不匹配 / 缺 success 的应答同样被忽略", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-4b" });

  const promise = client.request("ping", {}, { timeoutMs: 40 });
  fake.reply("rid-4b", { version: 1, requestId: "someone-else", success: true, data: { nope: 1 } });
  fake.reply("rid-4b", { version: 1, requestId: "rid-4b" });
  fake.reply("rid-4b", null);

  await assert.rejects(promise, (error) => error instanceof SubagentRpcTimeoutError);
});

test("⑤ success:false → 带 code 的 RemoteError", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-5" });

  const promise = client.request("status", {});
  // 真实回包就是这条：没有活跃扩展上下文时 pi-subagents 回 no_active_session。
  fake.fail("rid-5", "no_active_session", "No active extension context for subagent RPC.");

  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof SubagentRpcRemoteError);
    assert.equal(error.code, "no_active_session");
    assert.equal(error.method, "status");
    assert.equal(error.message, "No active extension context for subagent RPC.");
    return true;
  });
  assert.equal(fake.listenerCount(), 0);
});

test("⑤b success:false 但缺 code 的错误包 → 当作畸形，走超时而不是抛半个错误", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-5b" });

  const promise = client.request("status", {}, { timeoutMs: 40 });
  fake.reply("rid-5b", { version: 1, requestId: "rid-5b", success: false, error: {} });

  await assert.rejects(promise, (error) => error instanceof SubagentRpcTimeoutError);
});

test("⑥ dispose() 让 in-flight 立刻 reject，后续请求也立刻失败", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-6" });

  // 预算 5s：如果 dispose 只是「等超时」这里就会挂 5 秒。
  const inflight = client.request("stop", {}, { timeoutMs: 5_000 });
  client.dispose("wrapper destroyed");

  const started = Date.now();
  await assert.rejects(inflight, (error) => {
    assert.ok(error instanceof SubagentRpcUnavailableError);
    assert.equal(error.reason, "wrapper destroyed");
    return true;
  });
  await assert.rejects(
    client.request("ping", {}),
    (error) => error instanceof SubagentRpcUnavailableError && error.reason === "wrapper destroyed",
  );
  assert.ok(Date.now() - started < 1_000, "dispose 后不该有任何等待");
  assert.equal(fake.listenerCount(), 0, "dispose 必须退订 in-flight 的 channel");

  // 幂等：第二次 dispose 不改原因、不抛。
  client.dispose("second call");
  await assert.rejects(
    client.request("ping", {}),
    (error) => error.reason === "wrapper destroyed",
  );
});

test("⑦ 每条请求都退订：订阅数 === 退订数", async () => {
  const fake = createFakeBus();
  let next = 0;
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => `rid-7-${next++}` });

  const first = client.request("ping", {});
  const second = client.request("ping", {});
  fake.ok("rid-7-0", { n: 0 });
  await first;
  await delay(5);
  // 第一条结算后，第二条的订阅必须还在 —— 退订不能误伤别人。
  assert.equal(fake.listenerCount(), 1);
  fake.ok("rid-7-1", { n: 1 });
  await second;

  const failing = client.request("ping", {}, { timeoutMs: 20 });
  await assert.rejects(failing);
  const disposed = client.request("ping", {});
  client.dispose();

  await assert.rejects(disposed);

  assert.equal(fake.counts.on, fake.counts.off, "on/off 必须配平");
  assert.equal(fake.listenerCount(), 0);
});

test("⑧ 默认 makeRequestId 每条请求都不同（channel 不串线）", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus });

  const first = client.request("ping", {});
  const second = client.request("ping", {});
  const [a, b] = fake.requests;
  assert.equal(fake.requests.length, 2);
  assert.notEqual(a.requestId, b.requestId);
  assert.match(a.requestId, /^[0-9a-f-]{36}$/i, "默认用 randomUUID()");

  fake.ok(a.requestId, { which: "first" });
  fake.ok(b.requestId, { which: "second" });
  assert.deepEqual(await first, { which: "first" });
  assert.deepEqual(await second, { which: "second" });
});

test("⑨ bus.emit 抛错 → Unavailable（不留挂到超时的 promise）", async () => {
  const fake = createFakeBus();
  const brokenBus = {
    on: fake.bus.on,
    emit(channel) {
      if (channel === SUBAGENT_RPC_REQUEST_EVENT) throw new Error("bus is closed");
      fake.bus.emit(channel, null);
    },
  };
  const client = createSubagentRpcClient({ bus: brokenBus, makeRequestId: () => "rid-9" });

  await assert.rejects(
    client.request("ping", {}, { timeoutMs: 5_000 }),
    (error) => {
      assert.ok(error instanceof SubagentRpcUnavailableError);
      assert.match(error.reason, /bus is closed/);
      return true;
    },
  );
  assert.equal(fake.listenerCount(), 0);
});

test("⑩ 非法 timeoutMs 回落到默认预算（不会立即超时 / 不会 0ms）", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-10" });

  const promise = client.request("ping", {}, { timeoutMs: -1 });
  fake.ok("rid-10", { ok: true });
  assert.deepEqual(await promise, { ok: true });
});

test("⑪ 同一个 requestId 第二次出现 → 立刻 reject，且不覆盖旧请求的结算", async () => {
  // 0.8.190 的审计（R4-F8）用同一份注入 id 让一条应答结算了两条请求：
  // `pending` 只存 cancel，按 id 查不到东西，于是两个 handler 都挂在同一条
  // reply channel 上，谁先拿到算谁的。生产路径靠 `randomUUID()` 不会撞，但
  // 这道检查是唯一让「不会串线」不依赖 uuid 的东西。
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-11" });

  const first = client.request("status", {});
  const second = client.request("steer", { message: "hi" });

  await assert.rejects(second, (error) => {
    assert.ok(error instanceof SubagentRpcDuplicateRequestIdError);
    assert.equal(error.requestId, "rid-11");
    assert.match(error.message, /requestId 重复/);
    return true;
  });

  // 旧请求仍然自己结算：重复不是「顶掉前一个」。
  assert.equal(fake.listenerCount(), 1, "撞车的那条请求不该留下第二个监听");
  fake.ok("rid-11", { which: "first" });
  assert.deepEqual(await first, { which: "first" });
  await delay(5);
  assert.equal(fake.listenerCount(), 0);
  assert.equal(fake.counts.on, fake.counts.off, "on/off 必须配平");
});

test("⑫ 结算之后同一个 id 可以再用（在飞集合不是历史记录）", async () => {
  const fake = createFakeBus();
  const client = createSubagentRpcClient({ bus: fake.bus, makeRequestId: () => "rid-12" });

  const first = client.request("ping", {});
  fake.ok("rid-12", { n: 1 });
  assert.deepEqual(await first, { n: 1 });

  const second = client.request("ping", {});
  fake.ok("rid-12", { n: 2 });
  assert.deepEqual(await second, { n: 2 });
});

test("常量与 pi-subagents 0.84.0 的线协议一致", async () => {
  assert.equal(SUBAGENT_RPC_VERSION, 1);
  assert.equal(SUBAGENT_RPC_READY_EVENT, "subagents:rpc:v1:ready");
  assert.equal(SUBAGENT_RPC_REQUEST_EVENT, "subagents:rpc:v1:request");
  assert.equal(SUBAGENT_RPC_REPLY_PREFIX, "subagents:rpc:v1:reply:");
});
