import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const { MAX_CHILDREN, resolveSubagentLayout, statusFromExitCode } = await import(
  "./subagent-artifacts.ts"
);
const { buildSubagentRuns, countOmittedSubagentRuns } = await import("./subagent-runs.ts");

const ROOT = mkdtempSync(join(tmpdir(), "annovibe-subagent-runs-"));
after(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

const PARENT_ID = "11111111-1111-1111-1111-111111111111";
const OTHER_PARENT_FILE = "/elsewhere/2026-11-05T00-00-00-000Z_22222222-2222-2222-2222-222222222222.jsonl";
const T0 = 1_700_000_000_000;

let counter = 0;

function sessionLine({ id, parentSession }) {
  const header = {
    type: "session",
    version: 3,
    id,
    timestamp: "2026-11-05T00:00:00.000Z",
    cwd: "/proj",
  };
  if (parentSession) header.parentSession = parentSession;
  return `${JSON.stringify(header)}\n{"type":"message","id":"aaaa","parentId":null}\n`;
}

/** One isolated parent session + its (not yet created) run root. */
function fixture(label) {
  const sessionsDir = join(ROOT, `${label}-${counter++}`, "--proj--");
  mkdirSync(sessionsDir, { recursive: true });
  const parentFile = join(sessionsDir, `2026-11-05T00-00-00-000Z_${PARENT_ID}.jsonl`);
  writeFileSync(parentFile, sessionLine({ id: PARENT_ID }));
  const layout = resolveSubagentLayout(parentFile);
  mkdirSync(layout.artifactsDir, { recursive: true });
  return { parentFile, layout };
}

/** `run-<idx>/session.jsonl` for each index, with the given parent pointer. */
function writeChildSessions(layout, runId, childIndices, parentSession = layout.sessionFile) {
  for (const childIndex of childIndices) {
    const dir = join(layout.runRoot, runId, `run-${childIndex}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "session.jsonl"),
      sessionLine({ id: `child-${runId}-${childIndex}`, parentSession }),
    );
  }
}

function meta(runId, childIndex, overrides = {}) {
  return {
    runId,
    agent: "reviewer",
    childIndex,
    detached: false,
    status: "completed",
    ...overrides,
  };
}

function usage(input, output, cost, turns = 1) {
  return { input, output, cacheRead: 0, cacheWrite: 0, cost, turns };
}

// ① 一个 run 一个 child 的正常组装
test("assembles a single run with one child", () => {
  const { parentFile, layout } = fixture("single");
  writeChildSessions(layout, "run-a", [0]);

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [
      meta("run-a", 0, {
        usage: usage(100, 50, 0.25, 2),
        durationMs: 4000,
        toolCount: 3,
        timestamp: T0,
        outputBytes: 64,
        model: "zenmux/claude-sonnet-4-6",
        exitCode: 0,
      }),
    ],
    runDirNames: ["run-a"],
  });

  assert.equal(runs.length, 1);
  const [run] = runs;
  assert.equal(run.runId, "run-a");
  assert.equal(run.hasRunDir, true);
  assert.deepEqual(run.sources, ["artifact-meta", "child-session"]);
  assert.equal(run.children.length, 1);

  const [child] = run.children;
  assert.equal(child.childIndex, 0);
  assert.equal(child.agent, "reviewer");
  assert.equal(child.status, "completed");
  assert.equal(child.hasSession, true);
  assert.ok(child.sessionBytes > 0);
  assert.equal(child.outputBytes, 64);
  assert.equal(child.model, "zenmux/claude-sonnet-4-6");
  assert.equal(child.detached, undefined); // only set when true — never `false` filler
  assert.deepEqual(child.usage, usage(100, 50, 0.25, 2));

  assert.deepEqual(run.usage, usage(100, 50, 0.25, 2));
  assert.equal(run.durationMs, 4000);
  assert.equal(run.toolCount, 3);
  assert.equal(run.startedAt, T0 - 4000);
  assert.equal(run.finishedAt, T0);
});

// ② 同一 run 多 child 按 childIndex 升序 + usage/duration/tool 求和
test("orders children by childIndex and sums reported numbers", () => {
  const { parentFile, layout } = fixture("multi");
  writeChildSessions(layout, "run-b", [0, 1, 2]);

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [
      meta("run-b", 2, { usage: usage(20, 5, 0.5, 1), durationMs: 1000, toolCount: 1, timestamp: T0 + 9000 }),
      meta("run-b", 0, { usage: usage(10, 2, 0.25, 2), durationMs: 3000, toolCount: 4, timestamp: T0 + 3000 }),
      meta("run-b", 1, { usage: usage(30, 7, 0.75, 3), durationMs: 2000, toolCount: 0, timestamp: T0 + 6000 }),
    ],
    runDirNames: ["run-b"],
  });

  assert.equal(runs.length, 1);
  const [run] = runs;
  assert.deepEqual(run.children.map((child) => child.childIndex), [0, 1, 2]);
  assert.deepEqual(run.usage, {
    input: 60,
    output: 14,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 1.5,
    turns: 6,
  });
  assert.equal(run.durationMs, 6000);
  assert.equal(run.toolCount, 5); // 0 is a real value, not "missing"
  assert.equal(run.startedAt, Math.min(T0 + 3000 - 3000, T0 + 6000 - 2000, T0 + 9000 - 1000));
  assert.equal(run.finishedAt, T0 + 9000);
  assert.ok(run.children.every((child) => child.hasSession));
});

// ③ runDirNames 有、但没有任何 meta 的 run 仍出现
test("keeps a run known only by its directory", () => {
  const { parentFile, layout } = fixture("dir-only");
  writeChildSessions(layout, "run-c", [0]);
  mkdirSync(join(layout.runRoot, "run-empty"), { recursive: true });

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [],
    runDirNames: ["run-c", "run-empty"],
  });

  assert.deepEqual(runs.map((run) => run.runId).sort(), ["run-c", "run-empty"]);
  const empty = runs.find((run) => run.runId === "run-empty");
  assert.deepEqual(empty.children, []);
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.hasRunDir, true);
  assert.equal(empty.usage, undefined);
  assert.equal(empty.startedAt, undefined);
  assert.equal(empty.finishedAt, undefined);
  assert.equal(empty.durationMs, undefined);
  assert.equal(empty.toolCount, undefined);
});

// ④ 全部 usage 缺失 → undefined，而不是 0
test("omits usage entirely when no child reported one", () => {
  const { parentFile, layout } = fixture("no-usage");
  writeChildSessions(layout, "run-d", [0, 1]);

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [meta("run-d", 0), meta("run-d", 1, { status: "failed", exitCode: 1 })],
    runDirNames: ["run-d"],
  });

  const [run] = runs;
  assert.equal(run.usage, undefined);
  assert.equal(run.durationMs, undefined);
  assert.equal(run.toolCount, undefined);
  assert.ok(run.children.every((child) => child.usage === undefined));
  // "No numbers" must not leak into the JSON body as 0s.
  assert.equal(JSON.stringify(run).includes('"usage":{'), false);
});

// ⑤ detached 的 child 状态是 unknown 而非 failed
test("reports a detached child as unknown, not failed", () => {
  const { parentFile, layout } = fixture("detached");
  writeChildSessions(layout, "run-e", [0]);

  const exitCode = -2;
  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [
      meta("run-e", 0, { exitCode, detached: true, status: statusFromExitCode(exitCode) }),
    ],
    runDirNames: ["run-e"],
  });

  const [child] = runs[0].children;
  assert.equal(child.status, "unknown");
  assert.notEqual(child.status, "failed");
  assert.equal(child.detached, true);
  assert.equal(child.exitCode, -2);
});

// ⑥ startedAt = timestamp - durationMs
test("derives startedAt from timestamp minus durationMs", () => {
  const { parentFile, layout } = fixture("started");

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [meta("run-f", 0, { timestamp: T0, durationMs: 12_345 })],
    runDirNames: ["run-f"],
  });

  assert.equal(runs[0].startedAt, T0 - 12_345);
  assert.equal(runs[0].finishedAt, T0);
});

// ⑥b durationMs 缺失时退化为 timestamp
test("falls back to timestamp when durationMs is missing", () => {
  const { parentFile, layout } = fixture("started-fallback");

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [meta("run-f2", 0, { timestamp: T0 })],
    runDirNames: ["run-f2"],
  });

  assert.equal(runs[0].startedAt, T0);
});

// ⑦ timestamp 缺失 → 排序靠后且 startedAt undefined
test("sorts runs without a start time last", () => {
  const { parentFile, layout } = fixture("order");

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [
      meta("run-old", 0, { timestamp: T0 - 60_000, durationMs: 1000 }),
      meta("run-unknown", 0, {}), // no timestamp, no duration
      meta("run-new", 0, { timestamp: T0, durationMs: 1000 }),
    ],
    runDirNames: ["run-old", "run-new", "run-unknown"],
  });

  assert.deepEqual(runs.map((run) => run.runId), ["run-new", "run-old", "run-unknown"]);
  const unknown = runs[2];
  assert.equal(unknown.startedAt, undefined);
  assert.equal(unknown.finishedAt, undefined);
});

// ⑧ 子会话文件不存在 → hasSession: false 且 sources 不含 child-session
test("marks a child without a session file as hasSession: false", () => {
  const { parentFile, layout } = fixture("no-child-file");
  mkdirSync(join(layout.runRoot, "run-g"), { recursive: true }); // run dir, but no run-0/

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [meta("run-g", 0, { usage: usage(1, 1, 0), timestamp: T0 })],
    runDirNames: ["run-g"],
  });

  const [run] = runs;
  assert.deepEqual(run.sources, ["artifact-meta"]);
  assert.equal(run.children[0].hasSession, false);
  assert.equal(run.children[0].sessionBytes, undefined);
});

// ⑧b 子会话存在但 parentSession 指向别处 → 不算这个 run 的 child
test("does not claim a child session whose header points at another parent", () => {
  const { parentFile, layout } = fixture("foreign-child");
  writeChildSessions(layout, "run-h", [0], OTHER_PARENT_FILE);

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [meta("run-h", 0)],
    runDirNames: ["run-h"],
  });

  assert.equal(runs[0].children[0].hasSession, false);
  assert.equal(runs[0].sources.includes("child-session"), false);
});

// ⑨ 空输入 → []
test("returns [] for an empty session", () => {
  const { parentFile, layout } = fixture("empty");
  assert.deepEqual(
    buildSubagentRuns({ layout, parentSessionFile: parentFile, metas: [], runDirNames: [] }),
    [],
  );
});

// ⑩ 目录消失 / runRoot 不存在时不抛
test("never throws when the run root does not exist", () => {
  const missingLayout = resolveSubagentLayout(
    join(ROOT, "never-created", "--proj--", `2026-11-05T00-00-00-000Z_${PARENT_ID}.jsonl`),
  );

  const runs = buildSubagentRuns({
    layout: missingLayout,
    parentSessionFile: missingLayout.sessionFile,
    metas: [meta("run-i", 0, { timestamp: T0 }), meta("run-i", 1)],
    runDirNames: ["run-i"],
  });

  assert.equal(runs.length, 1);
  assert.equal(runs[0].hasRunDir, true);
  assert.equal(runs[0].children.length, 2);
  assert.ok(runs[0].children.every((child) => child.hasSession === false));
  assert.deepEqual(runs[0].sources, ["artifact-meta"]);
});

// ⑩b 垃圾输入也不抛（防御性；类型系统之外的数据）
test("survives malformed metas and unusable run ids", () => {
  const { parentFile, layout } = fixture("malformed");

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas: [
      null,
      meta("", 0),
      meta("bad/id", 0),
      meta("run-j", -1),
      meta("run-j", 0, { agent: "ok", timestamp: T0 }),
    ],
    runDirNames: ["../escape", "", "run-j"],
  });

  assert.deepEqual(runs.map((run) => run.runId), ["run-j"]);
  assert.equal(runs[0].children.length, 1);
  assert.equal(runs[0].children[0].agent, "ok");

  // A layout-less call is a programmer error elsewhere; here it degrades to [].
  assert.deepEqual(
    buildSubagentRuns({ layout: undefined, parentSessionFile: parentFile, metas: [], runDirNames: [] }),
    [],
  );
});

// ⑪ children 上限：同一 run 超过 MAX_CHILDREN 条 meta 时截断并按索引升序
test("caps children per run and keeps the lowest indices", () => {
  const { parentFile, layout } = fixture("cap");

  const metas = [];
  for (let index = 0; index < MAX_CHILDREN + 2; index++) {
    metas.push(meta("run-k", index % (MAX_CHILDREN - 2), { timestamp: T0 }));
  }

  const runs = buildSubagentRuns({
    layout,
    parentSessionFile: parentFile,
    metas,
    runDirNames: ["run-k"],
  });

  assert.equal(runs[0].children.length, MAX_CHILDREN);

  const omitted = countOmittedSubagentRuns({
    metas,
    runDirNames: ["run-k"],
    runs,
  });
  assert.deepEqual(omitted, { runs: 0, children: metas.length - MAX_CHILDREN });
});

// ⑫ omitted 计数：run 目录截断与未出现的 run 都要计入
test("counts omitted runs from truncated run dirs and unseen run ids", () => {
  const metas = [meta("run-l", 0), meta("run-m", 0)];
  const runs = buildSubagentRuns({
    layout: { sessionFile: "/x/y.jsonl", runRoot: "/x/y", artifactsDir: "/x/subagent-artifacts" },
    parentSessionFile: "/x/y.jsonl",
    metas,
    runDirNames: ["run-l", "run-m"],
  });

  assert.deepEqual(
    countOmittedSubagentRuns({ metas, runDirNames: ["run-l", "run-m"], runs, truncatedRunDirs: 3 }),
    { runs: 3, children: 0 },
  );

  // Only one run survived the caller's own trimming: the other run and its
  // child are both "omitted".
  assert.deepEqual(
    countOmittedSubagentRuns({ metas, runDirNames: ["run-l", "run-m"], runs: runs.slice(0, 1) }),
    { runs: 1, children: 1 },
  );
});

// ⑬ omitted 计数：`truncatedMetaFiles`（docs/tech-debt.md §21 item 2）
//
// `readArtifactMetas()` 的接受上限（`MAX_META_FILES`）会把**属于本会话**的 meta 文件
// 丢掉，那些文件的上限由 `truncatedFiles` 报出来。它与 `scanCapped` 是两件事：
// 后者是「整个目录里根本没被检视的文件」，从没被归属到任何会话，所以只能单独计数。
// 这条分支原来零覆盖（路由里传了参数，但没有任何测试断言它真的加进 `children`）。

test("truncatedMetaFiles adds to omitted children and nothing else", () => {
  const metas = [meta("run-n", 0)];
  const runs = buildSubagentRuns({
    layout: { sessionFile: "/x/y.jsonl", runRoot: "/x/y", artifactsDir: "/x/subagent-artifacts" },
    parentSessionFile: "/x/y.jsonl",
    metas,
    runDirNames: ["run-n"],
  });
  // 基线：全都在列表里 —— 三项都是 0（没有基线的断言只能证明"加了 3"）。
  assert.deepEqual(countOmittedSubagentRuns({ metas, runDirNames: ["run-n"], runs }), {
    runs: 0,
    children: 0,
  });
  assert.deepEqual(
    countOmittedSubagentRuns({ metas, runDirNames: ["run-n"], runs, truncatedMetaFiles: 3 }),
    { runs: 0, children: 3 },
  );
});

test("truncatedMetaFiles and scanCapped do not contaminate each other", () => {
  const metas = [meta("run-n", 0)];
  const runs = buildSubagentRuns({
    layout: { sessionFile: "/x/y.jsonl", runRoot: "/x/y", artifactsDir: "/x/subagent-artifacts" },
    parentSessionFile: "/x/y.jsonl",
    metas,
    runDirNames: ["run-n"],
  });

  // 两个参数一起给：只有 `truncatedMetaFiles` 进 `children`，`scanCapped` 单独成键。
  assert.deepEqual(
    countOmittedSubagentRuns({
      metas,
      runDirNames: ["run-n"],
      runs,
      truncatedMetaFiles: 3,
      scanCapped: 7,
    }),
    { runs: 0, children: 3, scanCapped: 7 },
  );

  // 只有 `scanCapped` 时不许顺手把它算成 children。
  assert.deepEqual(
    countOmittedSubagentRuns({ metas, runDirNames: ["run-n"], runs, scanCapped: 7 }),
    { runs: 0, children: 0, scanCapped: 7 },
  );

  // `scanCapped: 0` 不进响应（`...(...)` 条件展开），也不假装是 "0 条"。
  assert.deepEqual(
    countOmittedSubagentRuns({ metas, runDirNames: ["run-n"], runs, scanCapped: 0 }),
    { runs: 0, children: 0 },
  );
});
