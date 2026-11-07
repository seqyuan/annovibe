import assert from "node:assert/strict";
import test from "node:test";

const {
  createSubagentBus,
  subagentResourceLoaderOptions,
} = await import("./subagent-integration.ts");

test("① subagentResourceLoaderOptions() 返回的 eventBus 具备 on/emit，且能真收发", () => {
  const options = subagentResourceLoaderOptions();
  assert.equal(typeof options.eventBus, "object");
  assert.equal(typeof options.eventBus.on, "function");
  assert.equal(typeof options.eventBus.emit, "function");

  const seen = [];
  const off = options.eventBus.on("annovibe:test", (data) => seen.push(data));
  options.eventBus.emit("annovibe:test", { n: 1 });
  off();
  options.eventBus.emit("annovibe:test", { n: 2 });
  assert.deepEqual(seen, [{ n: 1 }], "退订后不再收到");
});

test("② 两次无参调用返回同一条总线（进程级默认 bus，挂 globalThis 上防 HMR 分裂）", () => {
  const first = subagentResourceLoaderOptions();
  const second = subagentResourceLoaderOptions();
  assert.equal(first.eventBus, second.eventBus);
  assert.notEqual(first, second, "每次调用返回新的容器对象，只有 bus 是共享的");

  const probe = [];
  first.eventBus.on("annovibe:test:shared", (data) => probe.push(data));
  second.eventBus.emit("annovibe:test:shared", "hello");
  assert.deepEqual(probe, ["hello"]);
});

test("③ 显式传入的 bus 原样返回（P1-2 生产路径：一个 wrapper 一条 bus）", () => {
  const explicit = createSubagentBus();
  const options = subagentResourceLoaderOptions(explicit);
  assert.equal(options.eventBus, explicit);
  assert.notEqual(explicit, subagentResourceLoaderOptions().eventBus, "显式 bus 不能悄悄换成默认 bus");
});

test("④ createSubagentBus() 每次都是新实例", () => {
  const a = createSubagentBus();
  const b = createSubagentBus();
  assert.notEqual(a, b, "复用同一条 bus 会留下无人 invalidate 的旧 bridge → 一个请求两条应答");

  // 两条独立 bus 之间不串：A 上的监听收不到 B 的 emit。
  const heard = [];
  a.on("annovibe:test:isolation", (data) => heard.push(data));
  b.emit("annovibe:test:isolation", "leak");
  a.emit("annovibe:test:isolation", "own");
  assert.deepEqual(heard, ["own"]);
});
