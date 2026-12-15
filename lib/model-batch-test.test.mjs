import assert from "node:assert/strict";
import test from "node:test";

const { createBatchQueue } = await import("./model-batch-test.ts");

// 一个可控的 run：记录调用、返回手动 resolve 的 promise，便于断言「同时在飞数」。
function controllable() {
  const calls = [];
  const pending = new Map();
  const run = (id, signal) => {
    calls.push({ id, signal });
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      signal.addEventListener("abort", () => {
        // 真实 fetch 会 reject；这里模拟，让队列的 abort 路径被走到。
        reject(new Error("aborted"));
      });
    });
  };
  return {
    run,
    calls,
    resolve(id, verdict) {
      const p = pending.get(id);
      if (p) { pending.delete(id); p.resolve(verdict); }
    },
    inFlightCount: () => pending.size,
  };
}

const pass = { phase: "pass", latencyMs: 10, status: 200 };
const fail = { phase: "fail", message: "boom", code: "auth" };

// 让出微任务队列，使 .then(settle) 得以执行。
const tick = () => new Promise((r) => setImmediate(r));

test("concurrency is capped at 2 (never Promise.all)", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 2, run: c.run });
  q.start(["a", "b", "c", "d", "e"]);
  await tick();
  assert.equal(c.inFlightCount(), 2, "at most 2 in flight");
  assert.equal(c.calls.length, 2);
  c.resolve("a", pass);
  await tick();
  assert.equal(c.inFlightCount(), 2, "a settled, c started, still 2");
  assert.equal(c.calls.length, 3);
  assert.deepEqual(c.calls.map((x) => x.id), ["a", "b", "c"]);
});

test("concurrency defaults to 2 and floors at 1", async () => {
  const c = controllable();
  const q = createBatchQueue({ run: c.run });
  q.start(["a", "b", "c"]);
  await tick();
  assert.equal(c.inFlightCount(), 2);
  const c1 = controllable();
  const q1 = createBatchQueue({ concurrency: 0, run: c1.run });
  q1.start(["a", "b"]);
  await tick();
  assert.equal(c1.inFlightCount(), 1, "concurrency 0 floors at 1, never unbounded");
});

test("all pass: every id settles pass and queue drains", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 2, run: c.run });
  q.start(["a", "b", "c"]);
  await tick();
  c.resolve("a", pass); await tick();
  c.resolve("b", pass); await tick();
  c.resolve("c", pass); await tick();
  const s = q.states();
  assert.equal(s.a.phase, "pass");
  assert.equal(s.b.phase, "pass");
  assert.equal(s.c.phase, "pass");
  assert.equal(q.isRunning(), false);
});

test("mixed results are recorded per id", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 3, run: c.run });
  q.start(["a", "b"]);
  await tick();
  c.resolve("a", pass);
  c.resolve("b", fail);
  await tick();
  assert.equal(q.states().a.phase, "pass");
  assert.equal(q.states().b.phase, "fail");
  assert.equal(q.states().b.code, "auth");
});

test("empty list is a no-op", async () => {
  const c = controllable();
  const q = createBatchQueue({ run: c.run });
  q.start([]);
  await tick();
  assert.equal(c.calls.length, 0);
  assert.equal(q.isRunning(), false);
});

test("repeated start() while running is idempotent (no duplicate requests)", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 2, run: c.run });
  q.start(["a", "b", "c"]);
  await tick();
  q.start(["a", "b", "c"]); // 运行中再 start
  q.start(["a", "b", "c"]);
  await tick();
  assert.equal(c.calls.length, 2, "still only the first batch started");
});

test("abort: in-flight signals fire, no new starts, late results discarded", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 2, run: c.run });
  q.start(["a", "b", "c"]);
  await tick();
  assert.equal(c.calls.length, 2);
  q.abort();
  await tick();
  assert.equal(c.calls[0].signal.aborted, true);
  assert.equal(c.calls[1].signal.aborted, true);
  assert.equal(q.states().a.phase, "aborted");
  assert.equal(q.states().b.phase, "aborted");
  assert.equal(q.states().c.phase, "aborted", "queued c never started, marked aborted");
  assert.equal(c.calls.length, 2, "no new run after abort");
  // 迟到的 resolve 不得复活状态。
  c.resolve("a", pass);
  await tick();
  assert.equal(q.states().a.phase, "aborted", "late result discarded");
  assert.equal(q.isRunning(), false);
});

test("start after abort works again (fresh generation)", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 2, run: c.run });
  q.start(["a"]);
  await tick();
  q.abort();
  await tick();
  q.start(["a"]);
  await tick();
  assert.equal(c.calls.length, 2, "a restarted after abort");
  c.resolve("a", pass);
  await tick();
  assert.equal(q.states().a.phase, "pass");
});

test("retestFailed only retests fail/pending/aborted, never pass", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 3, run: c.run });
  q.start(["a", "b", "c"]);
  await tick();
  c.resolve("a", pass);
  c.resolve("b", fail);
  c.resolve("c", pass);
  await tick();
  q.retestFailed();
  await tick();
  assert.deepEqual(c.calls.map((x) => x.id), ["a", "b", "c", "b"], "only b retested");
  assert.equal(q.states().a.phase, "pass", "a untouched");
  c.resolve("b", pass);
  await tick();
  assert.equal(q.states().b.phase, "pass");
});

test("start with keepPass preserves pass on re-entry (no re-billing)", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 3, run: c.run });
  q.start(["a", "b"]);
  await tick();
  c.resolve("a", pass);
  c.resolve("b", fail);
  await tick();
  // 模拟退回上一步再前进：keepPass 只重测非 pass。
  q.start(["a", "b"], { keepPass: true });
  await tick();
  assert.deepEqual(c.calls.map((x) => x.id), ["a", "b", "b"], "a (pass) not re-run");
  assert.equal(q.states().a.phase, "pass");
  c.resolve("b", pass);
  await tick();
  assert.equal(q.states().b.phase, "pass");
});

test("start without keepPass re-runs everything (重新校验)", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 3, run: c.run });
  q.start(["a", "b"]);
  await tick();
  c.resolve("a", pass);
  c.resolve("b", pass);
  await tick();
  q.start(["a", "b"]); // 无 keepPass = 全量重测
  await tick();
  assert.equal(c.calls.length, 4, "both re-run");
});

test("remove drops a queued id and frees a slot", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 1, run: c.run });
  q.start(["a", "b", "c"]);
  await tick();
  assert.deepEqual(c.calls.map((x) => x.id), ["a"]);
  q.remove("b"); // b 还在排队
  assert.equal(q.states().b, undefined);
  c.resolve("a", pass);
  await tick();
  assert.deepEqual(c.calls.map((x) => x.id), ["a", "c"], "b skipped, c started");
});

test("remove aborts an in-flight id and discards its late result", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 2, run: c.run });
  q.start(["a", "b"]);
  await tick();
  q.remove("a");
  await tick();
  assert.equal(c.calls[0].signal.aborted, true);
  assert.equal(q.states().a, undefined);
  c.resolve("a", pass); // 迟到
  await tick();
  assert.equal(q.states().a, undefined, "removed id never resurrected");
});

test("reset clears all state and aborts in-flight", async () => {
  const c = controllable();
  const q = createBatchQueue({ concurrency: 2, run: c.run });
  q.start(["a", "b"]);
  await tick();
  q.reset();
  await tick();
  assert.deepEqual(q.states(), {});
  assert.equal(c.calls[0].signal.aborted, true);
  assert.equal(q.isRunning(), false);
});

test("a throwing run settles as fail, never crashes the queue", async () => {
  const q = createBatchQueue({
    concurrency: 1,
    run: async () => { throw new Error("network down"); },
  });
  q.start(["a"]);
  await tick();
  assert.equal(q.states().a.phase, "fail");
  assert.equal(q.isRunning(), false);
});

test("onChange fires with a snapshot copy", async () => {
  const c = controllable();
  const seen = [];
  const q = createBatchQueue({ concurrency: 1, run: c.run, onChange: (s) => seen.push(s) });
  q.start(["a"]);
  await tick();
  c.resolve("a", pass);
  await tick();
  assert.ok(seen.length >= 2, "onChange fired for start and settle");
  assert.equal(seen[seen.length - 1].a.phase, "pass");
  // 快照是拷贝：改它不影响队列内部。
  seen[seen.length - 1].a = { phase: "fail", message: "tampered" };
  assert.equal(q.states().a.phase, "pass");
});
