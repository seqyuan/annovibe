import assert from "node:assert/strict";
import test from "node:test";

/**
 * 路由层纯逻辑的断言（`docs/plans/2026-11-10-automation-design-v2.md` §8 / §11）。
 *
 * 这一层测的是"路由会怎么判"，不是"HTTP 返回什么"（那是 `scripts/api-smoke.mjs` 的 15w–15z）。
 * 六个 `test()` 覆盖：PATCH body 的四个错误码 / 未知字段忽略 / 合法 patch 落地
 * （`nextRunAt` 重算、`active` 清零连续失败）/ 工具集解析的两条 fail-closed 分支。
 */

const {
  applyTaskPatch,
  automationRouteErrorDescriptor,
  parsePatchBody,
  projectTaskSummaries,
  projectTaskSummary,
} = await import("./automation-routes.ts");
const { resolveTaskToolNames } = await import("./automation-decisions.ts");
const { PRESET_FULL } = await import("./tool-presets.ts");
const { MAX_CONSECUTIVE_FAILURES, MIN_INTERVAL_MINUTES } = await import("./automation-schedule.ts");

const NOW = Date.parse("2026-11-11T02:00:00.000Z");

function makeTask(overrides = {}) {
  return {
    id: "t1",
    name: "每日进展汇总",
    cwd: "/tmp/project",
    prompt: "把昨天的提交与失败用例汇总成三段",
    schedule: { type: "interval", minutes: 60 },
    tools: "read-only",
    state: "active",
    sessionId: null,
    nextRunAt: new Date(NOW + 60_000).toISOString(),
    lastRunAt: null,
    lastStatus: null,
    lastErrorCode: null,
    consecutiveFailures: 0,
    createdAt: new Date(NOW - 24 * 60 * 60 * 1000).toISOString(),
    updatedAt: new Date(NOW - 24 * 60 * 60 * 1000).toISOString(),
    recentRuns: [],
    ...overrides,
  };
}

test("parsePatchBody rejects an interval faster than MIN_INTERVAL_MINUTES with INVALID_SCHEDULE", () => {
  // `MIN_INTERVAL_MINUTES` 在这一层就拦：不是"顺手改成 5 分钟"，而是让一个写错的节奏
  // 显示成"不跑"并让人看见（同 `isValidSchedule()` 的口径）。
  assert.equal(MIN_INTERVAL_MINUTES, 5);
  for (const minutes of [1, 4, 0, -1, 2.5]) {
    const parsed = parsePatchBody({ schedule: { type: "interval", minutes } });
    assert.deepEqual(parsed, { ok: false, code: "INVALID_SCHEDULE" }, `minutes: ${minutes}`);
  }
  // 未知 type / 缺字段 / 越界 daily 同样拒绝。
  assert.equal(parsePatchBody({ schedule: { type: "weekly", day: 1 } }).code, "INVALID_SCHEDULE");
  assert.equal(parsePatchBody({ schedule: { type: "daily", hour: 24, minute: 0 } }).code, "INVALID_SCHEDULE");
  assert.equal(parsePatchBody({ schedule: null }).code, "INVALID_SCHEDULE");
  // 正控：边界值（正好 5 分钟）与合法 daily 通过。
  assert.deepEqual(parsePatchBody({ schedule: { type: "interval", minutes: 5 } }), {
    ok: true,
    patch: { schedule: { type: "interval", minutes: 5 } },
  });
  assert.deepEqual(parsePatchBody({ schedule: { type: "daily", hour: 23, minute: 59 } }), {
    ok: true,
    patch: { schedule: { type: "daily", hour: 23, minute: 59 } },
  });
});

test("parsePatchBody rejects a non-active state and an over-long name", () => {
  // `disabled` 是**自动**进入的（§2.1）：人只能恢复成 active，不能手动停用。
  for (const state of ["running", "disabled", "active ", "", null, 1]) {
    assert.deepEqual(parsePatchBody({ state }), { ok: false, code: "INVALID_STATE" }, `state: ${String(state)}`);
  }
  // 80 字上限按码点计（emoji 算 1 个），全空白等于没名字。
  assert.equal(parsePatchBody({ name: "x".repeat(81) }).code, "INVALID_NAME");
  assert.equal(parsePatchBody({ name: "   " }).code, "INVALID_NAME");
  assert.equal(parsePatchBody({ name: 42 }).code, "INVALID_NAME");
  assert.deepEqual(parsePatchBody({ name: "x".repeat(80) }), { ok: true, patch: { name: "x".repeat(80) } });
  // 带首尾空白：trim 后落地（store 只校验长度，空白名会静默通过）。
  assert.deepEqual(parsePatchBody({ name: "  名字  " }), { ok: true, patch: { name: "名字" } });
});

test("parsePatchBody rejects an unknown tool set with INVALID_TOOLS", () => {
  assert.deepEqual(parsePatchBody({ tools: "everything" }), { ok: false, code: "INVALID_TOOLS" });
  for (const tools of ["", "Full", "read_only", null, ["read"], 1]) {
    assert.equal(parsePatchBody({ tools }).code, "INVALID_TOOLS", `tools: ${JSON.stringify(tools)}`);
  }
  assert.deepEqual(parsePatchBody({ tools: "full" }), { ok: true, patch: { tools: "full" } });
  assert.deepEqual(parsePatchBody({ tools: "read-only" }), { ok: true, patch: { tools: "read-only" } });
});

test("a legal patch comes back verbatim, unknown fields are ignored, and it applies (§8/§2.1)", () => {
  // 未知字段忽略、**不 400**：滚动升级中的旧客户端多带一个字段不该让整次编辑失败。
  assert.deepEqual(parsePatchBody({ foo: 1, state: "paused" }), { ok: true, patch: { state: "paused" } });
  assert.deepEqual(parsePatchBody({ prompt: "想改 prompt" }), { ok: true, patch: {} });
  assert.deepEqual(parsePatchBody(undefined), { ok: true, patch: {} });
  assert.deepEqual(parsePatchBody([]), { ok: true, patch: {} });

  const legal = { state: "paused", name: "新名字", schedule: { type: "interval", minutes: 15 }, tools: "full" };
  assert.deepEqual(parsePatchBody({ ...legal, extra: true }), { ok: true, patch: legal });

  // 落地：改 schedule ⇒ 用 nextSlotAfter() 重算 nextRunAt，锚点是 createdAt（与
  // reconcileTask 同一个口径，否则重启会把它挪到另一条网格上）。
  const task = makeTask({ createdAt: new Date(NOW - 24 * 60 * 60 * 1000).toISOString() });
  const rescheduled = applyTaskPatch(task, { schedule: { type: "interval", minutes: 15 } }, NOW);
  assert.ok(rescheduled);
  assert.deepEqual(rescheduled.schedule, { type: "interval", minutes: 15 });
  // 锚点 = 24h 前、15 分钟网格 ⇒ 严格晚于 now 的那一槽：now + 15min。
  assert.equal(rescheduled.nextRunAt, new Date(NOW + 15 * 60 * 1000).toISOString());
  assert.equal(rescheduled.updatedAt, new Date(NOW).toISOString());
  assert.equal(task.nextRunAt, new Date(NOW + 60_000).toISOString(), "纯函数：入参没被改");

  // 恢复：清零连续失败，并把已经过去的槽重排到未来（§2.1「恢复时重算，不补跑」）。
  const disabled = makeTask({
    state: "disabled",
    consecutiveFailures: MAX_CONSECUTIVE_FAILURES,
    nextRunAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(),
  });
  const resumed = applyTaskPatch(disabled, { state: "active" }, NOW);
  assert.ok(resumed);
  assert.equal(resumed.state, "active");
  assert.equal(resumed.consecutiveFailures, 0);
  assert.ok(Date.parse(resumed.nextRunAt) > NOW, "恢复不许留下一个到点的槽（那会立刻补跑一次）");

  // 没有任何变化 → null（调用方因此不写盘，`updatedAt` 不会被人按了一下就动）。
  assert.equal(applyTaskPatch(makeTask({ state: "paused" }), { state: "paused" }, NOW), null);
  assert.equal(applyTaskPatch(makeTask(), {}, NOW), null);

  // 响应投影是白名单：未知字段（含 recentRuns 条目里的）不上屏，prompt 与 cwd 必须保留。
  const [summary] = projectTaskSummaries([
    { ...makeTask(), runId: "run-1", secretPath: "/sessions/x.jsonl", recentRuns: [{ at: "2026-11-11T01:00:00.000Z", status: "ok", durationMs: 10, sneaky: "/sessions/y.jsonl" }] },
  ]);
  assert.equal(summary.prompt, makeTask().prompt);
  assert.equal(summary.cwd, "/tmp/project");
  assert.equal("runId" in summary, false);
  assert.equal("secretPath" in summary, false);
  assert.equal("sneaky" in summary.recentRuns[0], false);
  assert.equal(projectTaskSummary(makeTask()).recentRuns.length, 0);
});

test("resolveTaskToolNames: read-only is the four-tool set, not downgraded", () => {
  assert.deepEqual(resolveTaskToolNames(makeTask({ tools: "read-only" }), { projectTrusted: true }), {
    toolNames: ["read", "grep", "find", "ls"],
    downgraded: false,
  });
  // 未信任也只读，但**不是降级**（本来就是 read-only）。
  assert.deepEqual(resolveTaskToolNames(makeTask({ tools: "read-only" }), { projectTrusted: false }), {
    toolNames: ["read", "grep", "find", "ls"],
    downgraded: false,
  });
});

test("resolveTaskToolNames: full needs trust (else read-only + downgraded), and names PRESET_FULL explicitly", () => {
  const downgraded = resolveTaskToolNames(makeTask({ tools: "full" }), { projectTrusted: false });
  assert.deepEqual(downgraded.toolNames, ["read", "grep", "find", "ls"]);
  assert.equal(downgraded.downgraded, true, "full + 未信任必须是可留痕的降级");
  // 只有字面 `true` 才算信任：`undefined` / `{}` / 读信任文件失败都不是授权。
  assert.equal(resolveTaskToolNames(makeTask({ tools: "full" }), {}).downgraded, true);
  assert.equal(resolveTaskToolNames(makeTask({ tools: "full" }), { projectTrusted: "yes" }).downgraded, true);

  const trusted = resolveTaskToolNames(makeTask({ tools: "full" }), { projectTrusted: true });
  assert.deepEqual(trusted.toolNames, PRESET_FULL, "full 必须显式给出 preset（§28：不靠“不传”放宽）");
  assert.equal(trusted.downgraded, false);
  assert.ok(trusted.toolNames.includes("write"), "full 里必须有 write，否则就是 §28 那个 bug");

  // 路由错误码 → HTTP 状态的映射（封闭集，每个码都有固定文案且不含任何来自磁盘的值）。
  assert.deepEqual(
    ["INVALID_SCHEDULE", "INVALID_STATE", "INVALID_NAME", "INVALID_TOOLS"].map(
      (code) => automationRouteErrorDescriptor(code).status,
    ),
    [400, 400, 400, 400],
  );
  assert.equal(automationRouteErrorDescriptor("TASK_NOT_FOUND").status, 404);
  assert.deepEqual(
    ["ALREADY_RUNNING", "AUTOMATION_LOCKED", "TASK_NOT_ACTIVE"].map(
      (code) => automationRouteErrorDescriptor(code).status,
    ),
    [409, 409, 409],
  );
  assert.equal(automationRouteErrorDescriptor("CWD_MISSING").status, 400);
  for (const code of ["ALREADY_RUNNING", "TASK_NOT_ACTIVE", "CWD_MISSING"]) {
    const descriptor = automationRouteErrorDescriptor(code);
    assert.equal(descriptor.error, descriptor.error.trim());
    assert.equal(descriptor.error.includes("/"), false, "文案里不许有路径");
  }
});
