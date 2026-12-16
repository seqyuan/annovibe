import assert from "node:assert/strict";
import test from "node:test";

const { classifyApiPath, __testing, hasBearerCredential, hasInternalToken, internalTokenFailureStatus } =
  await import("./api-auth.ts");

function reqWith(headers) {
  return new Request("http://localhost/", { headers });
}

test("classifies public paths", () => {
  assert.equal(classifyApiPath("/login"), "public");
  assert.equal(classifyApiPath("/icon.svg"), "public");
  assert.equal(classifyApiPath("/api/auth/login"), "public");
  assert.equal(classifyApiPath("/api/auth/status"), "public");
});

test("gateway-only paths are exact matches", () => {
  assert.equal(classifyApiPath("/api/im/turn"), "gateway");
  assert.equal(classifyApiPath("/api/im/cancel"), "gateway");
  assert.equal(classifyApiPath("/api/im/projects"), "gateway");
});

test("gateway channel does not leak to lookalike paths", () => {
  assert.equal(classifyApiPath("/api/im/turn-anything"), "session");
  assert.equal(classifyApiPath("/api/im/turn/extra"), "session");
  assert.equal(classifyApiPath("/api/imtx/turn"), "session");
});

test("IM config/routes owned by the browser require a session cookie", () => {
  // Regression lock: this route used to be exempt from authentication.
  assert.equal(classifyApiPath("/api/im/gateway-token"), "session");
  assert.equal(classifyApiPath("/api/im/project"), "session");
  assert.equal(classifyApiPath("/api/im/session-ids"), "session");
  assert.equal(classifyApiPath("/api/im/gateway-status"), "session");
  // 侧栏工作台状态条的探针：读的是本机信任状态与 IM 网关，不是公开信息。
  assert.equal(classifyApiPath("/api/workbench/status"), "session");
  // 定时任务的四个路由（C4）：同样是浏览器持有的 `session` 类 —— 任务里有 prompt 与 cwd，
  // 能改 schedule / 能“立即运行”，所以它们一分也不许落到 public / gateway。
  // 最后一条是防前缀放宽：`run/extra` 不能被某个“`/api/automations/…/run` 前缀 → 某个特权类”
  // 的规则吞掉；它只能落回默认的 fail-closed 分支。
  assert.equal(classifyApiPath("/api/automations"), "session");
  assert.equal(classifyApiPath("/api/automations/abc"), "session");
  assert.equal(classifyApiPath("/api/automations/abc/run"), "session");
  assert.equal(classifyApiPath("/api/automations/abc/run/extra"), "session");
});

// ── 子 agent 观察层的两条路径（docs/tech-debt.md §21 item 1） ────────────────
//
// 原来的断言只有 `=== "session"` 一句，而 `classifyApiPath()` 的**默认分支**就是
// `session`（fail closed）—— 它区分不了"分类正确"和"根本没被考虑过"：把两条路由
// 从门禁里整个漏掉，那条测试照样绿。所以除了返回值，还要钉住"它不在任何豁免集合里、
// 也不在任何前缀通道下"。

const SUBAGENT_SESSION_PATHS = [
  "/api/sessions/0f7e1c1a-1234-4abc-9def-0123456789ab/subagents",
  "/api/sessions/0f7e1c1a-1234-4abc-9def-0123456789ab/subagents/9d14247a-93cd-4590-9135-d6af9fdd82c3",
];

test("subagent run listing and drill-down both require a session cookie", () => {
  // Disk-only reads of a session's subagent runs: never public, never gateway.
  for (const path of SUBAGENT_SESSION_PATHS) {
    assert.equal(classifyApiPath(path), "session", path);
    // 末尾斜杠不能改变分类（`stripTrailingSlashes()` 那条规则的端到端确认）。
    assert.equal(classifyApiPath(`${path}/`), "session", `${path}/`);
  }
});

test("subagent paths are in no exempt set and under no prefix channel", () => {
  // 前缀通道只有两个（internal / memory）；这里独立复述一遍，而不是从
  // `classifyApiPath()` 的结果反推，否则等于自己证明自己。
  const prefixChannels = ["/api/internal", "/api/memory"];
  for (const path of SUBAGENT_SESSION_PATHS) {
    assert.equal(__testing.PUBLIC_PATHS.has(path), false, `${path} 不是 public`);
    assert.equal(__testing.GATEWAY_PATHS.has(path), false, `${path} 不是 gateway`);
    for (const prefix of prefixChannels) {
      const underPrefix = path === prefix || path.startsWith(`${prefix}/`);
      assert.equal(underPrefix, false, `${path} 不在 ${prefix} 前缀通道下`);
    }
  }
  // 精确集合的内容也要能看见（不是"空集合所以恒不命中"）。
  assert.equal(__testing.PUBLIC_PATHS.has("/api/auth/login"), true);
  assert.equal(__testing.GATEWAY_PATHS.has("/api/im/turn"), true);
});

// ── 模型向导的目录默认值路由（添加路径是安全变更，AGENTS.md）────────────────
// 与子 agent 路径同样的强断言：默认分支就是 session，只钉返回值区分不了
// 「分类正确」和「根本没被考虑过」——同时钉住不在任何豁免集合 / 前缀通道下。
test("models-config catalog-defaults requires a session cookie and sits in no exempt channel", () => {
  const path = "/api/models-config/catalog-defaults";
  assert.equal(classifyApiPath(path), "session");
  assert.equal(classifyApiPath(`${path}/`), "session");
  assert.equal(__testing.PUBLIC_PATHS.has(path), false);
  assert.equal(__testing.GATEWAY_PATHS.has(path), false);
  for (const prefix of ["/api/internal", "/api/memory"]) {
    assert.equal(path === prefix || path.startsWith(`${prefix}/`), false, `${path} 不在 ${prefix} 前缀通道下`);
  }
});

test("models visibility route requires a session cookie and sits in no exempt channel", () => {
  const path = "/api/models/visibility";
  assert.equal(classifyApiPath(path), "session");
  assert.equal(classifyApiPath(`${path}/`), "session");
  assert.equal(__testing.PUBLIC_PATHS.has(path), false);
  assert.equal(__testing.GATEWAY_PATHS.has(path), false);
  for (const prefix of ["/api/internal", "/api/memory"]) {
    assert.equal(path === prefix || path.startsWith(`${prefix}/`), false, `${path} 不在 ${prefix} 前缀通道下`);
  }
  // 它也是 /api/models 的子路径：不能被某条“/api/models*”的宽前缀误归到别的类。
  assert.equal(classifyApiPath("/api/models/visibility/extra"), "session");
});

test("a `/api/sessions` prefix rule must not swallow lookalike paths", () => {
  // 仓库里 `/api/sessions/*` **没有**前缀规则：子路径与它的所有近亲都落在 fail-closed
  // 的 `session`。值钱的地方是反向：谁将来加一条宽前缀规则（`path.startsWith(
  // "/api/sessions")` → 某个特权类），`/api/sessionsfoo/…` 会第一批被误吞。
  const lookalikes = [
    "/api/sessionsfoo/0f7e1c1a-1234-4abc-9def-0123456789ab/subagents",
    "/api/sessions-other/0f7e1c1a-1234-4abc-9def-0123456789ab/subagents",
    "/api/session/0f7e1c1a-1234-4abc-9def-0123456789ab/subagents",
    "/api/api/sessions/0f7e1c1a-1234-4abc-9def-0123456789ab/subagents",
  ];
  for (const path of lookalikes) {
    assert.equal(classifyApiPath(path), "session", `${path} 仍是 fail-closed 的 session`);
    assert.equal(__testing.PUBLIC_PATHS.has(path), false, path);
    assert.equal(__testing.GATEWAY_PATHS.has(path), false, path);
  }
  // 而真正的子路径必须与这些近亲**同处一类**：把真路径单独放宽成 public，会让
  // 上面这句与这句分叉，测试变红。
  assert.equal(
    classifyApiPath(lookalikes[0]),
    classifyApiPath(SUBAGENT_SESSION_PATHS[0]),
    "近亲与真路径的分类必须一致（不存在只为真路径开的特权分支）",
  );
});

test("internal and memory prefixes are scoped", () => {
  assert.equal(classifyApiPath("/api/internal/runtime"), "internal");
  assert.equal(classifyApiPath("/api/internal"), "internal");
  assert.equal(classifyApiPath("/api/internalx/runtime"), "session");
  assert.equal(classifyApiPath("/api/memory/promote"), "memory");
  assert.equal(classifyApiPath("/api/memoryx/promote"), "session");
});

test("unknown API paths fall back to session (fail closed)", () => {
  assert.equal(classifyApiPath("/api/nope"), "session");
  assert.equal(classifyApiPath("/api"), "session");
  assert.equal(classifyApiPath(""), "session");
});

test("trailing slashes do not change the classification", () => {
  assert.equal(classifyApiPath("/api/im/turn/"), "gateway");
  assert.equal(classifyApiPath("/api/auth/status/"), "public");
  assert.equal(classifyApiPath("/api/internal/runtime/"), "internal");
  assert.equal(classifyApiPath("/login///"), "public");
});

test("debug-models is no longer public", () => {
  assert.equal(classifyApiPath("/api/debug-models"), "session");
});

test("bearer credential detection", () => {
  assert.equal(hasBearerCredential(reqWith({ authorization: "Bearer abc123" })), true);
  assert.equal(hasBearerCredential(reqWith({ authorization: "bearer abc123" })), true);
  assert.equal(hasBearerCredential(reqWith({ authorization: "Bearer   abc123  " })), true);
  assert.equal(hasBearerCredential(reqWith({})), false);
  assert.equal(hasBearerCredential(reqWith({ authorization: "Bearer" })), false);
  assert.equal(hasBearerCredential(reqWith({ authorization: "Bearer    " })), false);
  assert.equal(hasBearerCredential(reqWith({ authorization: "Basic abc123" })), false);
  assert.equal(hasBearerCredential(reqWith({ authorization: "abc123" })), false);
});

test("internal token requires a configured environment secret", () => {
  const previous = process.env.ANNOVIBE_INTERNAL_TOKEN;
  try {
    delete process.env.ANNOVIBE_INTERNAL_TOKEN;
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "secret" })), false);
    assert.equal(internalTokenFailureStatus(reqWith({ "x-annovibe-internal-token": "secret" })), 401);
    assert.equal(internalTokenFailureStatus(reqWith({})), 401);

    process.env.ANNOVIBE_INTERNAL_TOKEN = "   ";
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "" })), false);

    process.env.ANNOVIBE_INTERNAL_TOKEN = "secret-token";
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "secret-token" })), true);
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "secret-tokeX" })), false);
    assert.equal(hasInternalToken(reqWith({ "x-annovibe-internal-token": "secret" })), false);
    assert.equal(hasInternalToken(reqWith({})), false);
    assert.equal(internalTokenFailureStatus(reqWith({})), 401);
    assert.equal(internalTokenFailureStatus(reqWith({ "x-annovibe-internal-token": "secret-tokeX" })), 403);
    assert.equal(internalTokenFailureStatus(reqWith({ "x-annovibe-internal-token": "secret-token" })), null);
  } finally {
    if (previous === undefined) delete process.env.ANNOVIBE_INTERNAL_TOKEN;
    else process.env.ANNOVIBE_INTERNAL_TOKEN = previous;
  }
});

// ── `/api/smoke/*` 探针 ────────────────────────────────────────────────────
//
// 这些路由在进程内直接 new 一个 `AgentSessionWrapper`（prompt-admission 会真的走
// prompt 准入，sse-image-budget 会真的走事件投影），models-config-diagnostic 还会临时
// 改写 `PI_CODING_AGENT_DIR`。它们只有 `ANNOVIBE_ENABLE_SMOKE=1`
// 时才存在，但那**不是**认证：冒烟开关一旦在生产被打开，唯一挡住匿名调用者的就是这里
// 的 fail-closed `session`。所以每条都钉住"不在任何豁免集合、不在任何前缀通道下"。
const SMOKE_PROBE_PATHS = [
  "/api/smoke/prompt-admission",
  "/api/smoke/sse-image-budget",
  "/api/smoke/models-config-diagnostic",
];

test("smoke probes require a session cookie and sit in no exempt channel", () => {
  const prefixChannels = ["/api/internal", "/api/memory"];
  for (const path of SMOKE_PROBE_PATHS) {
    assert.equal(classifyApiPath(path), "session", path);
    assert.equal(classifyApiPath(`${path}/`), "session", `${path}/`);
    assert.equal(__testing.PUBLIC_PATHS.has(path), false, path);
    assert.equal(__testing.GATEWAY_PATHS.has(path), false, path);
    for (const prefix of prefixChannels) {
      const underPrefix = path === prefix || path.startsWith(`${prefix}/`);
      assert.equal(underPrefix, false, `${path} 不在 ${prefix} 前缀通道下`);
    }
  }
});
