import assert from "node:assert/strict";
import test from "node:test";

const {
  PROJECTION_LIMITS,
  projectControlEvent,
  projectControlReceipt,
  projectCost,
  projectStatus,
  projectStopReceipt,
  redactSubagentText,
  stripAbsolutePaths,
} = await import("./subagent-control-projection.ts");

/**
 * 投影层的单测。这里**不需要** bus / 扩展 / 网络：输入是 `pi-subagents` 的真实回包
 * 形状（照 `src/extension/rpc.js` 的 `dataFromToolResult()` / `pingData()` /
 * `subagent-cost.d.ts` 抄的），输出必须是「可以过网络」的那一份。
 *
 * 三条被反复断言的纪律：绝对路径一律 `<path>` 或整个字段消失、白名单外的字段丢失、
 * 数字非有限值归 0。
 */

const SESSION_FILE = "/Users/me/.pi/agent/sessions/--proj--/2026-11-05T00-00-00-000Z_abc.jsonl";
const ASYNC_DIR = "/Users/me/.pi/agent/sessions/--proj--/parent/run-3/async";

function usage(overrides = {}) {
  return { input: 10, output: 20, cacheRead: 3, cacheWrite: 4, cost: 0.5, turns: 2, ...overrides };
}

// ── redactSubagentText ───────────────────────────────────────────────────────

test("redactSubagentText replaces absolute paths and keeps short text intact", () => {
  const text = "Status file not found for async run in /Users/me/.pi/agent/sessions/--proj--/run-3";
  const redacted = redactSubagentText(text);
  assert.equal(redacted, "Status file not found for async run in <path>");
  assert.ok(!redacted.includes("/Users/"));
});

test("redactSubagentText leaves path-free text byte-identical", () => {
  assert.equal(redactSubagentText("Async run r1 is running"), "Async run r1 is running");
  assert.equal(redactSubagentText(""), "");
  assert.equal(redactSubagentText(undefined), "");
  assert.equal(redactSubagentText(42), "");
});

test("redactSubagentText truncates to PROJECTION_LIMITS.text and honors an explicit cap", () => {
  const long = "x".repeat(PROJECTION_LIMITS.text + 100);
  assert.equal(redactSubagentText(long).length, PROJECTION_LIMITS.text);
  assert.equal(redactSubagentText(long, 10), "x".repeat(10));
  // Windows 与 UNC 路径也要被剥掉
  assert.equal(stripAbsolutePaths("at C:\\Users\\me\\sessions\\run-3"), "at <path>");
});

// ── stripAbsolutePaths：R4-F3 的实测表 + 反例 ────────────────────────────────
//
// 0.8.190 的实现是 `/(?:[A-Za-z]:)?[\\/][^\s"']{8,}/g`：尾段短于 8 字符的路径
// （`/tmp/x`、`/a/b` —— 也就是 `ENOENT: open '/tmp/x'` 的最短形态）整段留下，
// 而 `50/50/50/50` 这种分数线又被吃成 `50<path>`。下面这张表把两边都钉住。

test("stripAbsolutePaths: 泄漏侧 —— 每一条都必须变成 <path>", () => {
  const leaks = [
    // 长路径（旧实现也是对的，这里防回归）
    ["/Users/me/.pi/agent/auth.json", "读取 /Users/me/.pi/agent/auth.json 失败", "读取 <path> 失败"],
    // 短路径：旧实现整段保留（F3 的主体）
    ["/tmp/x", "ENOENT: open '/tmp/x'", "ENOENT: open '<path>'"],
    ["/a/b", "at /a/b", "at <path>"],
    // Windows
    ["C:\\Users\\me\\a", "at C:\\Users\\me\\a", "at <path>"],
    // `~/` 与 `../`：旧实现只吃掉前缀，留了半段（`~<path>` / `..<path>`）
    ["~/pi-cwd-x/secret.txt", "见 ~/pi-cwd-x/secret.txt", "见 <path>"],
    ["../../etc/passwd", "读 ../../etc/passwd", "读 <path>"],
    // 中文文案里的全角冒号后面紧跟路径（中文错误文案的常态）
    ["路径：/tmp/x", "路径：/tmp/x", "路径：<path>"],
  ];
  for (const [label, input, expected] of leaks) {
    // `expected` 已经把"标签不能留在输出里"编码进去了（每一行的 expected 都不含它），
    // 所以这里不再补一句 `!includes(label)`：那是一句在每个数据行上都由前一句完全覆盖
    // 的冗余断言（审计 R6-F12），只是让"这行到底测了什么"更难读。
    assert.equal(stripAbsolutePaths(input), expected, label);
  }
});

test("stripAbsolutePaths: 误伤侧 —— 纯数字分数 / 日期 / URL / 中文 / markdown 链接", () => {
  const keep = [
    // 纯数字「分数线」：旧实现把 `50/50/50/50` 吃成 `50<path>`
    ["50/50/50/50", "ratio 50/50/50/50"],
    ["1/2", "half = 1/2"],
    ["2026/11/07", "基准 2026/11/07"],
    // URL：旧实现会把路径段吃掉（`https://host<path>`）
    ["https://example.com/guide/intro", "见 https://example.com/guide/intro"],
    // 中文（没有路径前缀）
    ["中文/说明/续", "中文/说明/续"],
    // markdown 链接（目标是 URL）
    ["[docs](https://example.com/a/b)", "see [docs](https://example.com/a/b)"],
  ];
  for (const [label, input] of keep) {
    assert.equal(stripAbsolutePaths(input), input, `${label} 必须逐字保留`);
  }
});

test("stripAbsolutePaths: 尾部标点原样保留，不吞句子", () => {
  assert.equal(stripAbsolutePaths("see (/tmp/x)."), "see (<path>).");
  assert.equal(stripAbsolutePaths("open /tmp/x, then retry"), "open <path>, then retry");
  assert.equal(stripAbsolutePaths("at /tmp/x."), "at <path>.");
});

test("stripAbsolutePaths: 已知取舍 —— 相对路径不脱敏（记在这里，不是意外）", () => {
  // 相对路径和「除法 / 比值」在纯文本里无法区分；服务端泄漏的是绝对路径。
  assert.equal(stripAbsolutePaths("a/b/c"), "a/b/c");
  assert.equal(stripAbsolutePaths("./x/y"), "./x/y");
});

// ── cost ─────────────────────────────────────────────────────────────────────

test("projectCost strips children[].sessionFile and normalizes every usage counter", () => {
  const projected = projectCost({
    version: 1,
    parent: usage(),
    children: [
      {
        label: "reviewer",
        agent: "reviewer",
        runId: "r1",
        usage: usage({ cost: "free", turns: Number.NaN }),
        sessionFile: SESSION_FILE,
        // 未知字段：上游将来加的路径字段必须默认丢弃，而不是默认下发
        futureArtifactPath: ASYNC_DIR,
      },
    ],
    childTotal: usage({ input: -5 }),
    total: usage(),
    unresolvedAsyncChildren: 2,
  });

  assert.doesNotMatch(JSON.stringify(projected), /\/Users\//);
  assert.equal(projected.children[0].sessionFile, undefined);
  assert.equal(projected.children[0].futureArtifactPath, undefined);
  assert.deepEqual(projected.children[0].usage, {
    input: 10, output: 20, cacheRead: 3, cacheWrite: 4, cost: 0, turns: 0,
  });
  // 负数 / 非数字 → 0（不是 NaN、也不是原值）
  assert.equal(projected.childTotal.input, 0);
  assert.equal(projected.unresolvedAsyncChildren, 2);
  assert.equal(projected.version, 1);
});

test("projectCost caps the children list and drops rows without a label", () => {
  const children = [];
  for (let i = 0; i < 30; i++) children.push({ label: `child-${i}`, usage: usage() });
  children.push({ agent: "no-label", usage: usage() });
  const projected = projectCost({ children });
  assert.equal(projected.children.length, PROJECTION_LIMITS.list);
  assert.ok(projected.children.every((child) => child.label.startsWith("child-")));
});

test("projectCost of a malformed payload is an all-zero report, never a throw", () => {
  const projected = projectCost(null);
  assert.deepEqual(projected, {
    version: 1,
    parent: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
    children: [],
    childTotal: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
    total: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
    unresolvedAsyncChildren: 0,
  });
});

// ── status ───────────────────────────────────────────────────────────────────

function statusPayload() {
  return {
    text: "1 active child; artifacts under /Users/me/.pi/agent/sessions/--proj--/run-3",
    details: {
      mode: "parallel",
      runId: "r1",
      toolCallId: "tool-9",
      asyncDir: ASYNC_DIR,
      // 内容字段：面板不需要，且体积不受控 —— 白名单之外，全部丢弃
      messages: [{ role: "user", content: "x".repeat(500) }],
      results: [
        {
          index: 0,
          agent: "reviewer",
          task: "review the diff",
          runId: "r1c0",
          sessionFile: SESSION_FILE,
          model: "gpt-5",
          thinking: "high",
          context: "fork",
          exitCode: 0,
          stopped: false,
          outputState: "present",
          finalOutput: "large output",
          usage: usage(),
        },
        {
          index: 1,
          agent: "tester",
          exitCode: -2,
          detached: true,
          error: `child session missing: ${SESSION_FILE}`,
          usage: usage({ output: "nope" }),
        },
      ],
    },
    fleet: {
      version: 1,
      totalActive: 2,
      omitted: 0,
      topLevelAsyncCapacity: { used: 2, limit: 4 },
      entries: [
        {
          key: "foreground:r1:0",
          agent: "reviewer",
          role: "review",
          model: "gpt-5",
          startedAt: 1_700_000_000_000,
          goal: `review ${SESSION_FILE}`,
          tokens: { input: 5, output: 6, total: 11, window: 200_000 },
        },
      ],
    },
    asyncSnapshot: {
      kind: "pi-subagents.async-status-snapshot",
      version: 1,
      generatedAt: 1_700_000_000_500,
      caps: { maxRuns: 8 },
      omitted: { runs: 0, children: 0, byteLimitExceeded: false },
      runs: [
        {
          id: "async-1",
          kind: "workflow",
          label: "review-sweep",
          state: "running",
          startedAt: 1_700_000_000_000,
          activity: { state: "running", currentTool: "bash", lastActivityAt: 1, turnCount: 3 },
          children: [
            { id: "async-1-c0", kind: "step", label: "s1", state: "running" },
            {
              id: "async-1-c1",
              kind: "step",
              label: "s2",
              state: "complete",
              hostStep: { kind: "host", state: "complete", report: SESSION_FILE },
            },
          ],
        },
      ],
    },
  };
}

test("projectStatus drops every absolute path field and every unknown field", () => {
  const { snapshot, text } = projectStatus(statusPayload());
  const serialized = JSON.stringify(snapshot);
  assert.doesNotMatch(serialized, /\/Users\//, "no absolute path may survive projection");
  assert.doesNotMatch(serialized, /sessions\/--proj--/, "no session dir fragment either");

  // 明确被剥掉的路径字段
  assert.equal(snapshot.asyncDir, undefined);
  assert.equal(snapshot.results[0].sessionFile, undefined);
  assert.equal(snapshot.results[0].futureArtifactPath, undefined);
  // 未在白名单里的内容字段
  assert.equal(snapshot.messages, undefined);
  assert.equal(snapshot.results[0].task, undefined);
  assert.equal(snapshot.results[0].finalOutput, undefined);
  // 有用字段还在
  assert.equal(snapshot.mode, "parallel");
  assert.equal(snapshot.runId, "r1");
  assert.equal(snapshot.toolCallId, "tool-9");
  assert.equal(snapshot.results.length, 2);
  assert.equal(snapshot.results[0].agent, "reviewer");
  assert.equal(snapshot.results[0].context, "fork");
  assert.equal(snapshot.results[1].detached, true);
  // 文案：路径已替换，仍保留可读性
  assert.match(text, /^1 active child; artifacts under <path>$/);
});

test("projectStatus normalizes usage and child error text", () => {
  const { snapshot } = projectStatus(statusPayload());
  assert.equal(snapshot.results[1].usage.output, 0);
  assert.equal(snapshot.results[0].usage.cost, 0.5);
  assert.equal(snapshot.results[1].error, "child session missing: <path>");
});

test("projectStatus keeps the fleet display rows but not their extra fields", () => {
  const { snapshot } = projectStatus(statusPayload());
  assert.equal(snapshot.fleet.totalActive, 2);
  assert.equal(snapshot.fleet.entries.length, 1);
  const entry = snapshot.fleet.entries[0];
  assert.equal(entry.key, "foreground:r1:0");
  assert.equal(entry.goal, "review <path>");
  assert.deepEqual(entry.tokens, { input: 5, output: 6, total: 11 });
  // 上游 fleet DTO 明确要求客户端忽略未知字段；我们直接不发
  assert.equal(entry.runId, undefined);
});

test("projectStatus caps async snapshot children and drops hostStep paths", () => {
  const payload = statusPayload();
  payload.asyncSnapshot.runs[0].children = Array.from({ length: 12 }, (_, i) => ({
    id: `child-${i}`,
    kind: "step",
    label: `step ${i}`,
    state: "running",
  }));
  const { snapshot } = projectStatus(payload);
  const run = snapshot.asyncSnapshot.runs[0];
  assert.equal(run.children.length, PROJECTION_LIMITS.children);
  assert.equal(run.id, "async-1");
  assert.equal(run.activity.currentTool, "bash");
  assert.equal(run.activity.lastActivityAt, undefined, "unlisted activity field dropped");
  assert.equal(snapshot.asyncSnapshot.caps, undefined, "caps is not forwarded");

  const withHostStep = projectStatus(statusPayload()).snapshot.asyncSnapshot.runs[0];
  assert.ok(!JSON.stringify(withHostStep).includes("/Users/"));
});

test("projectStatus of a malformed payload is an empty snapshot", () => {
  assert.deepEqual(projectStatus(undefined), { snapshot: { results: [] } });
  assert.deepEqual(projectStatus("nope"), { snapshot: { results: [] } });
});

// ── 回执 ─────────────────────────────────────────────────────────────────────

test("projectControlReceipt reads runId/deliveryStatus out of details.steering", () => {
  const receipt = projectControlReceipt({
    text: "steered",
    details: {
      runId: "r1",
      asyncDir: ASYNC_DIR,
      steering: {
        requestId: "req-1",
        state: "acknowledged",
        deliveryStatus: "queued",
        sourceRunId: "r1c0",
        targets: [{ index: 0, sessionFile: SESSION_FILE }],
      },
    },
  });
  assert.deepEqual(receipt, { ok: true, runId: "r1", deliveryStatus: "queued" });
  assert.doesNotMatch(JSON.stringify(receipt), /\/Users\//);
});

test("projectControlReceipt drops an unknown deliveryStatus instead of forwarding it", () => {
  const receipt = projectControlReceipt({ details: { runId: "r1", deliveryStatus: "maybe" } });
  assert.deepEqual(receipt, { ok: true, runId: "r1" });
});

test("projectStopReceipt keeps the acceptance state and drops asyncDir/previousState", () => {
  const receipt = projectStopReceipt({
    runId: "r1",
    asyncDir: ASYNC_DIR,
    previousState: "running",
    state: "stopping",
    childId: "child-1",
    message: `Stop requested for async run r1 (${ASYNC_DIR})`,
  });
  assert.deepEqual(receipt, { ok: true, runId: "r1", state: "stopping", childId: "child-1" });
});

// ── 事件 ─────────────────────────────────────────────────────────────────────

test("projectControlEvent strips asyncDir from a child-status payload", () => {
  const projected = projectControlEvent("childStatus", {
    type: "subagent.child-status",
    version: 1,
    runId: "async-1",
    childId: "child-2",
    status: "stopping",
    stepIndex: 3,
    agent: "reviewer",
    ts: 1_700_000_000_000,
    reason: "rpc",
    asyncDir: ASYNC_DIR,
  });
  assert.deepEqual(projected, {
    type: "subagent_control_event",
    event: "childStatus",
    runId: "async-1",
    childId: "child-2",
    status: "stopping",
    agent: "reviewer",
    stepIndex: 3,
    ts: 1_700_000_000_000,
  });
  assert.doesNotMatch(JSON.stringify(projected), /\/Users\//);
});

test("projectControlEvent keeps jobsChanged (payload is only { version: 1 })", () => {
  assert.deepEqual(projectControlEvent("jobsChanged", { version: 1 }), {
    type: "subagent_control_event",
    event: "jobsChanged",
  });
  assert.equal(projectControlEvent("childStatus", null), null);
  assert.equal(projectControlEvent("asyncComplete", "nope"), null);
});
