import assert from "node:assert/strict";
import test from "node:test";

// 仓库约定：`.mjs` 测试导入 `.ts` 必须带扩展名（`npm test` 跑
// `node --experimental-strip-types`，见 package.json）。
const { summarizeCollapsed, summarizeExpanded, WORKBENCH_PHRASE_SEPARATOR } = await import("./workbench-status.ts");

// ── fixtures ────────────────────────────────────────────────────────────────
// 时钟全部注入，过期判断不需要真等；时间用**本地**构造再 `toISOString()`，
// 因为契约要求 `Intl.DateTimeFormat` 的本地 HH:MM（写死 UTC 串会在 CI 的时区上翻车）。
const at = (hour, minute) => new Date(2026, 10, 10, hour, minute, 0, 0);
const iso = (hour, minute) => at(hour, minute).toISOString();
const NOW = at(12, 0).getTime();

const greenEnv = { projectTrust: "not-required", imGateway: "stopped" };
const noTrustEnv = { projectTrust: "unknown", imGateway: "stopped" };

function automation(overrides = {}) {
  return {
    total: 3,
    active: 2,
    nextRunAt: iso(9, 0),
    lastStatus: "ok",
    lastErrorCode: null,
    overdue: false,
    lockHolder: "self",
    ...overrides,
  };
}

function input(overrides = {}) {
  return {
    automation: automation(),
    runtime: { selectedSessionId: "s1", runningSessionCount: 0 },
    environment: greenEnv,
    updateAvailable: false,
    now: NOW,
    ...overrides,
  };
}

const phrasesOf = (summary) => summary.text.split(WORKBENCH_PHRASE_SEPARATOR);
const lineOf = (lines, id) => lines.find((line) => line.id === id) ?? null;

// ── 规则 1–8（折叠行） ───────────────────────────────────────────────────────

test("rule 1: a clean workbench with no selection and no running session renders nothing (null)", () => {
  const summary = summarizeCollapsed(input({
    automation: null,
    runtime: { selectedSessionId: null, runningSessionCount: 0 },
    environment: greenEnv,
    updateAvailable: false,
  }));
  assert.equal(summary, null);
});

test("rule 2: a failed, timed-out or interrupted last run reads warn and names 上次运行失败 first", () => {
  for (const lastStatus of ["failed", "timeout", "interrupted"]) {
    const summary = summarizeCollapsed(input({ automation: automation({ lastStatus }) }));
    assert.equal(summary.tone, "warn", lastStatus);
    assert.equal(phrasesOf(summary)[0], "上次运行失败", lastStatus);
  }
});

test("rule 3: an overdue schedule reads warn and names the local HH:MM it missed", () => {
  const summary = summarizeCollapsed(input({
    automation: automation({ overdue: true, nextRunAt: iso(9, 0) }),
  }));
  assert.equal(summary.tone, "warn");
  assert.ok(phrasesOf(summary).includes("上次 09:00 未触发"), summary.text);
});

test("rule 4: another instance holding the lock is muted, never warn", () => {
  const summary = summarizeCollapsed(input({
    automation: automation({ lockHolder: "other", nextRunAt: null }),
  }));
  assert.equal(summary.tone, "muted");
  assert.ok(phrasesOf(summary).includes("另一实例在运行任务"), summary.text);
});

test("rule 5: a healthy schedule shows the next local run time", () => {
  // 时区无关：`iso()` 是**本地** 09:00 转成的 ISO 串，展示回来必须仍是 09:00。
  const summary = summarizeCollapsed(input({
    automation: automation({ nextRunAt: iso(9, 0), lockHolder: "self", lastStatus: "ok" }),
  }));
  assert.ok(phrasesOf(summary).includes("下一个 09:00"), summary.text);
  assert.notEqual(summary.tone, "warn", "a healthy schedule is not a warn");
});

test("rule 6: running sessions beat the idle placeholder, and no selection means no phrase at all", () => {
  const runningSummary = summarizeCollapsed(input({ runtime: { selectedSessionId: "s1", runningSessionCount: 2 } }));
  assert.ok(phrasesOf(runningSummary).includes("2 个会话在运行"), runningSummary.text);
  assert.equal(lineOf(summarizeExpanded(input({ runtime: { selectedSessionId: "s1", runningSessionCount: 2 } })), "runtime").tone, "ok");

  const idleInput = input({ runtime: { selectedSessionId: "s1", runningSessionCount: 0 } });
  const idle = lineOf(summarizeExpanded(idleInput), "runtime");
  assert.equal(idle.value, "空闲");
  assert.equal(idle.tone, "muted");
  assert.ok(phrasesOf(summarizeCollapsed(idleInput)).includes("空闲"));

  const nothingInput = input({ runtime: { selectedSessionId: null, runningSessionCount: 0 }, automation: null });
  // 唯一剩下的短语来自环境（unknown 信任），运行侧一句都不出。
  assert.equal(lineOf(summarizeExpanded({ ...nothingInput, environment: noTrustEnv }), "runtime").value, "未选择会话");
  const nothing = summarizeCollapsed({ ...nothingInput, environment: noTrustEnv });
  assert.ok(!nothing.text.includes("空闲"), nothing.text);
  assert.ok(!nothing.text.includes("在运行"), nothing.text);
});

test("rule 7: untrusted is warn, unknown trust is muted, and trusted/not-required say nothing", () => {
  const untrusted = summarizeCollapsed(input({ environment: { projectTrust: "untrusted", imGateway: "stopped" } }));
  assert.equal(untrusted.tone, "warn");
  assert.ok(phrasesOf(untrusted).includes("项目未信任"), untrusted.text);

  const unknownInput = input({ environment: noTrustEnv });
  const unknown = summarizeCollapsed(unknownInput);
  assert.notEqual(unknown.tone, "warn", "unknown trust is not a fault");
  assert.ok(phrasesOf(unknown).includes("信任状态未知"), unknown.text);
  assert.equal(lineOf(summarizeExpanded(unknownInput), "environment").tone, "muted");

  for (const projectTrust of ["trusted", "not-required"]) {
    const quietInput = input({
      environment: { projectTrust, imGateway: "stopped" },
      runtime: { selectedSessionId: null, runningSessionCount: 0 },
    });
    const quiet = summarizeCollapsed(quietInput);
    assert.equal(quiet.text, "下一个 09:00", `${projectTrust}: ${quiet.text}`);
    assert.equal(lineOf(summarizeExpanded(quietInput), "environment"), null);
  }
});

test("rule 8: the collapsed row keeps three phrases at most, automation before runtime before environment", () => {
  // 五个候选短语（failed + overdue + lock + 运行中 + 两个环境），只留前三个。
  const crowded = summarizeCollapsed(input({
    automation: automation({ lastStatus: "failed", overdue: true, lockHolder: "other" }),
    runtime: { selectedSessionId: "s1", runningSessionCount: 4 },
    environment: { projectTrust: "untrusted", imGateway: "stale" },
    updateAvailable: true,
  }));
  assert.equal(phrasesOf(crowded).length, 3, crowded.text);
  assert.deepEqual(phrasesOf(crowded), ["上次运行失败", "上次 09:00 未触发", "另一实例在运行任务"]);
  assert.ok(!crowded.text.includes("项目未信任"), crowded.text);

  // 桶的顺序：automation → runtime → environment（环境只在前两个桶不满时才有位置）。
  const ordered = summarizeCollapsed(input({
    automation: automation({ lockHolder: "none" }),
    runtime: { selectedSessionId: "s1", runningSessionCount: 4 },
    environment: { projectTrust: "untrusted", imGateway: "stopped" },
  }));
  assert.deepEqual(phrasesOf(ordered), ["下一个 09:00", "4 个会话在运行", "项目未信任"]);
  assert.equal(ordered.tone, "warn");
});

// ── 规则 11–13（环境 / 展开行） ──────────────────────────────────────────────

test("rule 12: a stale IM gateway is warn and visible, while stopped/running say nothing", () => {
  const stale = summarizeCollapsed(input({ environment: { projectTrust: "not-required", imGateway: "stale" } }));
  assert.equal(stale.tone, "warn");
  assert.ok(phrasesOf(stale).includes("IM 网关异常"), stale.text);

  const staleEnvLine = lineOf(summarizeExpanded(input({
    environment: { projectTrust: "not-required", imGateway: "stale" },
  })), "environment");
  assert.ok(staleEnvLine, "stale must produce an environment line");
  assert.equal(staleEnvLine.tone, "warn");
  assert.ok(staleEnvLine.value.includes("IM 网关异常"), staleEnvLine.value);

  for (const imGateway of ["stopped", "running"]) {
    const summary = summarizeCollapsed(input({ environment: { projectTrust: "not-required", imGateway } }));
    assert.ok(!summary.text.includes("IM 网关"), `${imGateway}: ${summary.text}`);
    const lines = summarizeExpanded(input({ environment: { projectTrust: "not-required", imGateway } }));
    assert.equal(lineOf(lines, "environment"), null, imGateway);
  }
});

test("rule 13: an all-green environment has no line, and an available update is muted info", () => {
  const green = summarizeExpanded(input({
    automation: automation({ total: 0 }),
    environment: { projectTrust: "trusted", imGateway: "running" },
    updateAvailable: false,
  }));
  assert.equal(lineOf(green, "environment"), null);
  assert.deepEqual(green.map((line) => line.id), ["runtime"], "no automation line without tasks");

  const updateEnv = lineOf(summarizeExpanded(input({ updateAvailable: true })), "environment");
  assert.ok(updateEnv, "updateAvailable must produce an environment line");
  assert.equal(updateEnv.tone, "muted");
  assert.ok(updateEnv.value.includes("有可用更新"), updateEnv.value);

  const summary = summarizeCollapsed(input({ updateAvailable: true }));
  assert.notEqual(summary.tone, "warn", "an update is not a fault");
  assert.ok(phrasesOf(summary).includes("有可用更新"), summary.text);
});
