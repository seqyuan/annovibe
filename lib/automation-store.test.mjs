import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Point the store at a throwaway agent dir **before importing the module**, so the real
// ~/.pi/agent/automations.json is never read or written (same shape as
// lib/annovibe-settings.test.mjs).
const agentDir = mkdtempSync(join(tmpdir(), "annovibe-automations-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
const storePath = join(agentDir, "automations.json");

const {
  AutomationStoreError,
  MAX_RECENT_RUNS,
  MAX_TASKS,
  appendRecentRun,
  readAutomationStore,
  writeAutomationStore,
} = await import("./automation-store.ts");
const { isValidSchedule } = await import("./automation-schedule.ts");
const { selectDueTasks } = await import("./automation-decisions.ts");

function makeTask(overrides = {}) {
  return {
    id: "t1",
    name: "每日进展汇总",
    cwd: "/tmp/project",
    prompt: "把昨天的提交与失败用例汇总成三段",
    schedule: { type: "interval", minutes: 5 },
    tools: "read-only",
    state: "active",
    sessionId: null,
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: null,
    lastErrorCode: null,
    consecutiveFailures: 0,
    createdAt: "2026-11-10T00:00:00.000Z",
    updatedAt: "2026-11-10T00:00:00.000Z",
    recentRuns: [],
    ...overrides,
  };
}

function resetStore() {
  rmSync(storePath, { force: true });
}

test("a missing file reads as an empty version-1 store and is not created by reading", () => {
  resetStore();
  const store = readAutomationStore();
  assert.equal(store.version, 1);
  assert.deepEqual(store.tasks, []);
  assert.equal(existsSync(storePath), false, "reading must not materialize the file");
});

test("a corrupt file throws AutomationStoreError and the bytes are left untouched", () => {
  // 尾逗号：JSON.parse 拒绝，但人手一眼能修 —— 正是「必须抛、绝不能写回」的形状。
  const broken = '{"version":1,"tasks":[{"id":"a","name":"x",},]}\n';
  writeFileSync(storePath, broken);
  const before = statSync(storePath);

  assert.throws(() => readAutomationStore(), AutomationStoreError);
  assert.equal(readFileSync(storePath, "utf8"), broken);
  assert.equal(statSync(storePath).size, before.size);
  assert.equal(statSync(storePath).mtimeMs, before.mtimeMs, "a failed read must not rewrite the file");

  // 形状不对（tasks 不是数组 / 顶层不是对象）同样拒绝，而不是当成空表。
  for (const bad of ['{"version":1,"tasks":{}}', "[]", '"nope"']) {
    writeFileSync(storePath, bad);
    assert.throws(() => readAutomationStore(), AutomationStoreError, bad);
    assert.equal(readFileSync(storePath, "utf8"), bad);
  }
});

test("writes are private (0600) and atomic even under a 022 umask", () => {
  resetStore();
  const previousUmask = process.umask();
  try {
    // 显式设成常见的 022：`writeFileSync({ mode })` 在这个 umask 下会把 0600 之外的位遮掉，
    // 只有 chmod 之后的 rename 才能保证权限位真的是我们要求的那个。
    process.umask(0o022);
    writeAutomationStore({ version: 1, tasks: [makeTask()] });

    assert.equal(statSync(storePath).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(agentDir).sort(), ["automations.json"], "atomic write must leave no temp file");

    // 覆盖一个被手动放宽过的已有文件，也要回到 0600（不是继承旧 mode）。
    chmodSync(storePath, 0o644);
    writeAutomationStore({ version: 1, tasks: [makeTask({ state: "paused" })] });
    assert.equal(statSync(storePath).mode & 0o777, 0o600);
    assert.equal(readAutomationStore().tasks[0].state, "paused");
  } finally {
    process.umask(previousUmask);
  }
});

test("write caps: MAX_TASKS throws, name ≤ 80 and prompt ≤ 8000 are enforced", () => {
  resetStore();
  assert.equal(MAX_TASKS, 100);

  const tooMany = Array.from({ length: MAX_TASKS + 1 }, (_, index) => makeTask({ id: `t${index}` }));
  assert.throws(() => writeAutomationStore({ version: 1, tasks: tooMany }), AutomationStoreError);
  writeAutomationStore({ version: 1, tasks: tooMany.slice(0, MAX_TASKS) });
  assert.equal(readAutomationStore().tasks.length, MAX_TASKS);

  writeAutomationStore({ version: 1, tasks: [makeTask({ name: "名".repeat(80) })] });
  assert.throws(
    () => writeAutomationStore({ version: 1, tasks: [makeTask({ name: "名".repeat(81) })] }),
    AutomationStoreError,
  );

  writeAutomationStore({ version: 1, tasks: [makeTask({ prompt: "p".repeat(8000) })] });
  assert.throws(
    () => writeAutomationStore({ version: 1, tasks: [makeTask({ prompt: "p".repeat(8001) })] }),
    AutomationStoreError,
  );
});

test("unknown fields and unknown top-level keys survive a read-modify-write round-trip", () => {
  resetStore();
  writeFileSync(storePath, JSON.stringify({
    version: 1,
    futureTopLevel: { note: "keep me" },
    tasks: [
      {
        ...makeTask(),
        futureField: { nested: [1, 2, 3] },
        color: "red",
      },
    ],
  }));

  const store = readAutomationStore();
  assert.deepEqual(store.tasks[0].futureField, { nested: [1, 2, 3] });
  assert.equal(store.tasks[0].color, "red");
  assert.deepEqual(store.futureTopLevel, { note: "keep me" });

  // 改一个已知字段再写回：未知字段仍在磁盘上（前向兼容的全部意义）。
  const patched = {
    ...store,
    tasks: store.tasks.map((task) => ({ ...task, state: "paused" })),
  };
  writeAutomationStore(patched);

  const onDisk = JSON.parse(readFileSync(storePath, "utf8"));
  assert.deepEqual(onDisk.tasks[0].futureField, { nested: [1, 2, 3] });
  assert.equal(onDisk.tasks[0].color, "red");
  assert.equal(onDisk.tasks[0].state, "paused");
  assert.deepEqual(onDisk.futureTopLevel, { note: "keep me" });

  // round-trip：写什么、读回什么（读盘只补缺失字段，不改已有的值）。
  assert.deepEqual(readAutomationStore(), patched);
});

test("an invalid schedule is preserved as read and never throws on read", () => {
  resetStore();
  const withoutSchedule = makeTask({ id: "no-schedule" });
  delete withoutSchedule.schedule;
  writeFileSync(storePath, JSON.stringify({
    version: 1,
    tasks: [
      { ...makeTask({ id: "weekly" }), schedule: { type: "weekly", day: 1 } },
      { ...makeTask({ id: "too-fast" }), schedule: { type: "interval", minutes: 1 } },
      withoutSchedule,
    ],
  }));

  const store = readAutomationStore();
  assert.deepEqual(store.tasks[0].schedule, { type: "weekly", day: 1 });
  assert.deepEqual(store.tasks[1].schedule, { type: "interval", minutes: 1 });
  // 「是不是能跑」是 runner 的判断（isValidSchedule），不是 store 的职责。
  assert.equal(isValidSchedule(store.tasks[0].schedule), false);
  assert.equal(isValidSchedule(store.tasks[1].schedule), false);

  // 写回也不许「顺手修好」或丢掉。
  writeAutomationStore(store);
  const onDisk = JSON.parse(readFileSync(storePath, "utf8"));
  assert.deepEqual(onDisk.tasks[0].schedule, { type: "weekly", day: 1 });
  assert.deepEqual(onDisk.tasks[1].schedule, { type: "interval", minutes: 1 });
});

test("appendRecentRun appends in order and drops the oldest beyond MAX_RECENT_RUNS", () => {
  assert.equal(MAX_RECENT_RUNS, 20);
  const base = makeTask();
  let task = base;
  for (let index = 0; index < MAX_RECENT_RUNS + 5; index += 1) {
    task = appendRecentRun(task, {
      at: new Date(Date.UTC(2026, 10, 10, 0, index)).toISOString(),
      status: "ok",
      durationMs: index,
    });
  }

  assert.equal(task.recentRuns.length, MAX_RECENT_RUNS);
  // 顺序：最旧在前、最新在后；被丢掉的是最旧的 5 条。
  assert.deepEqual(
    task.recentRuns.map((run) => run.durationMs),
    Array.from({ length: MAX_RECENT_RUNS }, (_, index) => index + 5),
  );
  assert.equal(task.recentRuns.at(-1).durationMs, MAX_RECENT_RUNS + 4);

  // 纯函数：入参不被修改。
  assert.deepEqual(base.recentRuns, []);

  // 落盘也守住 20 条（调用方自己塞超了，写盘仍有上限）。
  writeAutomationStore({
    version: 1,
    tasks: [appendRecentRun(task, { at: "2026-11-11T00:00:00.000Z", status: "skipped", durationMs: 0 })],
  });
  assert.equal(readAutomationStore().tasks[0].recentRuns.length, MAX_RECENT_RUNS);
});

test("a task whose state field is missing or corrupt reads as paused and is never selected", () => {
  // fail-closed：无人值守的执行是唯一不可逆的面。拼错的 `state`（或手写 JSON 漏了它）
  // 不能让任务继续跑，必须停下来等人看。曾经的兜底是 `active`。
  const now = Date.parse("2026-11-11T02:00:00.000Z");
  const base = makeTask({
    id: "no-state",
    nextRunAt: new Date(now - 60_000).toISOString(),   // 早就该跑了
    lastRunAt: null,
    lastStatus: null,
  });
  const withoutState = { ...base };
  delete withoutState.state;
  const withCorruptState = makeTask({
    id: "bad-state",
    state: "Active",                                    // 大小写错
    nextRunAt: new Date(now - 60_000).toISOString(),
    lastRunAt: null,
    lastStatus: null,
  });
  writeFileSync(storePath, JSON.stringify({
    version: 1,
    tasks: [withoutState, withCorruptState, makeTask({ id: "ok-active", nextRunAt: new Date(now - 60_000).toISOString(), lastRunAt: null })],
  }));

  const read = readAutomationStore();
  assert.equal(read.tasks[0].state, "paused", "a missing state must fail closed");
  assert.equal(read.tasks[1].state, "paused", "a corrupt state must fail closed");
  assert.equal(read.tasks[2].state, "active", "a valid state is untouched");

  // 而 `paused` 不等于"跑"：runner 的选取器必须跳过它们（同一份数据、同一个时刻）。
  const due = selectDueTasks(read.tasks, now).map((task) => task.id);
  assert.deepEqual(due, ["ok-active"], "only the explicitly active task is due");
});

test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(agentDir, { recursive: true, force: true });
});

