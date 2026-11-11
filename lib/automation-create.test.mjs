import assert from "node:assert/strict";
import test from "node:test";

// 纯函数：不碰磁盘、不碰 `process.env`、不碰 `Date.now()` —— 所有时间与“外部世界的答案”
// （cwd 在不在允许根里、现有几个任务、新 id 是什么）都由 `deps` 注入。契约见
// `docs/plans/2026-11-11-automation-create-tool.md` §4 / §7。
const {
  MAX_CREATE_NAME_LENGTH,
  MAX_CREATE_PROMPT_LENGTH,
  MAX_TOOL_TASKS_GLOBAL,
  MAX_TOOL_TASKS_PER_SESSION,
  describeSchedule,
  planCreateTask,
} = await import("./automation-create.ts");

const NOW = Date.UTC(2026, 10, 11, 3, 0, 0);
const NOW_ISO = new Date(NOW).toISOString();
const SESSION_CWD = "/tmp/annovibe-create-project";
const SESSION_ID = "session-aaaa";

/** 只造 `planCreateTask` 真的会读的字段（`createdBy` / `createdBySessionId` / `id`）。 */
function task(overrides = {}) {
  return {
    id: "task-seed",
    name: "seed",
    cwd: SESSION_CWD,
    prompt: "seed prompt",
    schedule: { type: "interval", minutes: 60 },
    tools: "read-only",
    state: "paused",
    sessionId: null,
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: null,
    lastErrorCode: null,
    consecutiveFailures: 0,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    recentRuns: [],
    ...overrides,
  };
}

function deps(overrides = {}) {
  return {
    nowMs: NOW,
    sessionCwd: SESSION_CWD,
    isCwdAllowed: (cwd) => cwd === SESSION_CWD,
    tasks: [],
    sessionId: SESSION_ID,
    newTaskId: "0f0a1c2e-1111-4222-8333-944455556666",
    ...overrides,
  };
}

function request(overrides = {}) {
  return {
    name: "每小时汇总失败用例",
    prompt: "收集本小时失败的用例并汇总成一段话。",
    schedule: { type: "interval", minutes: 60 },
    ...overrides,
  };
}

test("planCreateTask: a valid request produces a paused, read-only task owned by the session", () => {
  const plan = planCreateTask(request(), deps());
  assert.equal(plan.ok, true, "合法输入必须通过");
  const { task: created } = plan;

  // 裁决 A / B 的全部含义就在这两行：模型改不动状态，也改不动工具集。
  assert.equal(created.state, "paused");
  assert.equal(created.tools, "read-only");
  // `sessionId` 是**运行**占用的会话，创建时必然为空；创建者另记一个字段。
  assert.equal(created.sessionId, null);
  assert.equal(created.createdBy, "tool");
  assert.equal(created.createdBySessionId, SESSION_ID);
  assert.equal(created.id, "0f0a1c2e-1111-4222-8333-944455556666");
  // 其余已知字段都是“干净的 0 值”，不是 undefined：runner 读回来时不必再兜底。
  assert.equal(created.lastStatus, null);
  assert.equal(created.lastErrorCode, null);
  assert.equal(created.consecutiveFailures, 0);
  assert.deepEqual(created.recentRuns, []);
  assert.equal(created.createdAt, NOW_ISO);
  assert.equal(created.updatedAt, NOW_ISO);
  // 排期按 `nextSlotAfter()`：锚点 = 创建时刻，所以下一槽正好是 now + 60 分钟。
  assert.equal(created.nextRunAt, new Date(NOW + 60 * 60_000).toISOString());
  assert.equal(created.cwd, SESSION_CWD);

  // id 去重：注入的 id 已被占用时补后缀，绝不与现有任务撞车。
  const collided = planCreateTask(
    request(),
    deps({ tasks: [task({ id: "0f0a1c2e-1111-4222-8333-944455556666" })] }),
  );
  assert.equal(collided.ok, true);
  assert.notEqual(collided.task.id, "0f0a1c2e-1111-4222-8333-944455556666");
});

test("planCreateTask: interval.minutes below MIN_INTERVAL_MINUTES is INVALID_SCHEDULE", () => {
  // 1 分钟不是被“修正”成 5 分钟，而是被拒绝 —— 静默改节奏就是改需求。
  assert.deepEqual(
    planCreateTask(request({ schedule: { type: "interval", minutes: 1 } }), deps()),
    { ok: false, code: "INVALID_SCHEDULE" },
  );
  // 边界：5 分钟过，4 不过（`MIN_INTERVAL_MINUTES` 在这一层拦，不是留给 runner）。
  assert.equal(planCreateTask(request({ schedule: { type: "interval", minutes: 5 } }), deps()).ok, true);
  assert.equal(planCreateTask(request({ schedule: { type: "interval", minutes: 4 } }), deps()).ok, false);
  // 闭集：未知 type / 越界 / 非整数 / 缺字段 / 根本不是对象。
  for (const schedule of [
    { type: "weekly", day: 1 },
    { type: "daily", hour: 24, minute: 0 },
    { type: "daily", hour: 9, minute: 60 },
    { type: "daily", hour: 9.5, minute: 0 },
    { type: "interval", minutes: "60" },
    { type: "interval" },
    {},
    null,
    undefined,
  ]) {
    assert.deepEqual(
      planCreateTask(request({ schedule }), deps()),
      { ok: false, code: "INVALID_SCHEDULE" },
      `schedule ${JSON.stringify(schedule)} 必须被拒`,
    );
  }
});

test("planCreateTask: a blank or over-long name is INVALID_NAME (81 code points, emoji = 1)", () => {
  const base = request();
  assert.deepEqual(planCreateTask({ ...base, name: "" }, deps()), { ok: false, code: "INVALID_NAME" });
  // 只有空白也算空（模型很爱填 `"  "`）。
  assert.deepEqual(planCreateTask({ ...base, name: "   \n\t " }, deps()), { ok: false, code: "INVALID_NAME" });

  // 码点计数：80 个 emoji 通过，81 个拒绝 —— 按 `.length` 算的话 80 个 emoji 就是 160。
  assert.equal(MAX_CREATE_NAME_LENGTH, 80);
  assert.equal(planCreateTask({ ...base, name: "😀".repeat(80) }, deps()).ok, true);
  assert.deepEqual(
    planCreateTask({ ...base, name: "😀".repeat(81) }, deps()),
    { ok: false, code: "INVALID_NAME" },
  );
  // 81 个汉字同理（这里不存在“代理对”，但边界必须一致）。
  assert.deepEqual(
    planCreateTask({ ...base, name: "名".repeat(81) }, deps()),
    { ok: false, code: "INVALID_NAME" },
  );
});

test("planCreateTask: a blank or over-long prompt is INVALID_PROMPT", () => {
  const base = request();
  assert.deepEqual(planCreateTask({ ...base, prompt: "" }, deps()), { ok: false, code: "INVALID_PROMPT" });
  assert.deepEqual(planCreateTask({ ...base, prompt: "  " }, deps()), { ok: false, code: "INVALID_PROMPT" });

  assert.equal(MAX_CREATE_PROMPT_LENGTH, 8000);
  assert.equal(planCreateTask({ ...base, prompt: "p".repeat(8000) }, deps()).ok, true);
  assert.deepEqual(
    planCreateTask({ ...base, prompt: "p".repeat(8001) }, deps()),
    { ok: false, code: "INVALID_PROMPT" },
  );
});

test("planCreateTask: cwd must be absolute and allowed; a missing cwd falls back to the session cwd but is checked too", () => {
  const base = request();
  // 相对路径：`isCwdAllowed` 说什么都不算数（先被绝对路径挡住）。
  assert.deepEqual(
    planCreateTask({ ...base, cwd: "relative/path" }, deps({ isCwdAllowed: () => true })),
    { ok: false, code: "INVALID_CWD" },
  );
  // 不存在 / 不在允许根内：由注入的判定器回答 `false`（`isProjectCwdAllowed` 对不存在的
  // 路径 realpath 失败 ⇒ false，所以“不存在”和“越界”在这里是同一个答案）。
  assert.deepEqual(
    planCreateTask({ ...base, cwd: "/etc" }, deps()),
    { ok: false, code: "INVALID_CWD" },
  );
  // 判定器自己抛错 = “我不确定” ⇒ 拒绝（绝不当成放行）。
  assert.deepEqual(
    planCreateTask(
      { ...base, cwd: SESSION_CWD },
      deps({ isCwdAllowed: () => { throw new Error("realpath blew up"); } }),
    ),
    { ok: false, code: "INVALID_CWD" },
  );

  // 缺省 cwd = sessionCwd，而且**过同一个检查**：允许时建出来，不允许时拒绝。
  const defaulted = planCreateTask(base, deps());
  assert.equal(defaulted.ok, true);
  assert.equal(defaulted.task.cwd, SESSION_CWD);
  assert.deepEqual(
    planCreateTask(base, deps({ isCwdAllowed: () => false, sessionCwd: "/nowhere" })),
    { ok: false, code: "INVALID_CWD" },
  );
});

test("planCreateTask: a fourth tool-created task in one session is SESSION_LIMIT", () => {
  assert.equal(MAX_TOOL_TASKS_PER_SESSION, 3);
  const twoFromSession = [
    task({ id: "a", createdBy: "tool", createdBySessionId: SESSION_ID }),
    task({ id: "b", createdBy: "tool", createdBySessionId: SESSION_ID }),
  ];
  assert.equal(planCreateTask(request(), deps({ tasks: twoFromSession })).ok, true, "第 3 个仍然通过");

  const threeFromSession = [...twoFromSession, task({ id: "c", createdBy: "tool", createdBySessionId: SESSION_ID })];
  assert.deepEqual(
    planCreateTask(request(), deps({ tasks: threeFromSession })),
    { ok: false, code: "SESSION_LIMIT" },
    "第 4 个必须被拒",
  );

  // 别的会话建的不算本会话的额度；`hand` / `cli` 建的一律不算（它们不占工具配额）。
  const otherSessions = [
    task({ id: "d", createdBy: "tool", createdBySessionId: "session-bbbb" }),
    task({ id: "e", createdBy: "tool", createdBySessionId: "session-bbbb" }),
    task({ id: "f", createdBy: "tool", createdBySessionId: "session-bbbb" }),
    task({ id: "g", createdBy: "hand", createdBySessionId: SESSION_ID }),
    task({ id: "h", createdBy: "hand", createdBySessionId: SESSION_ID }),
    task({ id: "i", createdBy: "hand", createdBySessionId: SESSION_ID }),
  ];
  assert.equal(planCreateTask(request(), deps({ tasks: otherSessions })).ok, true);
  // 老文件没有 `createdBy`：读时兜底成 `hand`，所以它不占额度（这里模拟兜底后的形状）。
  assert.equal(
    planCreateTask(request(), deps({ tasks: [task({ id: "j", createdBy: "hand" })] })).ok,
    true,
  );
});

test("planCreateTask: the 21st tool-created task overall is GLOBAL_LIMIT", () => {
  assert.equal(MAX_TOOL_TASKS_GLOBAL, 20);
  const twenty = Array.from({ length: 20 }, (_, index) => task({
    id: `tool-${index}`,
    // 每个来自不同会话：先撞 `SESSION_LIMIT` 的话这条断言就测不到全局上限了。
    createdBy: "tool",
    createdBySessionId: `session-${index}`,
  }));
  assert.equal(planCreateTask(request(), deps({ tasks: twenty.slice(0, 19) })).ok, true, "第 20 个仍然通过");
  assert.deepEqual(
    planCreateTask(request(), deps({ tasks: twenty })),
    { ok: false, code: "GLOBAL_LIMIT" },
    "第 21 个必须被拒",
  );
});

test("describeSchedule: Chinese phrases for both shapes, and junk never throws", () => {
  assert.equal(describeSchedule({ type: "interval", minutes: 60 }), "每 60 分钟");
  assert.equal(describeSchedule({ type: "interval", minutes: 5 }), "每 5 分钟");
  assert.equal(describeSchedule({ type: "daily", hour: 9, minute: 0 }), "每天 09:00");
  assert.equal(describeSchedule({ type: "daily", hour: 23, minute: 5 }), "每天 23:05");

  // 非法输入返回一句话而不是抛：这个函数会被渲染路径调用（读回来的坏任务不能炸掉整行 UI）。
  for (const junk of [null, undefined, {}, { type: "weekly" }, { type: "interval" }, { type: "daily", hour: 9 }, "每天", 0]) {
    let phrase;
    assert.doesNotThrow(() => { phrase = describeSchedule(junk); }, `${JSON.stringify(junk)} 不许抛`);
    assert.equal(typeof phrase, "string");
    assert.notEqual(phrase, "");
  }
});
