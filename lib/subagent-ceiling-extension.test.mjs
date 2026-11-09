import assert from "node:assert/strict";
import test from "node:test";

const { createSubagentCeilingBox, registerSubagentCeilingExtension, subagentCeilingSnapshot } = await import(
  "./subagent-ceiling-extension.ts"
);
const { buildSubagentAuditEntry, subagentPolicyFromCeiling } = await import("./subagent-audit.ts");

/**
 * 能力上限盒子的**生命周期**（审计 R8-F1）。
 *
 * 这一轮之前只有纯函数测试：`get_state` 的 shape、事件名、`dispose → 重新 sync` 的行为
 * 全都没有人看着，于是"reload 之后 ceiling 永不重新注册、而 `get_state` 与审计行继续
 * 说 `enforced`" 这条能在 7 个变异全绿的情况下存活。这里钉三件事：
 *
 * 1. `dispose()` **不是终态**：pi 的 `reload()` 就是 shutdown + 同一个 box 的
 *    session_start，所以事件序列跑一遍之后必须重新注册；
 * 2. `snapshot()` / `subagentCeilingSnapshot()` / 审计 `policy` 只在**handle 存在**时
 *    才说 `enforced`，否则是闭集里的 `not-synced`；
 * 3. 反向：`dispose()` 时**正在 await 模块加载**的那次 sync 不许注册（epoch 守卫）。
 */

function packageStatus(overrides = {}) {
  return {
    installed: true,
    configured: true,
    ready: true,
    packageName: "pi-subagents",
    packagePath: "/nonexistent/pi-subagents",
    version: "0.84.1",
    installCommand: "pi install npm:pi-subagents",
    ...overrides,
  };
}

/** `pi.on` 只被记录：扩展被调用的**全部**方式就是这些 handler。 */
function fakePi() {
  const handlers = new Map();
  return {
    handlers,
    on(event, handler) {
      handlers.set(event, handler);
    },
  };
}

const CTX = { sessionManager: { getSessionId: () => "session-1" } };

function createHarness({ mode = "enforce", tools = ["read", "bash"], loadModule, resolveProjectTrusted } = {}) {
  const registrations = [];
  const handles = [];
  const box = createSubagentCeilingBox({
    getActiveToolNames: () => tools,
    ...(resolveProjectTrusted ? { resolveProjectTrusted } : {}),
    deps: {
      mode,
      status: () => packageStatus(),
      warn: () => {},
      loadModule:
        loadModule ??
        (async () => ({
          registerSubagentCapabilityCeiling: (options) => {
            const handle = {
              options,
              updated: [],
              disposed: false,
              update(next) {
                handle.updated.push(next);
              },
              dispose() {
                handle.disposed = true;
              },
            };
            handles.push(handle);
            registrations.push(options);
            return handle;
          },
        })),
    },
  });
  const pi = fakePi();
  registerSubagentCeilingExtension(box)(pi);
  const fire = async (event, payload = {}) => {
    const handler = pi.handlers.get(event);
    assert.ok(handler, `扩展没有订阅 ${event}（接线被删了？）`);
    await handler(payload, CTX);
  };
  return { box, pi, registrations, handles, fire };
}

test("session_start 注册一次，session_shutdown 释放，reload 之后重新注册（R8-F1）", async () => {
  const { box, registrations, handles, fire } = createHarness();

  await fire("session_start");
  assert.equal(registrations.length, 1, "第一次 session_start 必须注册");
  assert.equal(subagentCeilingSnapshot(box).applied, true);

  fire("session_shutdown");
  assert.equal(handles[0].disposed, true, "shutdown 必须释放 handle");
  const afterShutdown = subagentCeilingSnapshot(box);
  assert.equal(afterShutdown.applied, false);
  // 关键的一句：运行时对象还在、还写着 `registered`，但没有任何注册生效。
  assert.equal(afterShutdown.status, "not-synced");
  assert.notEqual(afterShutdown.status, "registered");

  // pi 的 reload(): 同一个 box，新的 runner，再发一次 session_start。
  await fire("session_start", { type: "session_start", reason: "reload" });
  assert.equal(registrations.length, 2, "reload 之后必须重新注册（旧实现这里是 1）");
  assert.deepEqual(registrations[1].ceiling.allowedTools, ["bash", "read"]);
  const afterReload = subagentCeilingSnapshot(box);
  assert.equal(afterReload.applied, true);
  assert.equal(afterReload.status, "registered");
  assert.equal(afterReload.allowedTools, 2);
});

test("before_agent_start 也跟着重新接上（第二个注册点同样不是空转）", async () => {
  const { box, registrations, fire } = createHarness();
  await fire("session_start");
  fire("session_shutdown");
  await fire("before_agent_start", { type: "before_agent_start" });
  assert.equal(registrations.length, 2);
  assert.equal(subagentCeilingSnapshot(box).applied, true);
});

test("dispose() 是幂等的，并且不会把之后的一次 sync 变成空转", async () => {
  const { box, registrations, fire } = createHarness();
  await fire("session_start");
  box.dispose();
  box.dispose();
  await box.sync();
  assert.equal(registrations.length, 2);
});

test("enforce 但没注册上：快照是 not-synced，审计行绝不说 enforced（R8-F1）", async () => {
  const { box, fire } = createHarness();
  // 1) 一次都没 sync（enforce 模式的初始状态）。
  const beforeSync = subagentCeilingSnapshot(box);
  assert.equal(beforeSync.status, "not-synced");
  assert.equal(beforeSync.applied, false);

  // 2) 注册过，然后 session_shutdown 放掉了 handle —— 审计读者最关心的那一刻。
  await fire("session_start");
  fire("session_shutdown");
  const view = box.snapshot();
  assert.equal(view.status, "registered", "运行时对象仍然说 registered（这正是谎言的来源）");
  assert.equal(view.applied, false);

  assert.equal(subagentPolicyFromCeiling(view), "not-synced");
  const entry = buildSubagentAuditEntry({
    sessionId: "session-1",
    toolCallId: "call_1",
    args: { agent: "scout", task: "x" },
    ceiling: view,
    now: new Date(0),
  });
  assert.equal(entry.policy, "not-synced");
  assert.notEqual(entry.policy, "enforced");
  // 这就是那个必须不可能出现的组合：一句"已强制"配上"允许集合是空"。dispose() 顺手
  // 清掉了 `applied`，所以这一行报的是"不知道 / 没生效"，而不是"已强制、什么都不许"。
  assert.equal(JSON.stringify({ policy: entry.policy, n: entry.allowedTools.length }), '{"policy":"not-synced","n":0}');

  // `get_state` 走的是同一个盒子，所以它也跟着说 not-synced。
  assert.equal(subagentCeilingSnapshot(box).status, "not-synced");
});

test("dispose() 时正在 await 加载的那次 sync 不会注册（epoch 守卫）", async () => {
  let releaseLoader;
  const gate = new Promise((resolve) => {
    releaseLoader = resolve;
  });
  const registrations = [];
  const { box } = createHarness({
    loadModule: async () => {
      await gate;
      return {
        registerSubagentCapabilityCeiling: (options) => {
          registrations.push(options);
          return { update: () => {}, dispose: () => {} };
        },
      };
    },
  });
  box.attachSessionId("session-1");
  const pending = box.sync();
  box.dispose();
  releaseLoader();
  await pending;
  assert.deepEqual(registrations, [], "shutdown 之后到来的 handle 会活过它的 runner");

  // 而下一次 sync（真实的 session_start）仍然能注册。
  await box.sync();
  assert.equal(registrations.length, 1);
});

test("off 模式不注册、也不解析运行时", async () => {
  const { box, registrations, fire } = createHarness({ mode: "off" });
  await fire("session_start");
  await fire("before_agent_start");
  assert.deepEqual(registrations, []);
  assert.equal(subagentCeilingSnapshot(box).status, "off");
});

/* ------------------------------------------------------------------------- *
 * 项目信任 → `denyExtensions`（§23 第 2 条）
 * ------------------------------------------------------------------------- *
 *
 * `denyExtensions: true` 是 pi-subagents 那一侧唯一能砍掉 **扩展与 `mcp:` 选择器**
 * 的字段（`allowedTools` 管不到扩展）。它由项目信任喂：项目没被信任时，父会话用
 * `ProjectTrustStore` 把项目本地资源压住，子会话当然也不能把它们跑起来。
 *
 * 这一组钉的是**失败方向**：读不到信任 = 未信任（`denyExtensions: true`）且原因可见，
 * 绝不默默当成“已信任”。dry-run 下注册仍然为 0，所以行为不变，只是能看出来。
 */

test("信任的项目：注册上去的 ceiling 带 denyExtensions:false", async () => {
  const { box, registrations, fire } = createHarness({ resolveProjectTrusted: () => true });
  await fire("session_start");
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].ceiling.denyExtensions, false);
  assert.equal(subagentCeilingSnapshot(box).denyExtensions, false);
});

test("未信任的项目：denyExtensions:true 真的进了注册项与快照", async () => {
  const { box, registrations, fire } = createHarness({ resolveProjectTrusted: () => false });
  await fire("session_start");
  assert.equal(registrations[0].ceiling.denyExtensions, true);
  const snapshot = subagentCeilingSnapshot(box);
  assert.equal(snapshot.denyExtensions, true);
  // 未信任是正常读数，不是错误：没有 reason。
  assert.equal(snapshot.reason, undefined);
});

test("信任读取抛错 → 视为未信任 + reason:trust-unreadable（路径/消息不外泄）", async () => {
  const { box, registrations, fire } = createHarness({
    resolveProjectTrusted: () => {
      throw new Error("EACCES: /Users/someone/.pi/agent/project-trust.json");
    },
  });
  await fire("session_start");
  assert.equal(registrations[0].ceiling.denyExtensions, true, "读不到信任必须 fail-closed");
  const snapshot = subagentCeilingSnapshot(box);
  assert.equal(snapshot.denyExtensions, true);
  assert.equal(snapshot.reason, "trust-unreadable", "闭集短码，不是错误消息");
  assert.equal(JSON.stringify(snapshot).includes("Users"), false);
  // `policy` 只看 mode/status/applied —— 信任失败不是“上限没生效”的一种。
  assert.equal(snapshot.status, "registered");
});

test("没接信任读取器的盒子也是 fail-closed（denyExtensions:true）", async () => {
  const { box, registrations, fire } = createHarness();
  await fire("session_start");
  assert.equal(registrations[0].ceiling.denyExtensions, true);
  assert.equal(subagentCeilingSnapshot(box).denyExtensions, true);
});

test("信任只在**建盒子时**读一次：之后 reader 改口不影响已声明的 ceiling", async () => {
  let trusted = false;
  let reads = 0;
  const { box, registrations, fire } = createHarness({
    resolveProjectTrusted: () => {
      reads += 1;
      return trusted;
    },
  });
  assert.equal(reads, 1, "建盒子时读一次");
  await fire("session_start");
  trusted = true;
  await fire("before_agent_start");
  assert.equal(reads, 1, "每回合都读会把一次 fs 访问加进 before_agent_start");
  // 同一个盒子期间 ceiling 不变（信任变化会销毁 idle wrapper，下一个盒子再读）。
  assert.equal(registrations.length, 1, "denyExtensions 变了才算变化；这里没变，不重新注册");
  assert.equal(subagentCeilingSnapshot(box).denyExtensions, true);
});

test("dry-run 下信任只体现在快照/日志里：0 次注册", async () => {
  const { box, registrations, fire } = createHarness({
    mode: "dry-run",
    resolveProjectTrusted: () => false,
  });
  await fire("session_start");
  assert.deepEqual(registrations, [], "dry-run 绝不注册（这一条落地后行为不变）");
  assert.equal(subagentCeilingSnapshot(box).denyExtensions, true);
});
