import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  MAX_AUDIT_LINE_BYTES,
  MAX_AUDIT_TOOLS,
  SUBAGENT_AUDIT_MAX_BYTES,
  UNNAMED_AGENT,
  appendSubagentAudit,
  buildSubagentAuditEntry,
  defaultSubagentAuditPath,
  formatSubagentAuditLine,
  resetSubagentAuditState,
  sanitizeAgentName,
  subagentAuditAction,
  subagentPolicyFromCeiling,
  subagentTaskCount,
} = await import("./subagent-audit.ts");

/**
 * The audit line's whole contract in one place. Field order is asserted, not just
 * membership: a new field (or a reordering) is a format change for whoever reads
 * `~/.pi/agent/subagent-audit.jsonl`, so it has to be a deliberate one.
 */
const ENTRY_KEYS = [
  "ts",
  "sessionId",
  "toolCallId",
  "action",
  "agent",
  "taskCount",
  "decision",
  "policy",
  "allowedTools",
];

const OPTIONAL_KEYS = ["truncatedTools", "denyExtensions", "piSubagents", "detail"];

function tempPath(name = "subagent-audit.jsonl") {
  return join(mkdtempSync(join(tmpdir(), "annovibe-subagent-audit-")), name);
}

function readLines(filePath) {
  return readFileSync(filePath, "utf8").split("\n").filter((line) => line !== "");
}

function ceilingView(overrides = {}) {
  return {
    mode: "dry-run",
    status: "dry-run",
    // `applied` is the box's `handle !== null`: the direct evidence that a
    // registration exists. Never implied by `status` — that is the R8-F1 bug.
    applied: false,
    allowedTools: ["bash", "read", "write"],
    ...overrides,
  };
}

test("buildSubagentAuditEntry emits exactly the whitelisted fields, in order", () => {
  resetSubagentAuditState();
  const entry = buildSubagentAuditEntry({
    sessionId: "01a19b36-0000-7000-8000-000000000000",
    toolCallId: "call_1",
    args: { agent: "worker", task: "do the thing" },
    ceiling: ceilingView(),
    now: new Date("2026-11-08T00:00:00.000Z"),
  });
  assert.deepEqual(Object.keys(entry), ENTRY_KEYS);
  assert.deepEqual(entry, {
    ts: "2026-11-08T00:00:00.000Z",
    sessionId: "01a19b36-0000-7000-8000-000000000000",
    toolCallId: "call_1",
    action: "single",
    agent: "worker",
    taskCount: 1,
    decision: "allowed",
    policy: "dry-run",
    allowedTools: ["bash", "read", "write"],
  });
});

test("optional fields appear only when they carry a value, always after allowedTools", () => {
  const entry = buildSubagentAuditEntry({
    sessionId: "s",
    toolCallId: "c",
    args: { agent: "worker", task: "x" },
    ceiling: ceilingView({ mode: "enforce", status: "registered", applied: true, version: "0.84.1" }),
    now: new Date(0),
  });
  assert.deepEqual(Object.keys(entry), [...ENTRY_KEYS, "piSubagents"]);
  assert.equal(entry.piSubagents, "0.84.1");
  assert.equal(entry.policy, "enforced");
  assert.ok(OPTIONAL_KEYS.includes("piSubagents"));
});

test("denyExtensions 只在为 true 时占一栏（未信任项目 → 子 agent 不继承扩展）", () => {
  const untrusted = buildSubagentAuditEntry({
    sessionId: "s",
    toolCallId: "c",
    args: { agent: "worker", task: "x" },
    ceiling: ceilingView({ mode: "enforce", status: "registered", applied: true, denyExtensions: true, version: "0.84.1" }),
    now: new Date(0),
  });
  // 顺序是格式承诺：它排在 truncatedTools 之后、piSubagents 之前。
  assert.deepEqual(Object.keys(untrusted), [...ENTRY_KEYS, "denyExtensions", "piSubagents"]);
  assert.equal(untrusted.denyExtensions, true);

  // 普通（已信任）情况不写这一栏：一行 512 字节的预算不该为默认值付钱，
  // 而“这一栏不在”不代表“扩展被允许”——那是 `policy` 说的。
  const trusted = buildSubagentAuditEntry({
    sessionId: "s",
    toolCallId: "c",
    args: { agent: "worker", task: "x" },
    ceiling: ceilingView({ mode: "enforce", status: "registered", applied: true, denyExtensions: false }),
    now: new Date(0),
  });
  assert.equal(Object.hasOwn(trusted, "denyExtensions"), false);
  // 完全没有 ceiling 时也不可能凭空出现。
  const unwired = buildSubagentAuditEntry({ sessionId: "s", toolCallId: "c", args: {}, now: new Date(0) });
  assert.equal(Object.hasOwn(unwired, "denyExtensions"), false);
});

test("payload text never reaches the file: only presence and counts are read", () => {
  resetSubagentAuditState();
  const filePath = tempPath();
  const args = {
    agent: "worker",
    task: "SECRET-task-body",
    prompt: "SECRET-prompt-body",
    message: "SECRET-message-body",
    tasks: [{ agent: "a1", task: "SECRET-nested-task" }],
  };
  appendSubagentAudit(
    buildSubagentAuditEntry({ sessionId: "s1", toolCallId: "c1", args, ceiling: ceilingView() }),
    { filePath },
  );
  // Same call, minus the top-level `agent`: the identifier now comes from the
  // task list, which is still a name and still not prose.
  appendSubagentAudit(
    buildSubagentAuditEntry({
      sessionId: "s1",
      toolCallId: "c2",
      args: { tasks: [{ agent: "a1", task: "SECRET-nested-task" }] },
      ceiling: ceilingView(),
    }),
    { filePath },
  );

  const raw = readFileSync(filePath, "utf8");
  assert.equal(raw.includes("SECRET"), false);
  const [first, second] = readLines(filePath).map((line) => JSON.parse(line));
  assert.equal(first.action, "parallel");
  assert.equal(first.agent, "worker");
  assert.equal(first.taskCount, 1);
  assert.equal(second.agent, "a1");
});

test("allowedTools is capped at 40 and says so", () => {
  const tools = Array.from({ length: MAX_AUDIT_TOOLS + 1 }, (_, index) => `tool${index}`);
  const entry = buildSubagentAuditEntry({
    sessionId: "s",
    toolCallId: "c",
    args: {},
    ceiling: ceilingView({ allowedTools: tools }),
  });
  assert.equal(entry.allowedTools.length, MAX_AUDIT_TOOLS);
  assert.equal(entry.truncatedTools, true);
});

test("a line over 512 bytes gets its tool list cut before anything else", () => {
  // 40 names of 40 characters: ~1.9 kB of JSON, so halving has to run more than once.
  const tools = Array.from({ length: MAX_AUDIT_TOOLS }, (_, index) => `t${index}`.padEnd(40, "x"));
  const entry = buildSubagentAuditEntry({
    sessionId: "01a19b36-0000-7000-8000-000000000000",
    toolCallId: "call_0123456789",
    args: { agent: "worker", task: "x" },
    ceiling: ceilingView({ allowedTools: tools }),
  });
  const line = formatSubagentAuditLine(entry);
  assert.ok(Buffer.byteLength(line, "utf8") <= MAX_AUDIT_LINE_BYTES, line);
  const parsed = JSON.parse(line);
  assert.ok(parsed.allowedTools.length < MAX_AUDIT_TOOLS);
  assert.equal(parsed.truncatedTools, true);
  assert.equal(parsed.detail, "truncated");
  // Never a free-text marker: the values stay inside their closed sets.
  assert.ok(["truncated", "audit_disabled"].includes(parsed.detail));
  assert.equal(parsed.agent, "worker");
});

test("action comes from key presence only", () => {
  assert.equal(subagentAuditAction({ action: "status" }), "status");
  assert.equal(subagentAuditAction({ action: "  " }), "other");
  assert.equal(subagentAuditAction({ workflow: true }), "workflow");
  assert.equal(subagentAuditAction({ workflow: "parallel", args: { tasks: [] } }), "workflow");
  assert.equal(subagentAuditAction({ tasks: [{ agent: "a" }] }), "parallel");
  assert.equal(subagentAuditAction({ chain: [{ agent: "a" }] }), "chain");
  assert.equal(subagentAuditAction({ agent: "a", task: "SECRET" }), "single");
  assert.equal(subagentAuditAction({ task: "SECRET" }), "single");
  assert.equal(subagentAuditAction({}), "other");
  assert.equal(subagentAuditAction(undefined), "other");
  assert.equal(subagentAuditAction("nonsense"), "other");
});

test("taskCount counts launch units and nothing else", () => {
  assert.equal(subagentTaskCount({ tasks: [{}, {}, {}] }, "parallel"), 3);
  assert.equal(subagentTaskCount({ chain: [{}, {}] }, "chain"), 2);
  assert.equal(subagentTaskCount({ agent: "a", task: "x" }, "single"), 1);
  // A workflow script's children are knowable to the script alone: 0, not a guess.
  assert.equal(subagentTaskCount({ workflow: true }, "workflow"), 0);
  assert.equal(subagentTaskCount({ action: "guide" }, "status"), 0);
  assert.equal(subagentTaskCount(undefined, "other"), 0);
});

test("an illegal or missing agent name is sanitized, never free text", () => {
  assert.equal(sanitizeAgentName("worker-1"), "worker-1");
  assert.equal(sanitizeAgentName("../../etc/passwd"), ".._.._etc_passwd");
  assert.equal(sanitizeAgentName("bad name\nwith newline"), "bad_name_with_newline");
  assert.equal(sanitizeAgentName(""), UNNAMED_AGENT);
  assert.equal(sanitizeAgentName("！！"), UNNAMED_AGENT);
  assert.equal(sanitizeAgentName(undefined), UNNAMED_AGENT);
  assert.equal(sanitizeAgentName(42), UNNAMED_AGENT);
  assert.equal(Buffer.byteLength(sanitizeAgentName("a".repeat(200))), 64);
  // The sentinel itself must survive the identifier filter: `firstAgentName()` hands
  // us exactly this string, and without the special case it became `unnamed`, so
  // `jq 'select(.agent=="(unnamed)")'` missed every normal nameless row (R8-F5).
  assert.equal(sanitizeAgentName(UNNAMED_AGENT), UNNAMED_AGENT);
  assert.equal(
    buildSubagentAuditEntry({ sessionId: "s", toolCallId: "c", args: {} }).agent,
    UNNAMED_AGENT,
    "a nameless call and the audit-disabled marker must agree on one spelling",
  );
  // `(` is outside pi-subagents' identifier set, so sanitization can never *produce*
  // the sentinel — that is what keeps it usable as a filter.
  assert.notEqual(sanitizeAgentName("(unnamed)!"), UNNAMED_AGENT);
});

test("policy is a closed set and never claims enforcement it cannot prove", () => {
  const allowed = ["enforced", "dry-run", "not-synced", "too-old", "unavailable", "failed", "off"];
  const cases = [
    [null, "off"],
    [ceilingView({ mode: "off", status: "off", allowedTools: [] }), "off"],
    [ceilingView({ mode: "dry-run", status: "idle" }), "dry-run"],
    [ceilingView({ mode: "enforce", status: "registered", applied: true }), "enforced"],
    // The reload window (R8-F1): the runtime still says `registered` because the
    // runtime object outlives `dispose()`, but no handle exists. `enforced` here
    // would describe a fail-open as a constraint, and `allowedTools` is whatever the
    // last sync computed — which is exactly the combination that must be impossible.
    [ceilingView({ mode: "enforce", status: "registered", applied: false }), "not-synced"],
    [ceilingView({ mode: "enforce", status: "too-old" }), "too-old"],
    [ceilingView({ mode: "enforce", status: "unavailable" }), "unavailable"],
    [ceilingView({ mode: "enforce", status: "failed" }), "failed"],
    // enforce mode, nothing registered yet: "not yet" is not "enforced", and it is
    // not "the runtime cannot do this" either (`unavailable` would send a reader to
    // reinstall a package that is fine).
    [ceilingView({ mode: "enforce", status: "idle" }), "not-synced"],
  ];
  for (const [view, expected] of cases) {
    const policy = subagentPolicyFromCeiling(view);
    assert.ok(allowed.includes(policy), `${policy} is outside the closed set`);
    assert.equal(policy, expected);
  }
});

test("the size cap stops appending and leaves one closed-set marker", () => {
  resetSubagentAuditState();
  const filePath = tempPath();
  // Already past the cap — as if an earlier process had been busy for months.
  writeFileSync(filePath, "x".repeat(SUBAGENT_AUDIT_MAX_BYTES + 16));
  const entry = buildSubagentAuditEntry({ sessionId: "s", toolCallId: "c", args: {}, ceiling: ceilingView() });
  appendSubagentAudit(entry, { filePath });
  appendSubagentAudit(entry, { filePath });
  appendSubagentAudit(entry, { filePath });

  const appended = readFileSync(filePath, "utf8").slice(SUBAGENT_AUDIT_MAX_BYTES + 16);
  const lines = appended.split("\n").filter((line) => line !== "");
  assert.equal(lines.length, 1, "exactly one marker line, then silence");
  const marker = JSON.parse(lines[0]);
  assert.equal(marker.detail, "audit_disabled");
  assert.equal(marker.agent, UNNAMED_AGENT, "marker and normal rows share one spelling");
  assert.equal(marker.policy, "off");
  assert.equal(marker.action, "other");
});

test("a write failure is swallowed: no throw, one warning", () => {
  resetSubagentAuditState();
  const dir = mkdtempSync(join(tmpdir(), "annovibe-subagent-audit-ro-"));
  mkdirSync(join(dir, "locked"), { recursive: true });
  chmodSync(join(dir, "locked"), 0o500);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    const entry = buildSubagentAuditEntry({ sessionId: "s", toolCallId: "c", args: {}, ceiling: ceilingView() });
    assert.doesNotThrow(() => appendSubagentAudit(entry, { filePath: join(dir, "locked", "audit.jsonl") }));
    assert.doesNotThrow(() => appendSubagentAudit(entry, { filePath: join(dir, "locked", "audit.jsonl") }));
  } finally {
    console.warn = originalWarn;
    chmodSync(join(dir, "locked"), 0o700);
  }
  // Audit is best-effort: warn once per process, then stay quiet.
  assert.equal(warnings.length, 1);
});

test("the default path follows PI_CODING_AGENT_DIR", () => {
  const previous = process.env.PI_CODING_AGENT_DIR;
  const dir = mkdtempSync(join(tmpdir(), "annovibe-subagent-audit-dir-"));
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    assert.equal(defaultSubagentAuditPath(), join(dir, "subagent-audit.jsonl"));
    // The directory is created on demand; the append itself must not need it to exist.
    appendSubagentAudit(
      buildSubagentAuditEntry({ sessionId: "s", toolCallId: "c", args: {}, ceiling: ceilingView() }),
      { filePath: join(dir, "nested", "deeper", "audit.jsonl") },
    );
    assert.equal(readLines(join(dir, "nested", "deeper", "audit.jsonl")).length, 1);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});

test("every written line is one JSON object per line, within the byte budget", () => {
  resetSubagentAuditState();
  const filePath = tempPath();
  const cases = [
    { args: { agent: "worker", task: "x" }, ceiling: ceilingView() },
    { args: { tasks: [{ agent: "a" }, { agent: "b" }] }, ceiling: ceilingView({ mode: "off", status: "off", allowedTools: [] }) },
    { args: { action: "guide" }, ceiling: ceilingView({ mode: "enforce", status: "registered" }) },
  ];
  for (const item of cases) {
    appendSubagentAudit(
      buildSubagentAuditEntry({ sessionId: "s", toolCallId: "c", ...item }),
      { filePath },
    );
  }
  const lines = readLines(filePath);
  assert.equal(lines.length, cases.length);
  for (const line of lines) {
    assert.ok(Buffer.byteLength(line, "utf8") <= MAX_AUDIT_LINE_BYTES);
    const parsed = JSON.parse(line);
    assert.deepEqual(Object.keys(parsed).slice(0, ENTRY_KEYS.length), ENTRY_KEYS);
    assert.equal(typeof parsed.ts, "string");
    assert.equal(parsed.decision, "allowed");
  }
});

/**
 * Task B — `get_state.subagentCeiling`. Kept in this file because the audit line
 * and the panel read the *same* policy table; a split would let them drift.
 */
const { createSubagentCeilingBox, sanitizeCeilingReason, subagentCeilingSnapshot } = await import(
  "./subagent-ceiling-extension.ts"
);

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

test("subagentCeilingSnapshot: null box means 'not wired', and it stays null", () => {
  assert.equal(subagentCeilingSnapshot(null), null);
});

test("subagentCeilingSnapshot: dry-run reports a policy, a count, and no tool list", async () => {
  const box = createSubagentCeilingBox({
    getActiveToolNames: () => ["read", "bash"],
    resolveProjectTrusted: () => true,
    deps: { mode: "dry-run" },
  });
  await box.sync();
  const snapshot = subagentCeilingSnapshot(box);
  assert.deepEqual(snapshot, {
    mode: "dry-run",
    status: "dry-run",
    allowedTools: 2,
    allowsRead: true,
    denyExtensions: false,
    applied: false,
  });
  assert.equal(typeof snapshot.allowedTools, "number");
});

test("subagentCeilingSnapshot: an enforce box that registered says registered", async () => {
  const box = createSubagentCeilingBox({
    getActiveToolNames: () => ["read", "bash"],
    resolveProjectTrusted: () => true,
    deps: {
      mode: "enforce",
      status: () => packageStatus(),
      loadModule: async () => ({ registerSubagentCapabilityCeiling: () => ({ update: () => {}, dispose: () => {} }) }),
    },
  });
  box.attachSessionId("session-1");
  await box.sync();
  assert.deepEqual(subagentCeilingSnapshot(box), {
    mode: "enforce",
    status: "registered",
    allowedTools: 2,
    allowsRead: true,
    denyExtensions: false,
    applied: true,
  });
});

test("subagentCeilingSnapshot: a broken loader is visible as failed, and its path is stripped", async () => {
  const box = createSubagentCeilingBox({
    getActiveToolNames: () => ["read"],
    deps: {
      mode: "enforce",
      status: () => packageStatus(),
      loadModule: async () => {
        throw new Error("Cannot find module '/Users/someone/.pi/agent/npm/node_modules/pi-subagents/bundle/capability-ceiling.js'");
      },
    },
  });
  box.attachSessionId("session-1");
  await box.sync();
  const snapshot = subagentCeilingSnapshot(box);
  assert.equal(snapshot.status, "failed");
  assert.equal(snapshot.allowedTools, 1);
  // The whole point: a load failure must be visible, and the reason must not leak a path.
  assert.equal(snapshot.reason, "unknown");
  assert.equal(JSON.stringify(snapshot).includes("Users"), false);
});

test("subagentCeilingSnapshot: only closed-set reasons pass through", () => {
  assert.equal(sanitizeCeilingReason("not-installed"), "not-installed");
  assert.equal(sanitizeCeilingReason("below-0.83.1"), "below-min-version");
  assert.equal(sanitizeCeilingReason("ENOENT: /home/x/.pi/agent/settings.json"), "unknown");
  assert.equal(sanitizeCeilingReason(undefined), undefined);
  assert.equal(sanitizeCeilingReason(""), undefined);
});
