/**
 * API integration smoke: credential matrix, file/skills write boundaries, and
 * the Host/Origin gate. Complements the lib unit tests, which cannot exercise
 * `proxy.ts` or a route end to end.
 *
 *   npm run build          # the script starts `next start`
 *   npm run test:api
 *
 * Everything runs against a throwaway agent dir under os.tmpdir(); the real
 * `~/.pi/agent` is never touched. Port 31299 (API_SMOKE_PORT overrides).
 */
import bcrypt from "bcryptjs";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.API_SMOKE_PORT || 31299);
const INTERNAL_TOKEN = "test-internal-token";
const GATEWAY_TOKEN = "test-gateway-token";
const PASSWORD = "test-pass";
const BASE_HOST = `127.0.0.1:${PORT}`;

const report = [];
function check(name, ok, detail = "") {
  ok = Boolean(ok);
  report.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` | ${detail}` : ""}`);
}

function rawRequest({ method = "GET", path, headers = {}, body, timeout = 15000 }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        method,
        path,
        headers: {
          host: BASE_HOST,
          ...headers,
          ...(payload ? { "content-length": String(payload.length) } : {}),
        },
        timeout,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode, headers: res.headers, text });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error(`timeout ${method} ${path}`)));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Bind a throwaway listener on an ephemeral port, read the port and close it.
 * Anything sent there afterwards is a guaranteed ECONNREFUSED — more portable
 * than a hard-coded port (busy on CI and dev machines) and more stable than
 * `:1` (a low port really can be listening, e.g. under some containers).
 */
function closedPort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const sandbox = mkdtempSync(join(tmpdir(), "annovibe-api-"));
if (!sandbox.startsWith(tmpdir())) {
  throw new Error(`refusing to run outside ${tmpdir()}: ${sandbox}`);
}

// 凭据 / 技能 / 会话 / models.json 都住在 agentDir；**工作区必须在它外面**。
// 起因：`lib/file-access.ts` 的 `isAgentDirTarget()` 把整个 agent 目录划成「不是工作区」
// （auth.json / web-auth.json / models.json 在里面）。fixture 项目原本就放在 agentDir 下，
// 那样 15q/15t/19d–19f 会「因为路径被拒而通过」—— 断言还在，验证的东西已经换了。
const agentDir = join(sandbox, "agent");
mkdirSync(agentDir, { recursive: true });
const cwd = join(sandbox, "cwd");
// Two extra project dirs with *different* project settings (15t): 用来断言 `?cwd=` 的缓存/设置
// 互不污染。两个目录都在允许根里（各自是 annovibe-projects.json 的注册项目）。
const settingsCwdA = join(sandbox, "settings-a");
const settingsCwdB = join(sandbox, "settings-b");
const skillDir = join(agentDir, "skills", "demo");
const outsideFile = join(sandbox, "outside.txt");
const skillFile = join(skillDir, "SKILL.md");
const authFile = join(agentDir, "web-auth.json");

mkdirSync(cwd, { recursive: true });
mkdirSync(join(settingsCwdA, ".pi"), { recursive: true });
mkdirSync(join(settingsCwdB, ".pi"), { recursive: true });
mkdirSync(skillDir, { recursive: true });
mkdirSync(join(agentDir, "im"), { recursive: true });
writeFileSync(outsideFile, "not a skill\n");
writeFileSync(
  skillFile,
  "---\nname: demo\ndescription: api smoke fixture skill\n---\n\n# demo\n",
  "utf8",
);
writeFileSync(
  authFile,
  JSON.stringify({ enabled: true, passwordHash: bcrypt.hashSync(PASSWORD, 10) }, null, 2),
  { mode: 0o600 },
);
writeFileSync(join(agentDir, "im", "gateway.json"), JSON.stringify({ token: GATEWAY_TOKEN }), { mode: 0o600 });
writeFileSync(
  join(agentDir, "models.json"),
  JSON.stringify(
    {
      providers: {
        alpha: {
          api: "openai-completions",
          baseUrl: "https://example.invalid/v1",
          apiKey: "fixture-a",
          models: [{ id: "alpha-fast", name: "Alpha Fast" }],
        },
        // 15t 需要第二个可选项：两个项目各自 enabledModels / defaultModel 指向不同的模型。
        beta: {
          api: "openai-completions",
          baseUrl: "https://example.invalid/v1",
          apiKey: "fixture-b",
          models: [{ id: "beta-slow", name: "Beta Slow" }],
        },
      },
    },
    null,
    2,
  ),
);
writeFileSync(
  join(agentDir, "annovibe-projects.json"),
  JSON.stringify({
    version: 2,
    manualOrder: false,
    projects: {
      [cwd]: { cwd, name: "api-smoke" },
      [settingsCwdA]: { cwd: settingsCwdA, name: "settings-a" },
      [settingsCwdB]: { cwd: settingsCwdB, name: "settings-b" },
    },
  }),
);
// 15t 的项目级设置：默认模型 + enabledModels 都不同（`.pi/settings.json` 只在项目被信任后
// 才由 SettingsManager 读取，见 15t 里的 POST /api/project-trust）。
writeFileSync(
  join(settingsCwdA, ".pi", "settings.json"),
  JSON.stringify({ defaultProvider: "alpha", defaultModel: "alpha-fast", enabledModels: ["alpha/*"] }, null, 2),
);
writeFileSync(
  join(settingsCwdB, ".pi", "settings.json"),
  JSON.stringify({ defaultProvider: "beta", defaultModel: "beta-slow", enabledModels: ["beta/*"] }, null, 2),
);

// 15w–15z：定时任务端点的 fixture。两条任务：一条被 `lastStatus: "running"` 占住（15z 的
// ALREADY_RUNNING），一条空闲（15y 的 PATCH 用）。`nextRunAt: null` 是故意的：即使 runner
// 意外启动，`selectDueTasks()` 也不会选中它们（§3 规则 3）。
const runningAutomationTaskId = "0f0a1c2e-0000-4000-8000-000000000001";
const idleAutomationTaskId = "0f0a1c2e-0000-4000-8000-000000000002";
{
  const automationStamp = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const automationBase = {
    cwd,
    prompt: "把昨天的提交与失败用例汇总成三段",
    schedule: { type: "interval", minutes: 60 },
    tools: "read-only",
    state: "active",
    sessionId: null,
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: null,
    lastErrorCode: null,
    consecutiveFailures: 0,
    createdAt: automationStamp,
    updatedAt: automationStamp,
    recentRuns: [],
  };
  writeFileSync(
    join(agentDir, "automations.json"),
    JSON.stringify(
      {
        version: 1,
        tasks: [
          { ...automationBase, id: runningAutomationTaskId, name: "运行中的任务", lastStatus: "running", lastRunAt: automationStamp },
          { ...automationBase, id: idleAutomationTaskId, name: "空闲任务" },
        ],
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
}

// Three minimal legal sessions so the pagination checks have something to page.
const encodedCwd = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
const sessionsDir = join(agentDir, "sessions", encodedCwd);
mkdirSync(sessionsDir, { recursive: true });
// Ids are kept: 18k forks the *root* message (`parentId: null`) of the first one.
const fixtureSessionIds = [];
for (let i = 0; i < 3; i += 1) {
  const id = randomUUID();
  fixtureSessionIds.push(id);
  const stamp = new Date(Date.now() - i * 1000).toISOString();
  const entries = [
    { type: "session", version: 3, id, timestamp: stamp, cwd },
    { type: "model_change", id: randomUUID().slice(0, 8), parentId: null, timestamp: stamp, provider: "alpha", modelId: "alpha-fast" },
    { type: "message", id: randomUUID().slice(0, 8), parentId: null, timestamp: stamp, message: { role: "user", content: `api smoke session ${i}` } },
  ];
  writeFileSync(
    join(sessionsDir, `${stamp.replace(/[:.]/g, "-")}_${id}.jsonl`),
    entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
  );
}

// --- fixtures for the fork / in-session-branch contracts (R1) ---
// Written straight into the throwaway session dir, in the same format the SDK
// parses (`lib/session-reader.ts`): header → model_change → messages, every
// message carrying its real `parentId` chain.
function writeSessionFixture(id, isoStamp, entries) {
  const file = join(sessionsDir, `${isoStamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
  writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return file;
}

// Linear session. Forking at the *last* entry makes the route go through
// `createBranchedSession(entry.parentId)` (the real history path) instead of
// the "empty session before the first message" shortcut.
const forkSessionId = randomUUID();
const forkStamp = new Date(Date.now() - 10_000).toISOString();
const forkModelEntryId = randomUUID().slice(0, 8);
const forkUserEntryId = randomUUID().slice(0, 8);
const forkAssistantEntryId = randomUUID().slice(0, 8);
writeSessionFixture(forkSessionId, forkStamp, [
  { type: "session", version: 3, id: forkSessionId, timestamp: forkStamp, cwd },
  { type: "model_change", id: forkModelEntryId, parentId: null, timestamp: forkStamp, provider: "alpha", modelId: "alpha-fast" },
  { type: "message", id: forkUserEntryId, parentId: forkModelEntryId, timestamp: forkStamp, message: { role: "user", content: "fork me" } },
  {
    type: "message",
    id: forkAssistantEntryId,
    parentId: forkUserEntryId,
    timestamp: forkStamp,
    message: {
      role: "assistant",
      content: [{ type: "text", text: "forked answer" }],
      provider: "alpha",
      model: "alpha-fast",
      timestamp: Date.now() - 9_000,
    },
  },
]);

// 15ao 的 fixture：**两条** `session_info`（历史遗留的改名竞态文件就是这个形状）。
// 读侧的三个实现（`extractSessionNameFromTail` / `sessionNameFromSkeletons` /
// `getSessionNameFromEntries`）都依赖「最新一条赢」，而这条语义只写在注释里 ——
// 用数据钉住，SDK 或读侧逻辑变卦时探针会红。
const doubleNameSessionId = randomUUID();
const doubleNameStamp = new Date(Date.now() - 25_000).toISOString();
const doubleNameModelEntryId = randomUUID().slice(0, 8);
const doubleNameUserEntryId = randomUUID().slice(0, 8);
const doubleNameFirstInfoId = randomUUID().slice(0, 8);
writeSessionFixture(doubleNameSessionId, doubleNameStamp, [
  { type: "session", version: 3, id: doubleNameSessionId, timestamp: doubleNameStamp, cwd },
  { type: "model_change", id: doubleNameModelEntryId, parentId: null, timestamp: doubleNameStamp, provider: "alpha", modelId: "alpha-fast" },
  { type: "message", id: doubleNameUserEntryId, parentId: doubleNameModelEntryId, timestamp: doubleNameStamp, message: { role: "user", content: "renamed twice" } },
  { type: "session_info", id: doubleNameFirstInfoId, parentId: doubleNameUserEntryId, timestamp: doubleNameStamp, name: "first-title" },
  { type: "session_info", id: randomUUID().slice(0, 8), parentId: doubleNameFirstInfoId, timestamp: doubleNameStamp, name: "second-title" },
]);

// Two assistant entries sharing one `parentId`: `?leafId=` must pick the branch.
const branchSessionId = randomUUID();
const branchStamp = new Date(Date.now() - 20_000).toISOString();
const branchModelEntryId = randomUUID().slice(0, 8);
const branchUserEntryId = randomUUID().slice(0, 8);
const branchLeafAId = randomUUID().slice(0, 8);
const branchLeafBId = randomUUID().slice(0, 8);
writeSessionFixture(branchSessionId, branchStamp, [
  { type: "session", version: 3, id: branchSessionId, timestamp: branchStamp, cwd },
  { type: "model_change", id: branchModelEntryId, parentId: null, timestamp: branchStamp, provider: "alpha", modelId: "alpha-fast" },
  { type: "message", id: branchUserEntryId, parentId: branchModelEntryId, timestamp: branchStamp, message: { role: "user", content: "branch question" } },
  {
    type: "message",
    id: branchLeafAId,
    parentId: branchUserEntryId,
    timestamp: branchStamp,
    message: { role: "assistant", content: [{ type: "text", text: "answer A" }], provider: "alpha", model: "alpha-fast", timestamp: 1 },
  },
  {
    type: "message",
    id: branchLeafBId,
    parentId: branchUserEntryId,
    timestamp: branchStamp,
    message: { role: "assistant", content: [{ type: "text", text: "answer B" }], provider: "alpha", model: "alpha-fast", timestamp: 2 },
  },
]);

// 23a–23c: deferred media 的块索引契约。`deferMedia=1` 只剥 tool-result 里的内联图片，
// **不改变块索引**（AGENTS：`lib/context-deferral.ts` 的不变量），`/media?blockIndex=`
// 必须能用同一个索引取回原 base64。三类形状一起钉：块在 content 里的位置、payload 形状、
// 以及「不带 deferMedia 时 data 还在」的反向对照。
const mediaSessionId = randomUUID();
const mediaStamp = new Date(Date.now() - 30_000).toISOString();
const mediaModelEntryId = randomUUID().slice(0, 8);
const mediaUserEntryId = randomUUID().slice(0, 8);
const mediaCallEntryId = randomUUID().slice(0, 8);
const mediaResultEntryId = randomUUID().slice(0, 8);
const MEDIA_TOOL_CALL_ID = "call-media";
// 一个 1x1 透明 PNG：足够小、内容可断言，且不是任何库会「修正」的乱码。
const MEDIA_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
writeSessionFixture(mediaSessionId, mediaStamp, [
  { type: "session", version: 3, id: mediaSessionId, timestamp: mediaStamp, cwd },
  { type: "model_change", id: mediaModelEntryId, parentId: null, timestamp: mediaStamp, provider: "alpha", modelId: "alpha-fast" },
  { type: "message", id: mediaUserEntryId, parentId: mediaModelEntryId, timestamp: mediaStamp, message: { role: "user", content: "look at this screenshot" } },
  {
    type: "message",
    id: mediaCallEntryId,
    parentId: mediaUserEntryId,
    timestamp: mediaStamp,
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: MEDIA_TOOL_CALL_ID, name: "screenshot", arguments: {} }],
      provider: "alpha",
      model: "alpha-fast",
      timestamp: Date.now() - 29_000,
    },
  },
  {
    type: "message",
    id: mediaResultEntryId,
    parentId: mediaCallEntryId,
    timestamp: mediaStamp,
    message: {
      role: "toolResult",
      toolCallId: MEDIA_TOOL_CALL_ID,
      toolName: "screenshot",
      content: [
        { type: "text", text: "captured" },
        { type: "image", mimeType: "image/png", data: MEDIA_BASE64 },
      ],
    },
  },
]);

// 26a–26c: DELETE 的重挂契约（债务 § 的 P1-5）。
// 删除一个会话会把直接子会话的 `parentSession` 指向被删会话的父级；旧实现用
// `writeFileSync(childPath, 整份内容)` 重写 —— `open("w")` 先截断，崩在中间就留下
// 截断的会话文件（侧栏显示 orphaned），且与正在跑的 child 抢写。三件事一起钉：
// 只改首行（正文逐字节不变）、孤儿兄弟文件一个字节都不动、删根会话时子会话的
// `parentSession` 键消失（而不是留下悬空路径）。
const reparentStamp = new Date(Date.now() - 40_000).toISOString();
const sessionFilePathFor = (id, stamp) => join(sessionsDir, `${stamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
const reparentGrandId = randomUUID();
const reparentParentId = randomUUID();
const reparentChildId = randomUUID();
const reparentSiblingId = randomUUID();
const reparentGrandPath = sessionFilePathFor(reparentGrandId, reparentStamp);
const reparentParentPath = sessionFilePathFor(reparentParentId, reparentStamp);
const reparentChildPath = sessionFilePathFor(reparentChildId, reparentStamp);
const reparentSiblingPath = sessionFilePathFor(reparentSiblingId, reparentStamp);
const REPARENT_CHILD_BODY = [
  { type: "message", id: "rep-child-1", parentId: null, timestamp: reparentStamp, message: { role: "user", content: "child message" } },
  { type: "message", id: "rep-child-2", parentId: "rep-child-1", timestamp: reparentStamp, message: { role: "assistant", content: [{ type: "text", text: "child answer" }], provider: "alpha", model: "alpha-fast" } },
];
writeFileSync(reparentGrandPath, `${JSON.stringify({ type: "session", version: 3, id: reparentGrandId, timestamp: reparentStamp, cwd })}\n`);
writeFileSync(reparentParentPath, `${JSON.stringify({ type: "session", version: 3, id: reparentParentId, timestamp: reparentStamp, cwd, parentSession: reparentGrandPath })}\n`);
writeFileSync(
  reparentChildPath,
  `${JSON.stringify({ type: "session", version: 3, id: reparentChildId, timestamp: reparentStamp, cwd, parentSession: reparentParentPath })}\n`
    + REPARENT_CHILD_BODY.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
);
writeFileSync(reparentSiblingPath, `${JSON.stringify({ type: "session", version: 3, id: reparentSiblingId, timestamp: reparentStamp, cwd, parentSession: reparentGrandPath })}\n`);
// 会话文件默认是 0o666 & ~umask；重写必须保住它，不能悄悄变成 0o600。
chmodSync(reparentChildPath, 0o664);

// A root session whose only child points at it: deleting it must DROP the key.
const reparentRootId = randomUUID();
const reparentRootChildId = randomUUID();
const reparentRootPath = sessionFilePathFor(reparentRootId, reparentStamp);
const reparentRootChildPath = sessionFilePathFor(reparentRootChildId, reparentStamp);
writeFileSync(reparentRootPath, `${JSON.stringify({ type: "session", version: 3, id: reparentRootId, timestamp: reparentStamp, cwd })}\n`);
writeFileSync(reparentRootChildPath, `${JSON.stringify({ type: "session", version: 3, id: reparentRootChildId, timestamp: reparentStamp, cwd, parentSession: reparentRootPath })}\n`);

let child = null;
let serverLog = "";

/**
 * Fail fast when the port is already taken.
 *
 * This is not paranoia: `next start` on a busy port exits, and the script then
 * talked to whatever was already listening — once against a live managed
 * instance whose agent dir it then wrote fixtures into (including deleting
 * `web-auth.json`, which briefly left that instance answering `/api/sessions`
 * without a credential). Refusing to run is the only safe behaviour.
 */
async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once("error", (error) => {
      reject(new Error(
        `port ${port} is already in use (${error.code}) — refusing to run the API smoke against a foreign server. `
        + "Pick another with API_SMOKE_PORT=<port>.",
      ));
    });
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve()));
  });
}

function startServer(extraEnv = {}) {
  return new Promise((resolve, reject) => {
    serverLog = "";
    child = spawn(process.execPath, ["node_modules/.bin/next", "start", "-p", String(PORT)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(PORT),
        PI_CODING_AGENT_DIR: agentDir,
        ANNOVIBE_INTERNAL_TOKEN: INTERNAL_TOKEN,
        // 15w–15z 的 `automations.json` fixture 里有一条 `lastStatus: "running"` 的任务。
        // runner 一旦启动，启动自愈（窗口 0，§6.1）会立刻把它收成 `interrupted`，15z 就再也
        // 测不到 ALREADY_RUNNING 了。关掉 tick 不影响被测的东西：`POST …/run` 自己 claim，
        // 不依赖 scheduler（这也就是“人工触发”与“定时触发”走同一条 claim 路径的含义）。
        ANNOVIBE_AUTOMATION_RUNNER: "0",
        // `/api/smoke/*` answers 404 without this. It is off by default *because a
        // published build must not expose probes*; this server is a throwaway one with
        // its own agent dir, and the routes are `session` class (cookie-gated), so
        // turning it on here is what lets 15aa catch a probe that silently broke.
        ANNOVIBE_ENABLE_SMOKE: "1",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const collect = (chunk) => {
      serverLog += chunk.toString();
      if (serverLog.length > 20000) serverLog = serverLog.slice(-20000);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("exit", (code) => {
      if (code !== null && code !== 0) reject(new Error(`next start exited with ${code}\n${serverLog}`));
    });

    const deadline = Date.now() + 60000;
    const poll = async () => {
      if (Date.now() > deadline) {
        reject(new Error(`server did not become ready in 60s\n${serverLog}`));
        return;
      }
      try {
        const res = await rawRequest({ path: "/api/auth/status" });
        if (res.status === 200) resolve();
        else setTimeout(poll, 500);
      } catch {
        setTimeout(poll, 500);
      }
    };
    poll();
  });
}

async function restartServer(extraEnv = {}) {
  await assertPortFree(PORT);
  await startServer(extraEnv);
}

async function stopServer() {
  if (!child) return;
  const proc = child;
  child = null;
  await new Promise((resolve) => {
    proc.once("exit", resolve);
    proc.kill("SIGTERM");
    setTimeout(() => {
      proc.kill("SIGKILL");
      resolve();
    }, 5000).unref();
  });
}

function cookieFrom(setCookie) {
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return raw?.split(";")[0] ?? "";
}

try {
  await assertPortFree(PORT);
  await startServer();

  const login = await rawRequest({
    method: "POST",
    path: "/api/auth/login",
    headers: { "content-type": "application/json" },
    body: { password: PASSWORD },
  });
  const cookie = cookieFrom(login.headers["set-cookie"]);
  check("login issues a session cookie", login.status === 200 && cookie.includes("annovibe-auth"), `${login.status} ${cookie.slice(0, 20)}`);
  check(
    "HTTP login omits cookie Secure",
    !/;\s*Secure/i.test(String(login.headers["set-cookie"])),
    String(login.headers["set-cookie"]).slice(0, 80),
  );

  const noAuth = (path, extraHeaders = {}, method = "GET", body) =>
    rawRequest({ method, path, headers: extraHeaders, body });
  // `timeout` is opt-in: starting an AgentSession (fork below) takes longer than
  // the 15s default because extensions/skills are loaded before the command runs.
  const withCookie = (path, extraHeaders = {}, method = "GET", body, timeout) =>
    rawRequest({
      method,
      path,
      headers: { cookie, ...extraHeaders },
      body,
      ...(timeout ? { timeout } : {}),
    });

  // --- credential matrix: request metadata must never grant access ---
  check("1 no cookie GET /api/sessions -> 401", (await noAuth("/api/sessions")).status === 401);
  check(
    "2 Host: localhost GET /api/im/gateway-token -> 401",
    (await noAuth("/api/im/gateway-token", { host: `localhost:${PORT}` })).status === 401,
  );
  check(
    "3 Host: localhost POST /api/im/turn without bearer -> 401",
    (await noAuth("/api/im/turn", { host: `localhost:${PORT}`, "content-type": "application/json" }, "POST", {})).status === 401,
  );
  check(
    "4 X-Forwarded-For: 127.0.0.1 POST /api/im/turn -> 401",
    (
      await noAuth(
        "/api/im/turn",
        { "x-forwarded-for": "127.0.0.1", "content-type": "application/json" },
        "POST",
        {},
      )
    ).status === 401,
  );
  check(
    "5 Host: localhost PATCH /api/im/project -> 401",
    (await noAuth("/api/im/project", { host: `localhost:${PORT}`, "content-type": "application/json" }, "PATCH", {})).status === 401,
  );
  check(
    "6 Host: localhost POST /api/memory/promote -> 401",
    (await noAuth("/api/memory/promote", { host: `localhost:${PORT}`, "content-type": "application/json" }, "POST", {})).status === 401,
  );
  check(
    "7 correct bearer GET /api/im/projects -> 200",
    (await noAuth("/api/im/projects", { authorization: `Bearer ${GATEWAY_TOKEN}` })).status === 200,
  );
  check(
    "8 wrong bearer GET /api/im/projects -> 401",
    (await noAuth("/api/im/projects", { authorization: "Bearer nope" })).status === 401,
  );
  check(
    "9 internal token GET /api/internal/runtime -> 200",
    (await noAuth("/api/internal/runtime", { "x-annovibe-internal-token": INTERNAL_TOKEN })).status === 200,
  );
  check("10 no credential GET /api/internal/runtime -> 401", (await noAuth("/api/internal/runtime")).status === 401);

  // --- Host / Origin gate ---
  // ADR-0005: with a password set, the Host allow-list is no longer forced, so a
  // custom domain works with zero configuration and the request is stopped by the
  // credential instead of by 403. These four checks pin both halves.
  check(
    "11a Host: annovibe.example.cn + no credential -> 401 (Host relaxed, credential decides)",
    (await noAuth("/api/sessions", { host: "annovibe.example.cn" })).status === 401,
  );
  check(
    "11b Host: annovibe.example.cn + cookie -> 200 (custom domain, zero configuration)",
    (await withCookie("/api/sessions", { host: "annovibe.example.cn" })).status === 200,
  );
  check(
    "11c Host: annovibe.example.cn on a public path -> 200",
    (await noAuth("/api/auth/status", { host: "annovibe.example.cn" })).status === 200,
  );
  check(
    "12 cross-site Origin -> 403 even with a cookie",
    (
      await withCookie("/api/sessions", {
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
      })
    ).status === 403,
  );
  check(
    "12b Origin https + X-Forwarded-Proto https -> 200 without ANNOVIBE_TRUST_PROXY_HEADERS (TLS behind a proxy)",
    (
      await withCookie("/api/sessions", {
        origin: "https://annovibe.example.cn",
        "sec-fetch-site": "same-origin",
        host: "annovibe.example.cn",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "annovibe.example.cn",
      })
    ).status === 200,
  );
  check(
    "12c Origin https without any forwarded proto still -> 403 (the comparison is not disabled)",
    (
      await withCookie("/api/sessions", {
        origin: "https://annovibe.example.cn",
        "sec-fetch-site": "same-origin",
        host: "annovibe.example.cn",
      })
    ).status === 403,
  );

  // --- skills write boundary (membership allow-list, not a path prefix) ---
  const outsideWrite = await withCookie(
    "/api/skills",
    { "content-type": "application/json" },
    "PATCH",
    { cwd, filePath: outsideFile, disableModelInvocation: true },
  );
  let outsideBody = {};
  try { outsideBody = JSON.parse(outsideWrite.text); } catch { /* keep empty */ }
  check(
    "13 PATCH /api/skills outside the loaded set -> 403",
    outsideWrite.status === 403 && /not a skill loaded/.test(String(outsideBody.error ?? "")),
    outsideWrite.text.slice(0, 80),
  );

  const skillWrite = await withCookie(
    "/api/skills",
    { "content-type": "application/json" },
    "PATCH",
    { cwd, filePath: skillFile, disableModelInvocation: true },
  );
  const skillText = readFileSync(skillFile, "utf8");
  check(
    "14 PATCH /api/skills on a loaded SKILL.md -> 200 and frontmatter only",
    skillWrite.status === 200 && skillText.includes("disable-model-invocation: true") && skillText.includes("name: demo"),
    `${skillWrite.status} ${skillWrite.text.slice(0, 80)}`,
  );

  // --- skills PATCH refuses an unsafe frontmatter shape (409, closed-set code) ---
  const badShapeDir = join(agentDir, "skills", "badshape");
  mkdirSync(badShapeDir, { recursive: true });
  const badShapeFile = join(badShapeDir, "SKILL.md");
  const badShapeContent =
    "---\nname: badshape\ndescription: api smoke fixture with a non-scalar toggle value\ndisable-model-invocation: [yes]\n---\n\n# badshape\n";
  writeFileSync(badShapeFile, badShapeContent, "utf8");
  const badShapeWrite = await withCookie(
    "/api/skills",
    { "content-type": "application/json" },
    "PATCH",
    { cwd, filePath: badShapeFile, disableModelInvocation: true },
  );
  let badShapeBody = {};
  try { badShapeBody = JSON.parse(badShapeWrite.text); } catch { /* keep empty */ }
  check(
    "14b PATCH /api/skills non-scalar frontmatter value -> 409 value-not-scalar, file untouched",
    badShapeWrite.status === 409 &&
      badShapeBody.code === "value-not-scalar" &&
      typeof badShapeBody.error === "string" && badShapeBody.error.length > 0 &&
      readFileSync(badShapeFile, "utf8") === badShapeContent,
    `${badShapeWrite.status} ${badShapeWrite.text.slice(0, 80)}`,
  );

  // --- PUT /api/soul refuses a dangling SOUL.md link (409 DANGLING_LINK, link survives) ---
  // The skills route cannot reach its DANGLING_LINK branch (the membership guard's
  // realpath fails first -> 403); soul/harness write directly, so this is the
  // reachable surface for the dangling-link contract.
  const soulPath = join(agentDir, "SOUL.md");
  const soulOriginal = existsSync(soulPath) ? readFileSync(soulPath, "utf8") : null;
  if (existsSync(soulPath)) rmSync(soulPath);
  symlinkSync(join(agentDir, "missing-soul-target.md"), soulPath);
  const danglingSoul = await withCookie(
    "/api/soul",
    { "content-type": "application/json" },
    "PUT",
    { content: "should not land\n" },
  );
  let danglingSoulBody = {};
  try { danglingSoulBody = JSON.parse(danglingSoul.text); } catch { /* keep empty */ }
  check(
    "14c PUT /api/soul dangling link -> 409 DANGLING_LINK, link not replaced, target not created",
    danglingSoul.status === 409 &&
      danglingSoulBody.code === "DANGLING_LINK" &&
      /dangling symbolic link/.test(String(danglingSoulBody.error ?? "")) &&
      lstatSync(soulPath).isSymbolicLink() &&
      !existsSync(join(agentDir, "missing-soul-target.md")),
    `${danglingSoul.status} ${danglingSoul.text.slice(0, 80)}`,
  );
  rmSync(soulPath);
  if (soulOriginal !== null) writeFileSync(soulPath, soulOriginal, "utf8");

  check("15 no cookie GET /api/debug-models -> 401", (await noAuth("/api/debug-models")).status === 401);

  // --- a diagnostic endpoint must not rebuild ModelRuntime on every request ---
  const debugFirst = await withCookie("/api/debug-models");
  const debugSecond = await withCookie("/api/debug-models");
  check(
    "15b debug-models caches its result for 60s",
    debugFirst.status === 200 &&
      debugFirst.headers["x-annovibe-cache"] === "miss" &&
      debugSecond.headers["x-annovibe-cache"] === "hit",
    `${debugFirst.status}/${debugFirst.headers["x-annovibe-cache"]} -> ${debugSecond.headers["x-annovibe-cache"]}`,
  );

  // --- IM config must not be persisted for a path that is not a project dir ---
  const badImCwd = await withCookie(
    "/api/im/project",
    { "content-type": "application/json" },
    "PATCH",
    { cwd: join(agentDir, "does-not-exist"), config: { enabled: false } },
  );
  check("15c PATCH /api/im/project with a missing cwd -> 400", badImCwd.status === 400, badImCwd.text.slice(0, 80));

  // --- session-list pagination (0.9) ---
  const pageOne = await withCookie(`/api/sessions?cwd=${encodeURIComponent(cwd)}&limit=1`);
  let pageOneBody = {};
  try { pageOneBody = JSON.parse(pageOne.text); } catch { /* keep empty */ }
  check(
    "15d limit=1 returns a page with total/hasMore",
    pageOne.status === 200
      && Array.isArray(pageOneBody.sessions)
      && pageOneBody.sessions.length === 1
      && pageOneBody.total >= 3
      && pageOneBody.hasMore === true
      && pageOneBody.limit === 1,
    `${pageOne.status} ${pageOne.text.slice(0, 100)}`,
  );

  const fullList = await withCookie(`/api/sessions?cwd=${encodeURIComponent(cwd)}`);
  let fullBody = {};
  try { fullBody = JSON.parse(fullList.text); } catch { /* keep empty */ }
  check(
    "15e no limit keeps the legacy full list",
    fullList.status === 200
      && Array.isArray(fullBody.sessions)
      && fullBody.sessions.length === fullBody.total
      && fullBody.hasMore === false,
    `${fullList.status} n=${fullBody.sessions?.length} total=${fullBody.total} hasMore=${fullBody.hasMore}`,
  );

  const badLimit = await withCookie(`/api/sessions?cwd=${encodeURIComponent(cwd)}&limit=abc`);
  check("15f invalid limit -> 400", badLimit.status === 400, `${badLimit.status}`);

  const pastEnd = await withCookie(`/api/sessions?cwd=${encodeURIComponent(cwd)}&limit=1&offset=9999`);
  let pastBody = {};
  try { pastBody = JSON.parse(pastEnd.text); } catch { /* keep empty */ }
  check(
    "15g offset past the end returns an empty page",
    pastEnd.status === 200
      && Array.isArray(pastBody.sessions)
      && pastBody.sessions.length === 0
      && pastBody.hasMore === false,
    `${pastEnd.status} ${pastEnd.text.slice(0, 80)}`,
  );

  // --- project picker is the intentional root-growth path, not a file-access root ---
  check("15h no cookie GET /api/projects/browse -> 401", (await noAuth("/api/projects/browse")).status === 401);
  check(
    "15i no cookie POST /api/models-config/discover -> 401",
    (
      await noAuth(
        "/api/models-config/discover",
        { "content-type": "application/json" },
        "POST",
        { baseUrl: "http://127.0.0.1:1" },
      )
    ).status === 401,
  );

  const browseParent = mkdtempSync(join(sandbox, "browse-parent-"));
  try {
    const createDir = () =>
      withCookie(
        "/api/projects/browse",
        { "content-type": "application/json" },
        "POST",
        { dir: browseParent, name: "smoke-new" },
      );

    const created = await createDir();
    let createdBody = {};
    try { createdBody = JSON.parse(created.text); } catch { /* keep empty */ }
    check(
      "15j POST /api/projects/browse creates one directory -> 200",
      created.status === 200
        && createdBody.ok === true
        && typeof createdBody.path === "string"
        && existsSync(join(browseParent, "smoke-new")),
      `${created.status} ${created.text.slice(0, 80)}`,
    );

    const browseList = await withCookie(`/api/projects/browse?dir=${encodeURIComponent(browseParent)}`);
    let browseListBody = {};
    try { browseListBody = JSON.parse(browseList.text); } catch { /* keep empty */ }
    check(
      "15k GET /api/projects/browse lists the new directory",
      browseList.status === 200
        && Array.isArray(browseListBody.directories)
        && browseListBody.directories.some((entry) => entry?.name === "smoke-new"),
      `${browseList.status} ${browseList.text.slice(0, 80)}`,
    );

    const duplicateDir = await createDir();
    check(
      "15l POST /api/projects/browse on an existing name -> 409",
      duplicateDir.status === 409,
      `${duplicateDir.status}`,
    );

    const nestedName = await withCookie(
      "/api/projects/browse",
      { "content-type": "application/json" },
      "POST",
      { dir: browseParent, name: "a/b" },
    );
    check("15m POST /api/projects/browse with a nested name -> 400", nestedName.status === 400, `${nestedName.status}`);

    const dotDotName = await withCookie(
      "/api/projects/browse",
      { "content-type": "application/json" },
      "POST",
      { dir: browseParent, name: ".." },
    );
    check("15n POST /api/projects/browse with name \"..\" -> 400", dotDotName.status === 400, `${dotDotName.status}`);

    // The picker is the intentional root-growth path (it bypasses the roots by
    // design), which also makes it the one API that could hand `/api/files` a
    // **parent** of the agent dir. `/api/files` refuses every path inside the
    // agent dir (`isAgentDirTarget()`), so accepting the project here would only
    // produce a dead tree plus a stream of 403s — the answer has to be 403 at
    // the moment the picker asks.
    const agentDirProject = await withCookie(
      "/api/projects",
      { "content-type": "application/json" },
      "POST",
      { cwd: agentDir },
    );
    check(
      "15y2 POST /api/projects with the agent dir -> 403",
      agentDirProject.status === 403,
      `${agentDirProject.status} ${agentDirProject.text.slice(0, 80)}`,
    );
  } finally {
    rmSync(browseParent, { recursive: true, force: true });
  }

  // --- discover: scheme and metadata-address contract ---
  const linkLocalDiscover = await withCookie(
    "/api/models-config/discover",
    { "content-type": "application/json" },
    "POST",
    { baseUrl: "http://169.254.169.254/v1" },
  );
  check(
    "15o POST /api/models-config/discover link-local metadata target -> 400",
    linkLocalDiscover.status === 400,
    `${linkLocalDiscover.status} ${linkLocalDiscover.text.slice(0, 80)}`,
  );

  const fileUrlDiscover = await withCookie(
    "/api/models-config/discover",
    { "content-type": "application/json" },
    "POST",
    { baseUrl: "file:///etc/passwd" },
  );
  check(
    "15p POST /api/models-config/discover file:// -> 400",
    fileUrlDiscover.status === 400,
    `${fileUrlDiscover.status} ${fileUrlDiscover.text.slice(0, 80)}`,
  );

  // --- /api/models?cwd= project boundary (P2-1) ---
  // 允许的 cwd：本次 smoke 已注册的临时项目目录（`cwd` 在 annovibe-projects.json + session cwd
  // 两处都出现过），因此不受本机 ~/.pi/agent 影响。只断言状态码与 `modelList` 的类型，
  // 不断言内容（受本机 models.json / 目录里可用凭据影响）。
  const modelsAllowed = await withCookie(`/api/models?cwd=${encodeURIComponent(cwd)}`);
  let modelsAllowedBody = {};
  try { modelsAllowedBody = JSON.parse(modelsAllowed.text); } catch { /* keep empty */ }
  check(
    "15q GET /api/models?cwd=<allowed project> -> 200 with a modelList array",
    modelsAllowed.status === 200 && Array.isArray(modelsAllowedBody.modelList),
    `${modelsAllowed.status} modelList=${
      Array.isArray(modelsAllowedBody.modelList) ? modelsAllowedBody.modelList.length : "missing"
    }`,
  );

  // 越界：真实存在、但既不是 session cwd 也不在项目注册表里的目录。
  // 用 sandbox 下的兄弟目录而不是 `/etc`，这样「允许根恰好是 /」的宿主也不会让断言失真。
  const outsideCwd = join(sandbox, "outside-project");
  mkdirSync(outsideCwd, { recursive: true });
  const modelsOutside = await withCookie(`/api/models?cwd=${encodeURIComponent(outsideCwd)}`);
  check(
    "15r GET /api/models?cwd=<existing dir outside the roots> -> 400",
    modelsOutside.status === 400,
    `${modelsOutside.status} ${modelsOutside.text.slice(0, 80)}`,
  );

  // 不存在：realpath 失败同样落到 400（与上面「越界」是两条不同的拒绝分支）。
  const missingCwd = join(sandbox, "no-such-project");
  const modelsMissing = await withCookie(`/api/models?cwd=${encodeURIComponent(missingCwd)}`);
  check(
    "15s GET /api/models?cwd=<missing dir> -> 400",
    modelsMissing.status === 400,
    `${modelsMissing.status} ${modelsMissing.text.slice(0, 80)}`,
  );

  // 隔离：两个 cwd 各有自己的 `.pi/settings.json`（信任后才生效），`GET /api/models?cwd=` 必须
  // 各自返回自己的 `defaultModel` / `modelList`（缓存键是 `agentDir\0cwd`）。全程离线、只看本机
  // 临时 agent dir 里的 models.json（两个 provider 都带内联 apiKey，所以两个模型都可见）。
  const trustA = await withCookie("/api/project-trust", { "content-type": "application/json" }, "POST", { cwd: settingsCwdA });
  const trustB = await withCookie("/api/project-trust", { "content-type": "application/json" }, "POST", { cwd: settingsCwdB });
  const modelsA = await withCookie(`/api/models?cwd=${encodeURIComponent(settingsCwdA)}`);
  const modelsB = await withCookie(`/api/models?cwd=${encodeURIComponent(settingsCwdB)}`);
  let modelsABody = {};
  let modelsBBody = {};
  try { modelsABody = JSON.parse(modelsA.text); } catch { /* keep empty */ }
  try { modelsBBody = JSON.parse(modelsB.text); } catch { /* keep empty */ }
  const keysOf = (body) => (Array.isArray(body.modelList) ? body.modelList.map((m) => `${m.provider}/${m.id}`) : []);
  const keysA = keysOf(modelsABody);
  const keysB = keysOf(modelsBBody);
  check(
    "15t GET /api/models?cwd=<A>/<B> keeps defaultModel and modelList per project (no cross-contamination)",
    modelsA.status === 200
      && modelsB.status === 200
      && modelsABody.defaultModel?.provider === "alpha"
      && modelsABody.defaultModel?.modelId === "alpha-fast"
      && modelsBBody.defaultModel?.provider === "beta"
      && modelsBBody.defaultModel?.modelId === "beta-slow"
      && keysA.includes("alpha/alpha-fast")
      && !keysA.includes("beta/beta-slow")
      && keysB.includes("beta/beta-slow")
      && !keysB.includes("alpha/alpha-fast"),
    `trust=${trustA.status}/${trustB.status} A=${modelsA.status}:${
      modelsABody.defaultModel?.provider ?? "?"
    }/${modelsABody.defaultModel?.modelId ?? "?"}[${keysA.join(",")}] B=${modelsB.status}:${
      modelsBBody.defaultModel?.provider ?? "?"
    }/${modelsBBody.defaultModel?.modelId ?? "?"}[${keysB.join(",")}]`,
  );

  // --- 15u/15v: workbench status probe (data minimisation as an assertion) ---
  // 侧栏状态条的端点：`session` 类（只要 cookie），且**只**吐闭集枚举 + 一个时间戳。
  // 这条与 `/api/automations` GET 相反 —— 那个端点是要返回 prompt 的（plan-v2 F17），
  // 所以"不包含 prompt"只适用于本端点，不要当成全局规矩。
  const workbenchAnonymous = await noAuth("/api/workbench/status");
  check(
    "15u GET /api/workbench/status without a cookie -> 401",
    workbenchAnonymous.status === 401,
    String(workbenchAnonymous.status),
  );

  const workbenchAuthed = await withCookie(`/api/workbench/status?cwd=${encodeURIComponent(cwd)}`);
  const workbenchBody = String(workbenchAuthed.text ?? "");
  check(
    "15v GET /api/workbench/status?cwd=<fixture> -> 200 without prompt/cwd/sessionId",
    workbenchAuthed.status === 200
      && !workbenchBody.includes("\"prompt\"")
      && !workbenchBody.includes("\"cwd\"")
      && !workbenchBody.includes("\"sessionId\""),
    `${workbenchAuthed.status} ${workbenchBody.slice(0, 120)}`,
  );

  // --- 15w–15z: automation endpoints (C4) ---
  // 三条口径：
  // - 401 / 200 的分界与别的浏览器端点一样（`session` 类，只看 cookie）；
  // - 15x 同时断言 `prompt` **在**响应里 —— plan-v2 §1-F17：`/api/workbench/status` 的
  //   “不含 prompt / cwd / sessionId”只适用于那个端点，照抄会把 `/api/automations` 变砖；
  // - 15z 需要一条“正在运行”的任务：见文件头的 automations.json fixture（那个一次性 agent dir
  //   里 runner 被 ANNOVIBE_AUTOMATION_RUNNER=0 关掉，否则启动自愈会把它收成 interrupted）。
  const automationCodeOf = (text) => {
    try { return JSON.parse(String(text ?? "")).code; } catch { return undefined; }
  };

  const automationsAnonymous = await noAuth("/api/automations");
  check(
    "15w GET /api/automations without a cookie -> 401",
    automationsAnonymous.status === 401,
    String(automationsAnonymous.status),
  );

  const automationsAuthed = await withCookie("/api/automations");
  const automationsBody = String(automationsAuthed.text ?? "");
  check(
    "15x GET /api/automations -> 200 with tasks+prompt and no session file path",
    automationsAuthed.status === 200
      && automationsBody.includes("\"tasks\"")
      && automationsBody.includes("\"prompt\"")
      && !automationsBody.includes("sessions/"),
    `${automationsAuthed.status} ${automationsBody.slice(0, 120)}`,
  );

  const badSchedulePatch = await withCookie(
    `/api/automations/${idleAutomationTaskId}`,
    { "content-type": "application/json" },
    "PATCH",
    { schedule: { type: "interval", minutes: 1 } },
  );
  check(
    "15y PATCH /api/automations/<seed> with minutes:1 -> 400 INVALID_SCHEDULE",
    badSchedulePatch.status === 400 && automationCodeOf(badSchedulePatch.text) === "INVALID_SCHEDULE",
    `${badSchedulePatch.status} code=${automationCodeOf(badSchedulePatch.text)}`,
  );

  const runRunningTask = await withCookie(`/api/automations/${runningAutomationTaskId}/run`, {}, "POST");
  check(
    "15z POST /api/automations/<running>/run -> 409 ALREADY_RUNNING",
    runRunningTask.status === 409 && automationCodeOf(runRunningTask.text) === "ALREADY_RUNNING",
    `${runRunningTask.status} code=${automationCodeOf(runRunningTask.text)}`,
  );

  // --- 15aa: the prompt-admission probe still admits and still rejects (tech-debt §27) ---
  // It hung for ever from pi 1.4 until 0.8.213: its fake session never called
  // `options.preflightResult()`, and `send({type:"prompt"})` awaits that callback. Nothing
  // noticed because the route was not in this script and the smoke flag was off here.
  const admissionStartedAt = Date.now();
  const admission = await withCookie("/api/smoke/prompt-admission");
  const admissionElapsedMs = Date.now() - admissionStartedAt;
  let admissionBody = {};
  try { admissionBody = JSON.parse(admission.text); } catch { /* keep empty */ }
  // The route bounds itself at 5 s and `rawRequest` gives up at 15 s — so a regression
  // shows up as a *failed check*, never as a hung script. Asserting the bound keeps the
  // name honest instead of aspirational.
  check(
    "15aa prompt-admission probe admits, rejects the second prompt and answers inside its 5 s bound",
    admission.status === 200
      && admissionBody.passed === true
      && admissionBody.secondWasBusy === true
      && admissionElapsedMs < 5_000,
    `${admission.status} ${admissionElapsedMs}ms ${admission.text.slice(0, 140)}`,
  );

  // --- 15ac: the admission window is fenced, not just the run after it ---
  // `send("prompt")` reserves the run and only then awaits navigation / model
  // selection. Stop (or a wrapper death) landing inside that window used to leave
  // the reservation intact, so `inner.prompt()` still ran. The probe holds the
  // navigation await open and cancels inside it; `started` is the half that
  // matters — a rejected send that still started the run is the same bug.
  check(
    "15ac abort inside the admission window rejects the send and never starts the prompt",
    admission.status === 200
      && admissionBody.abortFenceHeld === true
      && admissionBody.aborted?.started === false
      && admissionBody.aborted?.code === "PROMPT_ADMISSION_CANCELLED",
    `abort=${JSON.stringify(admissionBody.aborted)}`,
  );
  check(
    "15ac a wrapper destroyed inside the admission window never starts the prompt",
    admission.status === 200
      && admissionBody.destroyFenceHeld === true
      && admissionBody.destroyed?.started === false
      && admissionBody.destroyed?.code === "PROMPT_ADMISSION_CANCELLED",
    `destroy=${JSON.stringify(admissionBody.destroyed)}`,
  );

  // --- 15ad: destroying a wrapper releases the SDK's own resources ---
  // pi 1.4's `AgentSession.dispose()` aborts retry/compaction/bash and runs
  // `cleanupSessionResources()`, whose only registrant today closes the Codex
  // WebSocket. Unsubscribing alone left that socket open for the life of the
  // process. The second half is the containment: that cleanup raises an
  // AggregateError when a closer fails, and `session_detached` must still ship.
  check(
    "15ad destroy() disposes the SDK session exactly once",
    admission.status === 200
      && admissionBody.sdkDisposedOnce === true
      && admissionBody.disposeIdempotent === true
      && admissionBody.disposeCalls === 1,
    `disposeCalls=${admissionBody.disposeCalls} once=${admissionBody.sdkDisposedOnce} idempotent=${admissionBody.disposeIdempotent}`,
  );
  check(
    "15ad a throwing SDK dispose still delivers session_detached",
    admission.status === 200 && admissionBody.disposeThrowContained === true,
    `contained=${admissionBody.disposeThrowContained}`,
  );

  // --- 15ae: shell mode must not hand the host's secrets to a user command ---
  // The SDK's `getShellEnv()` is `{ ...process.env }`, and this server is started
  // with `ANNOVIBE_INTERNAL_TOKEN` in its env (see `startServer()`). Without the
  // sanitized operations wrapper, `!echo $ANNOVIBE_INTERNAL_TOKEN` prints the
  // token into the model context and the transcript.
  // The second half guards the fix's own regression: `getShellEnv()` also
  // prepends the SDK's managed `bin/` to PATH and is not exported, so a wrapper
  // that rebuilds env from `process.env` silently makes `pi` / `rg` unreachable.
  {
    const envSessionId = randomUUID();
    const envStamp = new Date(Date.now() - 45_000).toISOString();
    writeSessionFixture(envSessionId, envStamp, [
      { type: "session", version: 3, id: envSessionId, timestamp: envStamp, cwd },
      { type: "message", id: "env-probe-1", parentId: null, timestamp: envStamp, message: { role: "user", content: "env probe" } },
    ]);
    const envRun = await withCookie(
      `/api/agent/${envSessionId}`,
      { "content-type": "application/json" },
      "POST",
      { type: "bash", command: "echo \"TOKEN=[$ANNOVIBE_INTERNAL_TOKEN]\"; echo \"PWD_ENV=[$ANNOVIBE_PASSWORD]\"; echo \"PATH=[$PATH]\"", excludeFromContext: true },
      60000,
    );
    let envOutput = "";
    try { envOutput = JSON.parse(envRun.text).data?.output ?? ""; } catch { /* keep empty */ }
    const tokenLeaked = envOutput.includes(INTERNAL_TOKEN);
    check(
      "15ae shell mode does not leak ANNOVIBE_INTERNAL_TOKEN / ANNOVIBE_PASSWORD",
      envRun.status === 200
        && envOutput.includes("TOKEN=[]")
        && envOutput.includes("PWD_ENV=[]")
        && !tokenLeaked,
      `${envRun.status} ${envOutput.slice(0, 160).replace(/\n/g, " ")}`,
    );
    const agentBin = join(agentDir, "bin");
    check(
      "15ae shell mode keeps the SDK's managed bin dir on PATH",
      envRun.status === 200 && envOutput.includes(`PATH=[${agentBin}:`),
      `bin=${agentBin} ${envOutput.split("\n").find((line) => line.startsWith("PATH="))?.slice(0, 160) ?? "no PATH line"}`,
    );
  }

  // --- 15af: an over-budget tool-result image never reaches the SSE wire ---
  // `lib/agent-event-wire.test.mjs` proves the projection strips it. It cannot prove
  // `forwardEvent()` actually calls the projection for `message_end` — drop that call
  // and every unit test stays green while each listener *and* the 200-event replay
  // ring keep the base64 (a reconnect then re-downloads what the live stream avoided).
  {
    const budget = await withCookie("/api/smoke/sse-image-budget");
    let budgetBody = {};
    try { budgetBody = JSON.parse(budget.text); } catch { /* keep empty */ }
    check(
      "15af message_end strips an over-budget inline image and keeps the block index",
      budget.status === 200
        && budgetBody.imageStripped === true
        && budgetBody.smallKept === true
        && budgetBody.sourceIntact === true,
      `${budget.status} ${budget.text.slice(0, 200)}`,
    );
    check(
      "15af the SSE replay ring holds the projected frame, not the base64 original",
      budget.status === 200 && budgetBody.replayStripped === true,
      `replayStripped=${budgetBody.replayStripped} frames=${budgetBody.replayFrames} bigWireBytes=${budgetBody.bigWireBytes}`,
    );
  }

  // --- 15ag: an invalid models.json must explain itself on the READ path ---
  // pi does not throw on a schema-invalid models.json: it drops the whole file and
  // `getAvailable()` returns an empty list. `lib/models-config-diagnostic.test.mjs`
  // proves the classifier recognises the SDK's wording; only this probe proves
  // `/api/models` actually asks for it. The PUT-side validator never sees this case.
  {
    const diag = await withCookie("/api/smoke/models-config-diagnostic");
    let diagBody = {};
    try { diagBody = JSON.parse(diag.text); } catch { /* keep empty */ }
    check(
      "15ag an invalid models.json reports a reason and never ships an empty modelList",
      diag.status === 200 && diagBody.invalidHasError === true && diagBody.invalidOmitsList === true,
      `${diag.status} ${diag.text.slice(0, 200)}`,
    );
    check(
      "15ag an unusable provider is reported too",
      diag.status === 200 && diagBody.providerHasError === true,
      `providerError=${JSON.stringify(diagBody.providerError)}`,
    );
    check(
      "15ag a valid models.json is unaffected and no probe path leaks",
      diag.status === 200 && diagBody.validNoError === true && diagBody.noPathLeak === true,
      `validModelCount=${diagBody.validModelCount} noPathLeak=${diagBody.noPathLeak}`,
    );
  }

  // --- 15ab: `automation_create` is gated on the runner switch (§2.2 of the F12 contract) ---
  // The tool is *installed* only when `ANNOVIBE_AUTOMATION_RUNNER !== "0"`, and this server
  // runs with it off (see `startServer()`). The gate therefore has to hold at the
  // registration layer, not just in the client-side merge: `get_tools` returns the registry,
  // so a tool registered-but-inactive would still show up here. Both halves are asserted on
  // the whole body — a name echoed anywhere (`name`, `toolNames`, whatever a later shape
  // calls it) fails the check.
  //
  // A dedicated fixture (same trick as the drill-down block below): starting an RPC session
  // can append entries to the file, and the other fixtures' assertions must stay untouched.
  const automationGateSessionId = randomUUID();
  const automationGateStamp = new Date(Date.now() - 20_000).toISOString();
  writeSessionFixture(automationGateSessionId, automationGateStamp, [
    { type: "session", version: 3, id: automationGateSessionId, timestamp: automationGateStamp, cwd },
    { type: "message", id: randomUUID().slice(0, 8), parentId: null, timestamp: automationGateStamp, message: { role: "user", content: "list your tools" } },
  ]);
  const gatedTools = await withCookie(
    `/api/agent/${automationGateSessionId}`,
    { "content-type": "application/json" },
    "POST",
    { type: "get_tools" },
  );
  const gatedToolsBody = String(gatedTools.text ?? "");
  const gatedToolEntries = (() => {
    try {
      const parsed = JSON.parse(gatedToolsBody);
      return Array.isArray(parsed?.data) ? parsed.data : [];
    } catch {
      return [];
    }
  })();
  check(
    "15ab get_tools with ANNOVIBE_AUTOMATION_RUNNER=0 -> 200 and no automation_create",
    gatedTools.status === 200
      && gatedToolEntries.length > 0
      && !gatedToolsBody.includes("automation_create"),
    `${gatedTools.status} tools=${gatedToolEntries.length} ${gatedToolsBody.slice(0, 120)}`,
  );

  // --- fork contract: two consecutive forks of the same session (R1) ---
  // Pins the *observable* contract: both forks must point their `parentSession`
  // at the original file. `send("fork")` also calls `this.destroy()`, but that
  // line is not covered by an assertion: today every fork opens a fresh
  // `SessionManager.open()` for the source file, so the chain stays correct even
  // without it (sensitivity probe confirmed). `destroy()` only becomes
  // load-bearing if fork starts reusing `inner.sessionManager` — see AGENTS.md
  // "Fork must destroy the wrapper immediately" before changing that code.
  const jsonOf = (res) => {
    try { return JSON.parse(res.text); } catch { return {}; }
  };
  const sessionFileOf = (body) => (typeof body?.filePath === "string" ? body.filePath : "");
  const readSessionHeader = (filePath) => {
    try {
      return JSON.parse(readFileSync(filePath, "utf8").split("\n")[0]);
    } catch {
      return null;
    }
  };
  // Compare through realpath: on hosts where the tmpdir is itself a symlink
  // (`/tmp` → `/private/tmp`) the same file has two spellings.
  const sameFile = (a, b) => {
    if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
    try { return realpathSync(a) === realpathSync(b); } catch { return false; }
  };
  const baseName = (value) => String(value ?? "").split("/").pop() || "?";

  const forkSource = await withCookie(`/api/sessions/${forkSessionId}?includeState&limit=50`, {}, "GET", undefined, 90000);
  const forkSourceBody = jsonOf(forkSource);
  const forkEntryIds = Array.isArray(forkSourceBody.context?.entryIds) ? forkSourceBody.context.entryIds : [];
  const forkSourcePath = sessionFileOf(forkSourceBody);
  const forkSourceMessageCount = Array.isArray(forkSourceBody.context?.messages)
    ? forkSourceBody.context.messages.length
    : -1;
  // `entryIds.length` is deliberately a lower bound: the exact number (2 here)
  // only reflects the projection detail that `model_change` produces no message
  // (`lib/session-tail.ts` `projectProducingMessages`). Counting it exactly would
  // turn an unrelated projection change into a fork-contract failure. What the
  // fork contract needs is a last entry id to fork at — `at(-1)` below.
  check(
    "18a fixture session exposes entryIds and a filePath for forking",
    forkSource.status === 200 && forkEntryIds.length >= 2 && forkSourcePath.length > 0 && forkSourceMessageCount === 2,
    `${forkSource.status} entryIds=${forkEntryIds.length} messages=${forkSourceMessageCount}`,
  );

  const forkEntryId = forkEntryIds[forkEntryIds.length - 1];
  const postFork = (entryId) =>
    withCookie(
      `/api/agent/${forkSessionId}`,
      { "content-type": "application/json" },
      "POST",
      { type: "fork", entryId },
      120000,
    );

  const firstFork = await postFork(forkEntryId);
  const firstForkBody = jsonOf(firstFork);
  const forkOneId = firstForkBody.data?.newSessionId;
  check(
    "18b first POST fork returns a new session id",
    firstFork.status === 200
      && firstForkBody.success === true
      && firstForkBody.data?.cancelled === false
      && typeof forkOneId === "string"
      && forkOneId !== forkSessionId,
    `${firstFork.status} ${firstFork.text.slice(0, 120)}`,
  );

  const forkOneSession = typeof forkOneId === "string" ? await withCookie(`/api/sessions/${forkOneId}`) : null;
  const forkOneBody = jsonOf(forkOneSession ?? { text: "{}" });
  const forkOneHeader = readSessionHeader(sessionFileOf(forkOneBody));
  check(
    "18c the forked file exists and its header points at the original session",
    !!forkOneSession
      && forkOneSession.status === 200
      && existsSync(sessionFileOf(forkOneBody))
      && forkOneHeader?.id === forkOneId
      && sameFile(forkOneHeader?.parentSession, forkSourcePath),
    `status=${forkOneSession?.status} parent=${baseName(forkOneHeader?.parentSession)} src=${baseName(forkSourcePath)}`,
  );

  const secondFork = await postFork(forkEntryId);
  const secondForkBody = jsonOf(secondFork);
  const forkTwoId = secondForkBody.data?.newSessionId;
  check(
    "18d a second fork of the same session still succeeds with a distinct id",
    secondFork.status === 200
      && typeof forkTwoId === "string"
      && forkTwoId !== forkSessionId
      && forkTwoId !== forkOneId,
    `${secondFork.status} ${secondFork.text.slice(0, 120)}`,
  );

  const forkTwoSession = typeof forkTwoId === "string" ? await withCookie(`/api/sessions/${forkTwoId}`) : null;
  const forkTwoHeader = readSessionHeader(sessionFileOf(jsonOf(forkTwoSession ?? { text: "{}" })));
  check(
    "18e the second fork also points at the original file (wrapper destroyed after fork 1)",
    !!forkTwoSession
      && forkTwoSession.status === 200
      && sameFile(forkTwoHeader?.parentSession, forkSourcePath),
    `status=${forkTwoSession?.status} parent=${baseName(forkTwoHeader?.parentSession)} src=${baseName(forkSourcePath)}`,
  );

  const forkSourceAfter = await withCookie(`/api/sessions/${forkSessionId}?includeState&limit=50`, {}, "GET", undefined, 90000);
  const forkSourceAfterBody = jsonOf(forkSourceAfter);
  const forkSourceAfterCount = Array.isArray(forkSourceAfterBody.context?.messages)
    ? forkSourceAfterBody.context.messages.length
    : -1;
  check(
    "18f the original session still loads with an unchanged message count",
    forkSourceAfter.status === 200
      && forkSourceAfterCount === forkSourceMessageCount
      && sessionFileOf(forkSourceAfterBody) === forkSourcePath,
    `${forkSourceAfter.status} messages=${forkSourceAfterCount} (was ${forkSourceMessageCount})`,
  );

  // --- in-session branch: `?leafId=` picks the branch inside one file (R1) ---
  const lastTextOf = (body) => {
    const messages = Array.isArray(body?.context?.messages) ? body.context.messages : [];
    const content = messages[messages.length - 1]?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content.map((block) => (typeof block?.text === "string" ? block.text : "")).join("");
    }
    return "";
  };
  const contextRequest = (query) => withCookie(`/api/sessions/${branchSessionId}/context${query}`);

  const branchDefault = await contextRequest("");
  const branchA = await contextRequest(`?leafId=${branchLeafAId}`);
  const branchB = await contextRequest(`?leafId=${branchLeafBId}`);
  const branchBodyA = jsonOf(branchA);
  const branchBodyB = jsonOf(branchB);
  const branchBodyDefault = jsonOf(branchDefault);
  const entryIdsOf = (body) => (Array.isArray(body?.context?.entryIds) ? body.context.entryIds : []);

  check(
    "18g ?leafId=<leaf A> returns that branch's context",
    branchA.status === 200
      && Array.isArray(branchBodyA.context?.messages)
      && branchBodyA.context.messages.length === 2
      && lastTextOf(branchBodyA) === "answer A"
      && entryIdsOf(branchBodyA).at(-1) === branchLeafAId,
    `${branchA.status} n=${branchBodyA.context?.messages?.length} last=${lastTextOf(branchBodyA)}`,
  );
  check(
    "18h the two leaves resolve to different branches of the same file",
    branchB.status === 200
      && branchBodyB.context?.messages?.length === 2
      && lastTextOf(branchBodyB) === "answer B"
      && entryIdsOf(branchBodyB).at(-1) === branchLeafBId
      && lastTextOf(branchBodyA) !== lastTextOf(branchBodyB),
    `${branchB.status} last=${lastTextOf(branchBodyB)} (A=${lastTextOf(branchBodyA)})`,
  );
  // Documented behaviour of `GET /context`, not a guess: the route has no
  // `leafId` validation. `buildSessionContext()` falls back to the file leaf, so
  // an unknown id is a 200 with the default branch — *not* a 4xx. Pinned here so
  // a future "strict leafId" change is a deliberate, visible decision.
  const branchUnknown = await contextRequest(`?leafId=${randomUUID()}`);
  const branchBodyUnknown = jsonOf(branchUnknown);
  check(
    "18i unknown leafId falls back to the file leaf (200, no leafId validation in the route)",
    branchUnknown.status === 200
      && JSON.stringify(branchBodyUnknown.context?.messages) === JSON.stringify(branchBodyDefault.context?.messages)
      && JSON.stringify(branchBodyUnknown.context?.messages) === JSON.stringify(branchBodyB.context?.messages),
    `${branchUnknown.status} ${branchUnknown.text.slice(0, 80)}`,
  );
  const branchMissing = await withCookie(`/api/sessions/${randomUUID()}/context`);
  check(
    "18j GET /context for an unknown session id -> 404",
    branchMissing.status === 404,
    `${branchMissing.status} ${branchMissing.text.slice(0, 80)}`,
  );

  // --- 18k: fork at a *root* entry (`parentId === null`) takes the other branch ---
  // `lib/rpc-manager.ts` `case "fork"` has two shapes: with a `parentId` it opens a
  // fresh manager and calls `createBranchedSession()` (18b–18e); without one it goes
  // through `SessionManager.create()` + `newSession({ parentSession })` — the
  // "fork before the first message" path. The base fixture sessions have that shape
  // (user message with `parentId: null`).
  //
  // The empty-session fork is a legal shape (branch point before the first message =
  // an empty session whose `parentSession` points back), so the contract is a single
  // one: the returned id must be **readable**. pi 1.4 only creates the `.jsonl` once
  // the session holds its first user/assistant message (`_hasConversation()`), and
  // `newSession()` merely assigns a filename — `open()` on that missing path mints a
  // second id, so the id used to 404. The route now materializes the header itself
  // (same rule as `openOrCreateSessionManager()` for new sessions), which makes these
  // three assertions the observable form of that line: no 404 form is accepted here.
  const rootSourceId = fixtureSessionIds[0];
  const rootSource = await withCookie(`/api/sessions/${rootSourceId}?limit=50`);
  const rootSourceBody = jsonOf(rootSource);
  const rootEntryIds = entryIdsOf(rootSourceBody);
  const rootSourcePath = sessionFileOf(rootSourceBody);
  const rootFork = await withCookie(
    `/api/agent/${rootSourceId}`,
    { "content-type": "application/json" },
    "POST",
    { type: "fork", entryId: rootEntryIds[0] },
    120000,
  );
  const rootForkBody = jsonOf(rootFork);
  const rootForkId = rootForkBody.data?.newSessionId;
  check(
    "18k fork at a root entry (no parentId) returns a new session id",
    rootSource.status === 200
      && rootEntryIds.length >= 1
      && rootSourcePath.length > 0
      && rootFork.status === 200
      && rootForkBody.success === true
      && rootForkBody.data?.cancelled === false
      && typeof rootForkId === "string"
      && rootForkId.length > 0
      && rootForkId !== rootSourceId,
    `src=${rootSource.status}/${rootEntryIds.length} fork=${rootFork.status} new=${baseName(rootForkId)}`,
  );

  // 18l: the id from 18k must be readable right away. The empty-session fork is
  // materialized as a header-only `.jsonl` (id === filename id), so `?includeState&limit=50`
  // (the mount request) is a 200 with zero messages.
  const rootForkSession = typeof rootForkId === "string"
    ? await withCookie(`/api/sessions/${rootForkId}?includeState&limit=50`)
    : null;
  const rootForkBodyView = jsonOf(rootForkSession ?? { text: "{}" });
  const rootForkFilePath = sessionFileOf(rootForkBodyView);
  const rootForkHeader = readSessionHeader(rootForkFilePath);
  const sameIdInName = rootForkFilePath.split("/").pop()?.endsWith(`${rootForkId}.jsonl`) ?? false;
  // A materialized empty fork is exactly one line (the header). Two lines would mean
  // the header was appended twice, or an entry leaked into a session that should be empty.
  const rootForkLineCount = existsSync(rootForkFilePath)
    ? readFileSync(rootForkFilePath, "utf8").trimEnd().split("\n").length
    : -1;
  check(
    "18l the empty-session fork is readable (200, zero messages, same id in the file)",
    rootForkSession?.status === 200
      && Array.isArray(rootForkBodyView.context?.messages)
      && rootForkBodyView.context.messages.length === 0
      && rootForkBodyView.totalMessages === 0
      && existsSync(rootForkFilePath)
      && sameIdInName
      && rootForkLineCount === 1
      && rootForkHeader?.id === rootForkId
      && rootForkHeader?.type === "session"
      && sameFile(rootForkHeader?.parentSession, rootSourcePath),
    `view=${rootForkSession?.status} msgs=${rootForkBodyView.context?.messages?.length} `
      + `total=${rootForkBodyView.totalMessages} idInName=${sameIdInName} lines=${rootForkLineCount} `
      + `headerId=${baseName(rootForkHeader?.id)} parent=${baseName(rootForkHeader?.parentSession)}`,
  );

  // 18m: and it is listed for its cwd, so the sidebar can show the fork.
  const rootForkList = await withCookie(`/api/sessions?cwd=${encodeURIComponent(cwd)}`);
  const rootForkListBody = jsonOf(rootForkList);
  const listedFork = Array.isArray(rootForkListBody.sessions)
    ? rootForkListBody.sessions.find((session) => session?.id === rootForkId)
    : undefined;
  check(
    "18m GET /api/sessions?cwd= lists the empty-session fork",
    rootForkList.status === 200
      && !!listedFork
      && listedFork.messageCount === 0
      && listedFork.parentSessionId === rootSourceId,
    `${rootForkList.status} found=${!!listedFork} msgs=${listedFork?.messageCount} `
      + `parent=${baseName(listedFork?.parentSessionId)}`,
  );

  // 18n/18o: `POST /api/agent/new` takes a *different* call site into the same
  // header materialization as 18k (`SessionManager.create()` +
  // `newSession({ parentSession })` in the route, not the fork command). The
  // child is created *before* the first message exists, so without the
  // materialized header `startRpcSession()` would regenerate the id and the
  // child would 404 — these two checks are the observable form of that line.
  // `deferPrompt: true` stops at session creation, so no model call is made and
  // the fixture provider (`https://example.invalid/v1`) is never contacted.
  const newChild = await withCookie(
    "/api/agent/new",
    { "content-type": "application/json" },
    "POST",
    {
      cwd,
      message: "agent/new child session (deferred)",
      toolNames: [],
      deferPrompt: true,
      parentSessionId: rootForkId,
    },
    120000,
  );
  const newChildBody = jsonOf(newChild);
  const newChildId = newChildBody.sessionId;
  const newChildView = typeof newChildId === "string"
    ? await withCookie(`/api/sessions/${newChildId}?includeState&limit=50`)
    : null;
  const newChildViewBody = jsonOf(newChildView ?? { text: "{}" });
  const newChildFile = sessionFileOf(newChildViewBody);
  const newChildHeader = readSessionHeader(newChildFile);
  // Exactly one materialized header, as the file's first line — a second
  // `type: "session"` line would mean the header was written twice (or that
  // `startRpcSession()` opened a file the route had not written yet and minted
  // a new id). The file is deliberately **not** asserted to be one line total:
  // unlike 18l's fork, `agent/new` actually starts the session, and pi records
  // the startup `model_change` + `thinking_level_change` on first persist. That
  // is SDK persistence behaviour, not the header contract N3 changed.
  const newChildEntries = existsSync(newChildFile)
    ? readFileSync(newChildFile, "utf8").trimEnd().split("\n").map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    })
    : [];
  const newChildHeaderCount = newChildEntries.filter((entry) => entry?.type === "session").length;
  const newChildStartsWithHeader = newChildEntries[0]?.type === "session";
  check(
    "18n POST /api/agent/new with parentSessionId materializes a readable child header",
    newChild.status === 200
      && newChildBody.success === true
      && typeof newChildId === "string"
      && newChildId.length > 0
      && newChildView?.status === 200
      && Array.isArray(newChildViewBody.context?.messages)
      && newChildViewBody.context.messages.length === 0
      && existsSync(newChildFile)
      && newChildHeaderCount === 1
      && newChildStartsWithHeader
      && newChildHeader?.id === newChildId
      && sameFile(newChildHeader?.parentSession, rootForkFilePath),
    `new=${newChild.status}/${baseName(newChildId)} view=${newChildView?.status} `
      + `msgs=${newChildViewBody.context?.messages?.length} lines=${newChildEntries.length} `
      + `headers=${newChildHeaderCount} first=${newChildEntries[0]?.type} `
      + `headerId=${baseName(newChildHeader?.id)} parent=${baseName(newChildHeader?.parentSession)}`,
  );

  // 18o: the child is browsable for its cwd, and its `parentSessionId` points at
  // the *fork* it was created under (not at the fixture root session), which is
  // what the sidebar tree draws.
  const newChildList = await withCookie(`/api/sessions?cwd=${encodeURIComponent(cwd)}`);
  const newChildListBody = jsonOf(newChildList);
  const listedChild = Array.isArray(newChildListBody.sessions)
    ? newChildListBody.sessions.find((session) => session?.id === newChildId)
    : undefined;
  check(
    "18o GET /api/sessions?cwd= lists the agent/new child under its parent",
    newChildList.status === 200
      && !!listedChild
      && listedChild.parentSessionId === rootForkId
      && listedChild.parentSessionId !== rootSourceId,
    `${newChildList.status} found=${!!listedChild} parent=${baseName(listedChild?.parentSessionId)}`,
  );

  // 15ah/15ai: the context panel's 5-segment breakdown. The pure functions in
  // `lib/prompt-sections.ts` / `lib/context-breakdown.ts` are unit-tested, but
  // those tests only prove what the functions do — they cannot see whether
  // `composePrompt()` actually records the sections and whether `get_state`
  // actually ships them. Dropping either line keeps every unit test green while
  // the panel silently falls back to one lump estimate (the 15af lesson).
  //
  // The invariant is exact accounting: the four buckets must sum to the length
  // of the prompt they describe. `deferPrompt: true` stops before any model
  // call, so the fixture provider is never contacted.
  {
    const sectionSession = await withCookie(
      "/api/agent/new",
      { "content-type": "application/json" },
      "POST",
      { cwd, message: "prompt section accounting probe", deferPrompt: true },
      120000,
    );
    const sectionId = jsonOf(sectionSession).sessionId;
    const sectionState = typeof sectionId === "string"
      ? await withCookie(`/api/agent/${encodeURIComponent(sectionId)}`)
      : null;
    const sectionBody = jsonOf(sectionState ?? { text: "{}" });
    const state = sectionBody.state ?? {};
    const sections = state.systemPromptSections;
    const promptLength = typeof state.systemPrompt === "string" ? state.systemPrompt.length : -1;
    const keys = ["persona", "tools", "skills", "runtime"];
    const sum = sections && typeof sections === "object"
      ? keys.reduce((n, k) => n + (typeof sections[k] === "number" ? sections[k] : 0), 0)
      : -1;
    check(
      "15ah get_state ships systemPromptSections (the breakdown is wired, not just computed)",
      sectionState?.status === 200
        && !!sections
        && keys.every((k) => Number.isInteger(sections[k]) && sections[k] >= 0),
      `create=${sectionSession.status}/${JSON.stringify(jsonOf(sectionSession)).slice(0, 120)} state=${sectionState?.status} sections=${JSON.stringify(sections)}`,
    );
    check(
      "15ai the four sections account for the whole prompt exactly",
      promptLength > 0 && sum === promptLength,
      `sum=${sum} promptLength=${promptLength} sections=${JSON.stringify(sections)}`,
    );

  // --- 15aq: 独立手动压缩的发送拒绝带 reason，run 内自动压缩的 steer 不受影响 ---
  // 纯决策由 lib/compact-held-send.test.mjs 覆盖；这个探针证明 send() 真的查了
  // isStandaloneCompaction() 且路由把 reason 透传出去（删守卫恰好变红）。
  // 放在 password-disabled workflow（rmSync(authFile)）之前，cookie 仍有效。
  {
    const probe = await withCookie("/api/smoke/compaction-busy");
    const body = jsonOf(probe);
    check(
      "15aq standalone compaction rejects prompt/steer/follow_up (reason compacting); run-internal steer passes",
      probe.status === 200 && body.passed === true,
      `${probe.status} ${JSON.stringify(body).slice(0, 240)}`,
    );
  }

  // --- 15ar: sessionUsage 全量 entry 求和（含摘要），窗口无关 ---
  // 单测证明 sumSessionUsage 怎么加；这个探针证明 GET 路由真的返回它，且 tail（limit=1）
  // 与 full（无 limit）两条路给出同一个总数——压缩掉的历史也计入（差额恰等于摘要 usage）。
  {
    const usageId = randomUUID();
    const usageStamp = new Date(Date.now() - 20_000).toISOString();
    const u = (input, output) => ({ input, output, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
    writeSessionFixture(usageId, usageStamp, [
      { type: "session", version: 3, id: usageId, timestamp: usageStamp, cwd },
      { type: "message", id: "u0", parentId: null, timestamp: usageStamp, message: { role: "user", content: "q" } },
      { type: "message", id: "a0", parentId: "u0", timestamp: usageStamp, message: { role: "assistant", content: [{ type: "text", text: "a" }], provider: "alpha", model: "alpha-fast", usage: u(10, 20) } },
      { type: "compaction", id: "c0", parentId: "a0", timestamp: usageStamp, summary: "s", firstKeptEntryId: "a0", tokensBefore: 100, usage: u(100, 200) },
      { type: "message", id: "a1", parentId: "c0", timestamp: usageStamp, message: { role: "assistant", content: [{ type: "text", text: "b" }], provider: "alpha", model: "alpha-fast", usage: u(5, 5) } },
    ]);
    const tail = await withCookie(`/api/sessions/${usageId}?limit=1`);
    const full = await withCookie(`/api/sessions/${usageId}`);
    const tu = jsonOf(tail).sessionUsage;
    const fu = jsonOf(full).sessionUsage;
    check(
      "15ar sessionUsage counts compaction usage, identical across tail/full windows",
      tail.status === 200 && full.status === 200
        && tu?.input === 115 && tu?.output === 225
        && fu?.input === 115 && fu?.output === 225
        && tu?.summary?.input === 100 && tu?.summary?.output === 200,
      `tail=${tail.status}/${JSON.stringify(tu)} full=${full.status}/${JSON.stringify(fu)}`,
    );
  }

  // --- 15as: catalog-defaults（向导预填）：session 类 + 归属解析真的接进了路由 ---
  // 纯归属规则由 lib/catalog-model-fallback.test.mjs 覆盖；这个探针证明路由真的调了
  // buildCatalogIdFallback（删掉接线恰好变红），且未知 id 不返回、无凭据不返回。
  {
    check(
      "15as no cookie GET /api/models-config/catalog-defaults -> 401",
      (await noAuth("/api/models-config/catalog-defaults?ids=deepseek-v4-pro")).status === 401,
    );
    const cd = await withCookie("/api/models-config/catalog-defaults?ids=deepseek-v4-pro,definitely-not-a-model");
    const cdBody = jsonOf(cd);
    const cdMeta = cdBody.defaults?.["deepseek-v4-pro"];
    check(
      "15as catalog-defaults returns home-provider thinking map for known id, omits unknown",
      cd.status === 200
        && cdMeta?.thinkingLevelMap?.high === "high"
        && cdMeta?.thinkingLevelMap?.minimal === null
        && typeof cdMeta?.contextWindow === "number"
        && !("definitely-not-a-model" in (cdBody.defaults ?? {})),
      `${cd.status} ${JSON.stringify(cdBody).slice(0, 240)}`,
    );
  }

  // --- 15at: test 失败分类真的接进了路由（借鉴方案 v2 P1）---
  // 单测证明 classifyModelTestError 怎么分；这两条探针证明路由真的调了它：
  // (a) 401 → code auth 且原始 payload（含金丝雀）绝不回传；
  // (b) 429 + insufficient_quota → code quota（pre-status 判据的接线，
  //     只看状态会错报 rate-limited）。负控：路由退回固定句 → 恰好这两条变红。
  // 本地 stub 用临时端口；test 路由无 SSRF 闸门（discover 才有，15o），loopback 可行。
  {
    const canary = "CANARY-SECRET-15at";
    let stubMode = "auth";
    const stub = http.createServer((req, res) => {
      req.on("data", () => {});
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (stubMode === "auth") {
          res.writeHead(401);
          res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${canary}`, type: "invalid_request_error" } }));
        } else {
          res.writeHead(429);
          res.end(JSON.stringify({ error: { message: "You exceeded your current quota", type: "insufficient_quota" } }));
        }
      });
    });
    await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
    const stubPort = stub.address().port;
    const testPayload = {
      providerName: "probe-relay",
      provider: { baseUrl: `http://127.0.0.1:${stubPort}/v1`, api: "openai-completions", apiKey: "sk-probe" },
      model: { id: "probe-model", contextWindow: 128000, maxTokens: 16384, input: ["text"], reasoning: false },
    };
    const authRes = await withCookie("/api/models-config/test", { "content-type": "application/json" }, "POST", testPayload, 25000);
    const authBody = jsonOf(authRes);
    check(
      "15at test route classifies 401 as auth and never echoes the raw payload",
      authRes.status === 200 && authBody.ok === false && authBody.code === "auth"
        && !JSON.stringify(authBody).includes(canary),
      `${authRes.status} ${JSON.stringify(authBody).slice(0, 200)}`,
    );
    stubMode = "quota";
    const quotaRes = await withCookie("/api/models-config/test", { "content-type": "application/json" }, "POST", testPayload, 25000);
    const quotaBody = jsonOf(quotaRes);
    check(
      "15at test route classifies 429+insufficient_quota as quota (pre-status wired)",
      quotaRes.status === 200 && quotaBody.ok === false && quotaBody.code === "quota",
      `${quotaRes.status} ${JSON.stringify(quotaBody).slice(0, 200)}`,
    );
    await new Promise((resolve) => stub.close(resolve));
  }

  // --- 15au: 模型可见性（settings.json enabledModels，P4b / tech-debt §65）---
  // 纯切换规则由 lib/model-visibility.test.mjs 覆盖；这组探针钉住接线：
  // (a) session 鉴权；(b) PUT 写盘后 /api/models 立即反映（缓存失效）；
  // (c) 全关被阻止（422）；(d) 项目级 enabledModels glob（手改）读侧正确反映、写侧 409。
  {
    const noCookieVis = await noAuth("/api/models/visibility");
    check("15au no cookie GET /api/models/visibility -> 401", noCookieVis.status === 401);

    const visibleOf = (v) => (v?.models ?? []).filter((m) => m.visible).map((m) => m.key).sort();
    const vis1 = await withCookie(`/api/models/visibility?cwd=${encodeURIComponent(cwd)}`);
    const v1 = jsonOf(vis1).visibility;
    check(
      "15au GET visibility lists all models visible when enabledModels is unset",
      vis1.status === 200 && Boolean(v1) && visibleOf(v1).join(",") === "alpha/alpha-fast,beta/beta-slow",
      `${vis1.status} ${visibleOf(v1).join(",")}`,
    );

    // 先暖一次 /api/models 的 60s 缓存（刚读过才能证明下面的刷新不是缓存过期），
    // 再取一次：PUT 若没 invalidate，这里会拿到旧的 modelList，探针就红。
    const warmed = await withCookie(`/api/models?cwd=${encodeURIComponent(cwd)}`);
    const warmedKeys = (jsonOf(warmed).modelList ?? []).map((m) => `${m.provider}/${m.id}`);
    const hide = await withCookie("/api/models/visibility", { "content-type": "application/json" }, "PUT", {
      cwd, key: "alpha/alpha-fast", visible: false,
    });
    const hv = jsonOf(hide).visibility;
    const afterModels = await withCookie(`/api/models?cwd=${encodeURIComponent(cwd)}`);
    const afterKeys = (jsonOf(afterModels).modelList ?? []).map((m) => `${m.provider}/${m.id}`);
    check(
      "15au PUT hides a model, writes explicit enabledModels, and /api/models reflects it (cache invalidated)",
      hide.status === 200 && Boolean(hv)
        && visibleOf(hv).join(",") === "beta/beta-slow"
        && Array.isArray(hv.patterns) && hv.patterns.join(",") === "beta/beta-slow"
        && !afterKeys.includes("alpha/alpha-fast") && afterKeys.includes("beta/beta-slow")
        && warmedKeys.includes("alpha/alpha-fast"),
      `${hide.status} patterns=${JSON.stringify(hv?.patterns)} warmed=${warmedKeys.join(",")} after=${afterKeys.join(",")}`,
    );

    const last = await withCookie("/api/models/visibility", { "content-type": "application/json" }, "PUT", {
      cwd, key: "beta/beta-slow", visible: false,
    });
    const lastBody = jsonOf(last);
    check(
      "15au hiding the last visible model is refused (422 MODEL_VISIBILITY_LAST)",
      last.status === 422 && lastBody.code === "MODEL_VISIBILITY_LAST",
      `${last.status} ${JSON.stringify(lastBody).slice(0, 120)}`,
    );

    const show = await withCookie("/api/models/visibility", { "content-type": "application/json" }, "PUT", {
      cwd, key: "alpha/alpha-fast", visible: true,
    });
    const sv = jsonOf(show).visibility;
    const restored = await withCookie(`/api/models?cwd=${encodeURIComponent(cwd)}`);
    const restoredKeys = (jsonOf(restored).modelList ?? []).map((m) => `${m.provider}/${m.id}`);
    check(
      "15au re-enabling a model restores it in /api/models",
      show.status === 200 && visibleOf(sv).join(",") === "alpha/alpha-fast,beta/beta-slow"
        && restoredKeys.includes("alpha/alpha-fast"),
      `${show.status} ${restoredKeys.join(",")}`,
    );

    // settingsCwdA 的项目级 .pi/settings.json 写了 enabledModels: ["alpha/*"]（15t fixture）：
    // 读侧开关态正确反映（alpha 可见 beta 隐藏）；写侧拒绝（409），不能“保存了却没变化”。
    const visA = await withCookie(`/api/models/visibility?cwd=${encodeURIComponent(settingsCwdA)}`);
    const va = jsonOf(visA).visibility;
    const putA = await withCookie("/api/models/visibility", { "content-type": "application/json" }, "PUT", {
      cwd: settingsCwdA, key: "beta/beta-slow", visible: true,
    });
    const putABody = jsonOf(putA);
    check(
      "15au project-level enabledModels glob is reflected on read and refuses global write (409)",
      visA.status === 200 && Boolean(va)
        && Array.isArray(va.patterns) && va.patterns.join(",") === "alpha/*"
        && visibleOf(va).join(",") === "alpha/alpha-fast"
        && putA.status === 409 && putABody.code === "MODEL_VISIBILITY_PROJECT_OVERRIDE",
      `${visA.status} patterns=${JSON.stringify(va?.patterns)} visible=${visibleOf(va).join(",")} put=${putA.status}`,
    );
  }

  // 15aj–15am: session-level context budget. The pure clamp is unit-tested, but
  // the acceptance condition in tech-debt §52 is stronger: a probe must prove the
  // override actually changes `get_state.contextUsage.contextWindow`. A UI that
  // merely displays a number would pass every unit test and ship nothing — that
  // is exactly how the design's original scopedModels injection point was wrong.
    const budgetState = jsonOf(sectionState ?? { text: "{}" }).state ?? {};
    const declaredWindow = budgetState.modelContextWindow;
    const half = typeof declaredWindow === "number" && declaredWindow > 8192
      ? Math.floor(declaredWindow / 2)
      : null;
    const setBudget = half !== null
      ? await withCookie(
        `/api/agent/${encodeURIComponent(sectionId)}`,
        { "content-type": "application/json" },
        "POST",
        { type: "set_context_budget", budget: half },
      )
      : null;
    const setBody = jsonOf(setBudget ?? { text: "{}" });
    check(
      "15aj set_context_budget clamps and reports the applied value",
      setBudget?.status === 200 && setBody.data?.budget === half && setBody.data?.requiresRestart === true,
      `${setBudget?.status} declared=${declaredWindow} asked=${half} got=${JSON.stringify(setBody.data)}`,
    );

    // The wrapper was destroyed by the route; this GET starts a fresh one, which
    // is where the cloned model is injected. If the injection were missing, the
    // window here would still be the model's declared one.
    // Neither `GET /api/agent/[id]` nor `?includeState` starts a wrapper — both
    // only read a live one. A **POST** goes through `startRpcSession()`, which is
    // where the cloned model is injected, so `POST get_state` is the probe that
    // actually observes the injection (and costs no model call).
    const afterState = jsonOf(await withCookie(
      `/api/agent/${encodeURIComponent(sectionId)}`,
      { "content-type": "application/json" },
      "POST",
      { type: "get_state" },
    )).data ?? {};
    check(
      "15ak the budget actually changes contextUsage.contextWindow (not just a UI number)",
      half !== null && afterState.contextUsage?.contextWindow === half
        && afterState.modelContextWindow === declaredWindow
        && afterState.contextBudget === half,
      `window=${afterState.contextUsage?.contextWindow} expected=${half} declared=${afterState.modelContextWindow} budget=${afterState.contextBudget}`,
    );

    // Only shrink: an over-window request is refused as an override, not clamped
    // up to the window (which would be a second spelling of "no override").
    const grow = await withCookie(
      `/api/agent/${encodeURIComponent(sectionId)}`,
      { "content-type": "application/json" },
      "POST",
      { type: "set_context_budget", budget: (declaredWindow ?? 0) * 4 },
    );
    const growState = jsonOf(await withCookie(
      `/api/agent/${encodeURIComponent(sectionId)}`,
      { "content-type": "application/json" },
      "POST",
      { type: "get_state" },
    )).data ?? {};
    check(
      "15al an over-window budget is refused, never grows the window",
      grow.status === 200 && jsonOf(grow).data?.budget === null
        && growState.contextUsage?.contextWindow === declaredWindow,
      `${grow.status} budget=${JSON.stringify(jsonOf(grow).data)} window=${growState.contextUsage?.contextWindow} declared=${declaredWindow}`,
    );

    const badBudget = await withCookie(
      `/api/agent/${encodeURIComponent(sectionId)}`,
      { "content-type": "application/json" },
      "POST",
      { type: "set_context_budget", budget: "64000" },
    );
    check(
      "15am a non-numeric budget -> 422 CONTEXT_BUDGET_INVALID",
      badBudget.status === 422 && jsonOf(badBudget).code === "CONTEXT_BUDGET_INVALID",
      `${badBudget.status} ${JSON.stringify(jsonOf(badBudget)).slice(0, 90)}`,
    );

    // 15an: 图片缩放上限必须真的落到会话的**活模型**上（不是只算了一下）。
    // 这条探针治的是本机实测的 51MB 会话：49MB 是 36 张 `read` 来的 2000px inline PNG，
    // 而 SDK 默认单图上限就是 4.5MB —— 那是这 49MB 的来源。用户图与工具结果图共用
    // `model.inputLimits.images.resize` 这一个旋钮，所以它同时管住两条路。
    //
    // **这里必须看到 1MB / 1568px，不能是 2000px / 4.5MB。** 后者是 pi-ai 目录数据
    // （`providers/data/*.json`）给每个视觉模型预置的值，不是用户的选择；第一版按
    // 「模型已声明 resize 就尊重」写，于是对所有有目录条目的模型都是空操作，这条探针
    // 实测报的就是 `{"maxBytes":4718592,…}`。规则因此改成**只看用户 models.json 的
    // 声明**（`userDeclaredImageResize()`）。
    //
    // fixture 的 models.json 里没有任何 inputLimits，所以 1MB / 1568px 只能是
    // `startRpcSession()` 注入的；删掉 `withImageResizeLimits()` 那一行，这里就回到
    // 目录的 2000px / 4.5MB（负控实测）。
    //
    // **这条断言看到的是那次会话的第二次启动。** `POST get_state` 走活着的 wrapper，而 15aj
    // 已经把它重建过一轮：pi 在创建时就写下了 `model_change`，所以重启用 `resolveBranchModel()`
    // 能解出模型。一个既没有转录模型、也没有 settings 默认模型的全新会话，**第一次**启动
    // 解不出模型、注入不进（首轮仍是目录的 4.5MB）—— 这条探针故意不覆盖那个 case，
    // 缺口记在 `docs/tech-debt.md` §54。
    const imageState = jsonOf(await withCookie(
      `/api/agent/${encodeURIComponent(sectionId)}`,
      { "content-type": "application/json" },
      "POST",
      { type: "get_state" },
    )).data ?? {};
    const imageLimits = imageState.modelImageResizeLimits;
    check(
      "15an the session model carries the injected image resize limits (1MB / 1568px)",
      imageLimits?.maxBytes === 1_000_000
        && imageLimits?.maxWidth === 1568
        && imageLimits?.maxHeight === 1568
        && imageLimits?.jpegQuality === 82,
      `limits=${JSON.stringify(imageLimits)}`,
    );

    // 15ao: 「最后一条 `session_info` 赢」是读侧的既有语义，而不是本包的发明：
    // 旧版 PATCH 的双写会在文件里留下两条 session_info（或两条同父条目），所以
    // 历史文件天然就可能是这个形状，容错必须成立。三个读法各覆盖一遍：
    // `?infoOnly=1`（tail skeleton）、完整 GET（`getSessionNameFromEntries`）、
    // 侧栏列表（`extractSessionNameFromTail`）。
    // 注意这里只钉**非空名字**的「最新一条赢」；「空白 = 清掉标题」那个 case 用目录 fixture
    // 跑不了（要一条空白 session_info 同时跨三条读法），改由 unit test
    // `lib/session-name.test.mjs`（`getSessionNameFromEntries` × `extractSessionNameFromTail`
    // 同一个 fixture 交叉断言）钉住。
    const doubleNameInfo = await withCookie(`/api/sessions/${doubleNameSessionId}?infoOnly=1`);
    const doubleNameFull = await withCookie(`/api/sessions/${doubleNameSessionId}`);
    const doubleNameList = await withCookie(`/api/sessions?cwd=${encodeURIComponent(cwd)}`);
    const listedDouble = Array.isArray(jsonOf(doubleNameList).sessions)
      ? jsonOf(doubleNameList).sessions.find((session) => session?.id === doubleNameSessionId)
      : undefined;
    check(
      "15ao with two session_info entries the LAST one is the displayed name",
      jsonOf(doubleNameInfo).info?.name === "second-title"
        && jsonOf(doubleNameFull).info?.name === "second-title"
        && listedDouble?.name === "second-title",
      `info=${JSON.stringify(jsonOf(doubleNameInfo).info?.name)} `
        + `full=${JSON.stringify(jsonOf(doubleNameFull).info?.name)} `
        + `list=${JSON.stringify(listedDouble?.name)}`,
    );

    // 15ap: 改名竞态。PATCH 在**活 wrapper 存在时自己 `SessionManager.open()`** 就是
    // 第二个写者对同一个文件 append：两边各自按自己那份（已经过时的）叶子写 parentId，
    // 文件里就会出现两条同父条目 —— 会话树多一个假分支，wrapper 之后发的消息挂在旧叶上，
    // 导航到 session_info 那个分支就看不到后续对话（丢对话，不只是难看）。
    //
    // 探针形状是有意选的：光 PATCH 一下看不出区别（那一刻两个写者的叶子恰好还是同一条），
    // 所以先用 `POST get_state` 把 wrapper 弄活，PATCH 之后再用 `append_message` 让 wrapper
    // 再 append 一次（custom message，不触发模型调用，fixture 的 example.invalid 永远也接不通），
    // 这时裸路径就会写出「一个 parentId → 两个子条目」。断言分成两半：
    // ① 新增的 session_info 恰好 1 条且名字正确；② 没有分叉点（实测裸路径是 `分叉点: 1`）。
    const RENAME_TITLE = "renamed-under-live-wrapper";
    const renameCreated = await withCookie(
      "/api/agent/new",
      { "content-type": "application/json" },
      "POST",
      { cwd, message: "rename race probe", deferPrompt: true },
      120000,
    );
    const renameId = jsonOf(renameCreated).sessionId;
    const renameState = typeof renameId === "string"
      ? await withCookie(
        `/api/agent/${encodeURIComponent(renameId)}`,
        { "content-type": "application/json" },
        "POST",
        { type: "get_state" },
        90000,
      )
      : null;
    const renameFile = typeof jsonOf(renameState ?? { text: "{}" }).data?.sessionFile === "string"
      ? jsonOf(renameState ?? { text: "{}" }).data.sessionFile
      : "";
    const renamePatch = typeof renameId === "string"
      ? await withCookie(
        `/api/sessions/${encodeURIComponent(renameId)}`,
        { "content-type": "application/json" },
        "PATCH",
        { name: RENAME_TITLE },
      )
      : null;
    // 让 wrapper 再写一次：这是让「两只写者」变成**可观测**的那一步。
    const renameAppend = typeof renameId === "string"
      ? await withCookie(
        `/api/agent/${encodeURIComponent(renameId)}`,
        { "content-type": "application/json" },
        "POST",
        { type: "append_message", message: "post-rename marker", customType: "rename-probe" },
        90000,
      )
      : null;
    const renameEntries = renameFile && existsSync(renameFile)
      ? readFileSync(renameFile, "utf8").trimEnd().split("\n").map((line) => {
        try { return JSON.parse(line); } catch { return null; }
      }).filter(Boolean)
      : [];
    const renameInfos = renameEntries.filter((entry) => entry.type === "session_info" && entry.name === RENAME_TITLE);
    const renameMarkerWritten = renameEntries.some(
      (entry) => entry.type === "custom_message" && entry.customType === "rename-probe",
    );
    // 分叉点 = 同一个非空 parentId 有两个以上子条目。线性会话里不可能出现。
    const childCounts = new Map();
    for (const entry of renameEntries) {
      if (!entry.parentId) continue;
      childCounts.set(entry.parentId, (childCounts.get(entry.parentId) ?? 0) + 1);
    }
    const forkPoints = [...childCounts.values()].filter((count) => count > 1).length;
    check(
      "15ap PATCH on a live wrapper renames in-place (1 session_info, no fork point)",
      renameCreated.status === 200
        && renameState?.status === 200
        && renameFile.length > 0
        && renamePatch?.status === 200
        && renameAppend?.status === 200
        && renameMarkerWritten
        && renameInfos.length === 1
        && forkPoints === 0,
      `create=${renameCreated.status} state=${renameState?.status} patch=${renamePatch?.status} `
        + `append=${renameAppend?.status} marker=${renameMarkerWritten} infos=${renameInfos.length} `
        + `forkPoints=${forkPoints} entries=${renameEntries.length}`,
    );
  }

  // --- file-tree symlink escape: the entry is authorized, never its target (R2) ---
  // `escape` lives inside the allowed project root and points outside it. Both
  // delete and rename must be refused with 403 (`Access denied`), and the file
  // behind the link must survive untouched.
  const escapeTargetDir = join(sandbox, "escape-target");
  const secretFile = join(escapeTargetDir, "secret.txt");
  const secretRenamed = join(escapeTargetDir, "secret-renamed.txt");
  const escapeLink = join(cwd, "escape");
  const deletableFile = join(cwd, "delete-me.txt");
  const renameSource = join(cwd, "rename-me.txt");
  const renameTarget = join(cwd, "renamed-me.txt");

  try {
    mkdirSync(escapeTargetDir, { recursive: true });
    writeFileSync(secretFile, "must survive\n");
    symlinkSync(escapeTargetDir, escapeLink, "dir");

    const escapeDelete = await withCookie(
      "/api/file-tree/delete",
      { "content-type": "application/json" },
      "POST",
      { path: join(escapeLink, "secret.txt") },
    );
    check(
      "19a POST /api/file-tree/delete through a symlinked dir -> 403",
      escapeDelete.status === 403,
      `${escapeDelete.status} ${escapeDelete.text.slice(0, 80)}`,
    );

    const escapeRename = await withCookie(
      "/api/file-tree/rename",
      { "content-type": "application/json" },
      "POST",
      { oldPath: join(escapeLink, "secret.txt"), newPath: join(escapeLink, "secret-renamed.txt") },
    );
    check(
      "19b POST /api/file-tree/rename through a symlinked dir -> 403",
      escapeRename.status === 403,
      `${escapeRename.status} ${escapeRename.text.slice(0, 80)}`,
    );

    check(
      "19c the outside target is untouched (not deleted, not renamed)",
      existsSync(secretFile)
        && readFileSync(secretFile, "utf8") === "must survive\n"
        && !existsSync(secretRenamed),
      `exists=${existsSync(secretFile)} renamed=${existsSync(secretRenamed)}`,
    );

    // The *write* side uses a different path: `POST /api/file-tree/write` goes
    // through `isNewFilePathAllowed()` → `resolveNewPathCanonical()` (realpath of the
    // nearest existing ancestor) instead of the entry-op authorization that 19a/19b
    // exercise. Writing outside the project is the heavier consequence, so it gets
    // its own negative assertion. (19f later removes the link, hence the order.)
    const escapePwn = join(escapeTargetDir, "pwn.txt");
    rmSync(escapePwn, { force: true });
    const escapeWrite = await withCookie(
      "/api/file-tree/write",
      { "content-type": "application/json" },
      "POST",
      { path: join(escapeLink, "pwn.txt"), content: "escaped\n" },
    );
    check(
      "19g POST /api/file-tree/write through a symlinked dir -> 403 and nothing written outside",
      escapeWrite.status === 403 && !existsSync(escapePwn),
      `${escapeWrite.status} wrote=${existsSync(escapePwn)} ${escapeWrite.text.slice(0, 60)}`,
    );

    writeFileSync(deletableFile, "temporary\n");
    const plainDelete = await withCookie(
      "/api/file-tree/delete",
      { "content-type": "application/json" },
      "POST",
      { path: deletableFile },
    );
    check(
      "19d POST /api/file-tree/delete on a plain file inside the root -> 200",
      plainDelete.status === 200 && !existsSync(deletableFile),
      `${plainDelete.status} gone=${!existsSync(deletableFile)}`,
    );

    writeFileSync(renameSource, "move me\n");
    const plainRename = await withCookie(
      "/api/file-tree/rename",
      { "content-type": "application/json" },
      "POST",
      { oldPath: renameSource, newPath: renameTarget },
    );
    check(
      "19e POST /api/file-tree/rename on a plain file inside the root -> 200",
      plainRename.status === 200 && !existsSync(renameSource) && existsSync(renameTarget),
      `${plainRename.status} moved=${existsSync(renameTarget)}`,
    );

    // The intended contract for the link itself: removing the *entry* is allowed
    // and must not touch what it points at.
    const linkDelete = await withCookie(
      "/api/file-tree/delete",
      { "content-type": "application/json" },
      "POST",
      { path: escapeLink },
    );
    check(
      "19f deleting the escape link itself -> 200 and the outside target survives",
      linkDelete.status === 200 && !existsSync(escapeLink) && existsSync(secretFile),
      `${linkDelete.status} link=${existsSync(escapeLink)} target=${existsSync(secretFile)}`,
    );
  } finally {
    rmSync(escapeLink, { force: true });
    rmSync(renameTarget, { force: true });
    rmSync(escapeTargetDir, { recursive: true, force: true });
  }

  // --- POST /api/apps: an out-of-root cwd must be refused (M3) ---
  // `startExternalApp` spawns a process, so the only thing worth asserting here
  // is the authorization gate in front of it. (401 is already covered by the
  // credential matrix / default classifyApiPath branch.)
  const appsOutsideCwd = join(sandbox, "outside-apps");
  mkdirSync(appsOutsideCwd, { recursive: true });
  const appsDenied = await withCookie(
    "/api/apps",
    { "content-type": "application/json" },
    "POST",
    { action: "start", cwd: appsOutsideCwd, filePath: join(appsOutsideCwd, "session.h5ad") },
  );
  check(
    "20 POST /api/apps start with a cwd outside the roots -> 403",
    appsDenied.status === 403,
    `${appsDenied.status} ${appsDenied.text.slice(0, 80)}`,
  );
  rmSync(appsOutsideCwd, { recursive: true, force: true });

  // --- 21a/21b: a `!cmd` credential is resolved from *disk only*, never from a request body (I5) ---
  // `lib/model-config-value.ts` 的 `!cmd` 会真的执行 shell（`/bin/sh -c`），所以「请求体里的
  // `!…` 绝不执行」是这条凭据路径的核心契约：`POST /api/models-config/discover` 只把**磁盘上**
  // 的 apiKey / header 值过 `resolveConfigValue()`，请求体里的 key 当字面量原样发出去。
  // 负向（21a）用不存在的 provider + 一个刚关闭的端口，断言哨兵文件不存在；正向对照（21b）把
  // 同一个 `!cmd` 写进临时 agent dir 的 models.json，断言它**确实**被执行 —— 否则 21a 只是
  // 「解析根本没跑到」的空断言。两条都只 `touch` 一个绝对路径：无网络、无 stdout。
  const bodyExecutedFile = join(agentDir, "request-body-executed");
  const diskExecutedFile = join(agentDir, "disk-value-executed");
  const unreachableBaseUrl = `http://127.0.0.1:${await closedPort()}/v1`;
  const bodyCommand = `!touch ${bodyExecutedFile}`;
  const diskCommand = `!touch ${diskExecutedFile}`;
  rmSync(bodyExecutedFile, { force: true });
  rmSync(diskExecutedFile, { force: true });

  const bodyKeyRun = await withCookie(
    "/api/models-config/discover",
    { "content-type": "application/json" },
    "POST",
    { baseUrl: unreachableBaseUrl, provider: "no-such-provider", apiKey: bodyCommand },
  );
  // 状态码必须是 discover 自己 catch 分支的 500，不能只判 `>= 400`：400 是
  // `isSupportedBaseUrl()` / `discoveryAddressBlockReason()` 的地址校验分支
  // (`app/api/models-config/discover/route.ts`)，在那里被拒绝并不会走到凭据解析。
  // 一旦将来的黑名单把 loopback 也拦掉，`>= 400` 会继续绿而这条断言已经不再验证
  // 「请求体里的 `!cmd` 不执行」。（正向对照 21b 证明解析器确实会被执行。）
  check(
    "21a POST discover with a request-body !cmd fails and never executes it",
    bodyKeyRun.status === 500 && !existsSync(bodyExecutedFile),
    `${bodyKeyRun.status} executed=${existsSync(bodyExecutedFile)} ${bodyKeyRun.text.slice(0, 60)}`,
  );

  // 同一个命令写进磁盘：`storedProviderSecrets()` → `resolveConfigValue()` 必须执行它。
  const modelsJsonPath = join(agentDir, "models.json");
  const modelsJsonDisk = JSON.parse(readFileSync(modelsJsonPath, "utf8"));
  writeFileSync(
    modelsJsonPath,
    JSON.stringify(
      {
        providers: {
          ...modelsJsonDisk.providers,
          execprobe: { api: "openai-completions", baseUrl: unreachableBaseUrl, apiKey: diskCommand },
        },
      },
      null,
      2,
    ),
  );
  const diskKeyRun = await withCookie(
    "/api/models-config/discover",
    { "content-type": "application/json" },
    "POST",
    { baseUrl: unreachableBaseUrl, provider: "execprobe" },
  );
  check(
    "21b the same !cmd stored in models.json does execute (positive control) and is not echoed",
    existsSync(diskExecutedFile)
      && !diskKeyRun.text.includes(diskExecutedFile)
      && !diskKeyRun.text.includes(diskCommand),
    `executed=${existsSync(diskExecutedFile)} echoed=${diskKeyRun.text.includes(diskExecutedFile)} status=${diskKeyRun.status}`,
  );
  rmSync(bodyExecutedFile, { force: true });
  rmSync(diskExecutedFile, { force: true });

  // --- 22a/22b: PUT /api/models-config 的形状闸门（`providers` 必存在且是对象） ---
  // 编辑器路径碰不到这条 400（GET 恒返回 `providers` 对象，客户端再兜一层 `?? {}`），它保护的是
  // 脚本 / 手写请求：body 缺 `providers` 时既不进 merge 也不写盘 —— 否则一次 `{}` 的 PUT 会把
  // models.json（连同凭据）清空。两条都断言**磁盘字节完全一致**，而不是只看状态码：
  // 状态码对了但写了一次等价的空文件，同样是事故。
  const modelsConfigBytes = () => readFileSync(modelsJsonPath, "utf8");

  const shapeEmptyBefore = modelsConfigBytes();
  const shapeEmpty = await withCookie("/api/models-config", { "content-type": "application/json" }, "PUT", {});
  const shapeEmptyBody = jsonOf(shapeEmpty);
  check(
    "22a PUT models-config with {} -> 400 MODELS_CONFIG_SHAPE, file untouched",
    shapeEmpty.status === 400
      && shapeEmptyBody.code === "MODELS_CONFIG_SHAPE"
      && modelsConfigBytes() === shapeEmptyBefore,
    `${shapeEmpty.status} code=${shapeEmptyBody.code} untouched=${modelsConfigBytes() === shapeEmptyBefore} ${shapeEmpty.text.slice(0, 60)}`,
  );

  const shapeNullBefore = modelsConfigBytes();
  const shapeNull = await withCookie(
    "/api/models-config",
    { "content-type": "application/json" },
    "PUT",
    { providers: null, apiKeyConfigured: { alpha: true } },
  );
  const shapeNullBody = jsonOf(shapeNull);
  check(
    "22b PUT models-config with providers: null -> 400 MODELS_CONFIG_SHAPE, file untouched",
    shapeNull.status === 400
      && shapeNullBody.code === "MODELS_CONFIG_SHAPE"
      && modelsConfigBytes() === shapeNullBefore,
    `${shapeNull.status} code=${shapeNullBody.code} untouched=${modelsConfigBytes() === shapeNullBefore} ${shapeNull.text.slice(0, 60)}`,
  );

  // --- 22c/22d/22e: 字段闸门（数值范围与 model 身份）+「留空 = 沿用」往返 ---
  // 三条都从真实的 GET 响应出发（编辑器就是这么做的：GET 脱敏后的整份配置改两笔再 PUT），
  // 负向断言 400 + 磁盘字节不变，正向断言磁盘上的 apiKey 仍是原值。
  const modelsConfigOf = async () => jsonOf(await withCookie("/api/models-config"));
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const modelsConfigBefore = await modelsConfigOf();
  // 下面的 payload 都从 GET 响应重建（编辑器就是这么用的），因此磁盘被前面某一步弄坏时
  // `models[0]` / `models` 可能是 undefined。一行赋值抛 TypeError 会把整个 try 段跳到 catch，
  // 后面二十多条检查全部不再执行、一条根因看起来像「22 之后的全部挂了」。用两个小助手把
  // 这种情形降级成「检查失败」而不是「整段中断」，断言含义不变（磁盘正常时取值完全一样）。
  const alphaModelsOf = (payload) => {
    if (!Array.isArray(payload.providers?.alpha?.models)) {
      payload.providers = { ...(payload.providers ?? {}), alpha: { ...(payload.providers?.alpha ?? {}), models: [] } };
    }
    return payload.providers.alpha.models;
  };
  /** 编辑器里改的是 `providers.alpha.models[0]`；找不到就现造一条，好让负向 payload 仍然「不合法」。 */
  const firstAlphaModelOf = (payload) => {
    const models = alphaModelsOf(payload);
    if (!models[0]) models[0] = { id: "alpha-fast", name: "Alpha Fast" };
    return models[0];
  };

  const badContextPayload = clone(modelsConfigBefore);
  firstAlphaModelOf(badContextPayload).contextWindow = 0;
  const bytesBeforeContext = modelsConfigBytes();
  const badContext = await withCookie("/api/models-config", { "content-type": "application/json" }, "PUT", badContextPayload);
  const badContextBody = jsonOf(badContext);
  check(
    "22c PUT models-config with contextWindow: 0 -> 400 MODELS_CONFIG_INVALID, field path, file untouched",
    badContext.status === 400
      && badContextBody.code === "MODELS_CONFIG_INVALID"
      && Array.isArray(badContextBody.fields)
      && badContextBody.fields.some((field) => String(field?.path).includes("contextWindow"))
      && modelsConfigBytes() === bytesBeforeContext,
    `${badContext.status} code=${badContextBody.code} fields=${JSON.stringify(badContextBody.fields ?? null)} untouched=${modelsConfigBytes() === bytesBeforeContext}`,
  );

  const duplicateIdsPayload = clone(modelsConfigBefore);
  const duplicateModels = alphaModelsOf(duplicateIdsPayload);
  duplicateModels.length = 0;
  duplicateModels.push({ id: "alpha-fast", name: "Alpha Fast" }, { id: "alpha-fast" });
  const bytesBeforeDuplicate = modelsConfigBytes();
  const duplicateIds = await withCookie("/api/models-config", { "content-type": "application/json" }, "PUT", duplicateIdsPayload);
  const duplicateIdsBody = jsonOf(duplicateIds);
  check(
    "22d PUT models-config with a duplicate model id -> 400 MODELS_CONFIG_INVALID, file untouched",
    duplicateIds.status === 400
      && duplicateIdsBody.code === "MODELS_CONFIG_INVALID"
      && Array.isArray(duplicateIdsBody.fields)
      && duplicateIdsBody.fields.some((field) => String(field?.path).endsWith(".id"))
      && modelsConfigBytes() === bytesBeforeDuplicate,
    `${duplicateIds.status} code=${duplicateIdsBody.code} fields=${JSON.stringify(duplicateIdsBody.fields ?? null)} untouched=${modelsConfigBytes() === bytesBeforeDuplicate}`,
  );

  // 正向往返：GET 的 `apiKey` 是脱敏后的 ""，原样 PUT 回去必须把磁盘上的值留着。
  const roundTripPayload = clone(modelsConfigBefore);
  alphaModelsOf(roundTripPayload).push({ id: "alpha-extra", name: "Alpha Extra" });
  const roundTrip = await withCookie("/api/models-config", { "content-type": "application/json" }, "PUT", roundTripPayload);
  const roundTripDisk = JSON.parse(modelsConfigBytes());
  const roundTripAfter = await modelsConfigOf();
  check(
    "22e a normal round trip stays 200 and a blank apiKey keeps the stored value",
    roundTrip.status === 200
      && roundTripPayload.providers.alpha.apiKey === ""
      && roundTripDisk.providers?.alpha?.apiKey === "fixture-a"
      && (roundTripDisk.providers?.alpha?.models ?? []).some((model) => model?.id === "alpha-extra")
      && roundTripAfter.apiKeyConfigured?.alpha === true,
    `${roundTrip.status} diskKey=${roundTripDisk.providers?.alpha?.apiKey} extra=${(roundTripDisk.providers?.alpha?.models ?? []).some((model) => model?.id === "alpha-extra")} configured=${roundTripAfter.apiKeyConfigured?.alpha}`,
  );

  // --- 22f/22g: sanitize 的写盘收敛（cost 四键 / input 模态） ---
  // 编辑器允许半填 cost、也允许勾选历史遗留的 `pdf`；落盘必须被补全 / 收敛到 SDK 认可的枚举，
  // 否则整份 models.json 会被 `ModelConfig.load()` 判为无效。
  const costPayload = clone(await modelsConfigOf());
  firstAlphaModelOf(costPayload).cost = { input: 2 };
  const costRoundTrip = await withCookie("/api/models-config", { "content-type": "application/json" }, "PUT", costPayload);
  const costDisk = JSON.parse(modelsConfigBytes());
  const costOnDisk = (costDisk.providers?.alpha?.models ?? []).find((model) => model?.id === "alpha-fast")?.cost;
  check(
    "22f a half-filled cost group is stored with all four rates",
    costRoundTrip.status === 200
      && JSON.stringify(costOnDisk) === JSON.stringify({ input: 2, output: 0, cacheRead: 0, cacheWrite: 0 }),
    `${costRoundTrip.status} cost=${JSON.stringify(costOnDisk ?? null)}`,
  );

  const modalityPayload = clone(await modelsConfigOf());
  firstAlphaModelOf(modalityPayload).input = ["text", "pdf"];
  const modalityRoundTrip = await withCookie("/api/models-config", { "content-type": "application/json" }, "PUT", modalityPayload);
  const modalityDisk = JSON.parse(modelsConfigBytes());
  const inputOnDisk = (modalityDisk.providers?.alpha?.models ?? []).find((model) => model?.id === "alpha-fast")?.input;
  check(
    "22g an input modality pi cannot load (pdf) is narrowed away on write",
    modalityRoundTrip.status === 200
      && JSON.stringify(inputOnDisk) === JSON.stringify(["text"]),
    `${modalityRoundTrip.status} input=${JSON.stringify(inputOnDisk ?? null)}`,
  );

  // --- 22h: `modelOverrides` 的写盘闸门（override 的 tiers 必须完整 / input 枚举必须合法） ---
  // 与 22c–22g 不同：这条用**固定 payload**，不继承前面任何请求之后的磁盘状态。`ModelOverrideSchema.cost`
  // 是 `Type.Partial(ModelCostSchema)`（顶层 rate 可缺），但它的 `tiers[]` 元素仍是完整的
  // `ModelCostTierSchema`；一个半填 tier 就是整份 models.json 作废，而这正是 override 面板造不出来、
  // `PUT` 脚本能造的形状。负向 + 正向两半放在同一条检查里：只断言 400 而不断言「合法 override 仍能存」
  // 的话，一个「override 一律拒绝」的实现也会绿。
  const fixedModelsPayload = (overrides) => ({
    providers: {
      alpha: {
        api: "openai-completions",
        baseUrl: "https://example.invalid/v1",
        apiKey: "",
        models: [{ id: "alpha-fast", name: "Alpha Fast" }],
        modelOverrides: overrides,
      },
      beta: {
        api: "openai-completions",
        baseUrl: "https://example.invalid/v1",
        apiKey: "",
        models: [{ id: "beta-slow", name: "Beta Slow" }],
      },
    },
  });
  const validOverride = {
    "alpha-fast": {
      cost: { input: 0.5, tiers: [{ inputTokensAbove: 200000, input: 2, output: 3, cacheRead: 0, cacheWrite: 0 }] },
      input: ["text", "image"],
    },
  };
  const bytesBeforeOverride = modelsConfigBytes();
  const badOverride = await withCookie(
    "/api/models-config",
    { "content-type": "application/json" },
    "PUT",
    fixedModelsPayload({ "alpha-fast": { cost: { tiers: [{ inputTokensAbove: 5, input: 1, output: 2, cacheRead: 0 }] } } }),
  );
  const badOverrideBody = jsonOf(badOverride);
  const badOverrideField = (badOverrideBody.fields ?? []).find((field) => String(field?.path).includes("modelOverrides"));
  const badOverrideUntouched = modelsConfigBytes() === bytesBeforeOverride;
  const goodOverride = await withCookie(
    "/api/models-config",
    { "content-type": "application/json" },
    "PUT",
    fixedModelsPayload(validOverride),
  );
  const overrideOnDisk = JSON.parse(modelsConfigBytes()).providers?.alpha?.modelOverrides;
  check(
    "22h a half-filled modelOverride tier is rejected (file untouched) and a complete override still saves",
    badOverride.status === 400
      && badOverrideBody.code === "MODELS_CONFIG_INVALID"
      && String(badOverrideField?.path) === "providers.alpha.modelOverrides.alpha-fast.cost.tiers.0.cacheWrite"
      && badOverrideUntouched
      && goodOverride.status === 200
      && JSON.stringify(overrideOnDisk) === JSON.stringify(validOverride),
    `${badOverride.status} path=${String(badOverrideField?.path)} untouched=${badOverrideUntouched} good=${goodOverride.status} disk=${JSON.stringify(overrideOnDisk ?? null)}`,
  );

  // 22i: provider 完整性闸门（`providerDraftErrors()`，照抄 pi 的合成规则）。
  // 一个只剩 `api` 的 provider 今天只会在 pi 合成时报
  // `must specify "baseUrl", "headers", "compat", "modelOverrides", or "models".`，
  // 而编辑器里「+ Add provider」刚建出来的就是这种形状 —— 保存前就该拦住。
  const bytesBeforeDraft = modelsConfigBytes();
  const emptyProvider = await withCookie(
    "/api/models-config",
    { "content-type": "application/json" },
    "PUT",
    {
      providers: {
        alpha: { api: "openai-completions", baseUrl: "https://example.invalid/v1", models: [{ id: "alpha-fast" }] },
        draft: { api: "openai-completions" },
      },
    },
  );
  const emptyProviderBody = jsonOf(emptyProvider);
  const emptyProviderIssue = (emptyProviderBody.fields ?? []).find((field) => String(field?.path) === "providers.draft");
  const emptyProviderUntouched = modelsConfigBytes() === bytesBeforeDraft;
  const oauthWithoutBaseUrl = await withCookie(
    "/api/models-config",
    { "content-type": "application/json" },
    "PUT",
    {
      providers: {
        alpha: { api: "openai-completions", baseUrl: "https://example.invalid/v1", models: [{ id: "alpha-fast" }] },
        draft: { oauth: "anthropic" },
      },
    },
  );
  const oauthBody = jsonOf(oauthWithoutBaseUrl);
  const oauthIssue = (oauthBody.fields ?? []).find((field) => String(field?.path) === "providers.draft.baseUrl");
  check(
    "22i a provider pi cannot compose is rejected before the write",
    emptyProvider.status === 400
      && emptyProviderBody.code === "MODELS_CONFIG_INVALID"
      && String(emptyProviderIssue?.message ?? "").includes("还是空的")
      && emptyProviderUntouched
      && oauthWithoutBaseUrl.status === 400
      && String(oauthIssue?.message ?? "").includes("oauth")
      && modelsConfigBytes() === bytesBeforeDraft,
    `${emptyProvider.status} issue=${emptyProviderIssue?.path}/${emptyProviderIssue?.message ?? ""} untouched=${emptyProviderUntouched} oauth=${oauthWithoutBaseUrl.status} oauthPath=${oauthIssue?.path ?? "-"}`,
  );

  // --- 22j/22k: 读盘口径与 pi 一致（BOM / `//` 注释 / 尾逗号 / 空文件） ---
  // 这三样 pi 的加载器都接受（`JSON.parse(stripJsonComments(stripBom(content)))`），而裸
  // `JSON.parse()` 会把它们判成「解析失败」：面板列不出 provider，PUT 恒定 500 —— 文件没坏，
  // 但设置页永久存不了。22j 断言「读得出来 + 存得回去」，22k 断言空文件可修、半截文件拒写。
  // 两条都会改 fixture 的 models.json，所以每条都先备份、最后按字节还原。
  const originalModelsBytes = modelsConfigBytes();
  try {
    const commented = `\uFEFF{\n  // 手写注释：pi 允许\n  "providers": {\n`
      + `    "alpha": { "api": "openai-completions", "baseUrl": "https://example.invalid/v1",`
      + ` "models": [{ "id": "alpha-fast" },] },\n  },\n}\n`;
    writeFileSync(modelsJsonPath, commented, "utf8");
    const jsoncGet = await withCookie("/api/models-config");
    const jsoncBody = jsonOf(jsoncGet);
    const jsoncNotice = String(jsoncBody.configNotice ?? "");
    const jsoncReadable = jsoncGet.status === 200
      && Boolean(jsoncBody.providers?.alpha)
      && jsoncBody.configError === undefined
      && jsoncNotice.includes("注释");
    // 原样 PUT 回去（编辑器就是这么做的）：带 revision，必须 200，且落盘是标准 JSON。
    const jsoncPut = await withCookie(
      "/api/models-config",
      { "content-type": "application/json", "x-models-config-revision": jsoncGet.headers["x-models-config-revision"] ?? "" },
      "PUT",
      { providers: jsoncBody.providers, configNotice: jsoncBody.configNotice },
    );
    const jsoncDisk = modelsConfigBytes();
    let jsoncDiskParses = true;
    try { JSON.parse(jsoncDisk); } catch { jsoncDiskParses = false; }
    check(
      "22j a commented + BOM + trailing-comma file reads and saves (pi's own reading) and lands as plain JSON",
      jsoncReadable && jsoncPut.status === 200 && jsoncDiskParses
        && JSON.parse(jsoncDisk).providers?.alpha?.models?.[0]?.id === "alpha-fast"
        // 注释没了（`//` 在 `"https://…"` 里还有，所以只能找注释正文）
        && !jsoncDisk.includes("手写注释"),
      `read=${jsoncReadable} notice=${jsoncNotice ? "yes" : "no"} put=${jsoncPut.status} plain=${jsoncDiskParses} ${jsoncPut.text.slice(0, 80)}`,
    );

    // 空文件：比 pi 更宽的一处（pi 报 parse error），一次保存就能写回合法 JSON。
    writeFileSync(modelsJsonPath, "", "utf8");
    const blankGet = await withCookie("/api/models-config");
    const blankBody = jsonOf(blankGet);
    const blankPut = await withCookie(
      "/api/models-config",
      { "content-type": "application/json" },
      "PUT",
      { providers: { alpha: { api: "openai-completions", baseUrl: "https://example.invalid/v1", models: [{ id: "alpha-fast" }] } } },
    );
    let blankRepaired = false;
    try { blankRepaired = JSON.parse(modelsConfigBytes()).providers?.alpha?.models?.[0]?.id === "alpha-fast"; } catch { blankRepaired = false; }
    // 半截文件：可能还能手工抢救 → GET 宽容提示、PUT 拒绝（500）且磁盘字节不变。
    const truncated = '{"providers": {"alpha": {"baseUrl": "https://exam';
    writeFileSync(modelsJsonPath, truncated, "utf8");
    const truncatedGet = await withCookie("/api/models-config");
    const truncatedGetBody = jsonOf(truncatedGet);
    const truncatedPut = await withCookie(
      "/api/models-config",
      { "content-type": "application/json" },
      "PUT",
      { providers: { alpha: { api: "openai-completions", models: [{ id: "alpha-fast" }] } } },
    );
    check(
      "22k an empty file is repairable, a truncated one is refused (500, actionable, bytes untouched)",
      blankGet.status === 200 && blankBody.configError === undefined && blankPut.status === 200 && blankRepaired
        && truncatedGet.status === 200 && typeof truncatedGetBody.configError === "string"
        && truncatedPut.status === 500 && String(jsonOf(truncatedPut).error ?? "").includes("修复文件语法")
        && modelsConfigBytes() === truncated,
      `blank=${blankGet.status}/${blankPut.status} repaired=${blankRepaired} truncated=${truncatedGet.status}/${truncatedPut.status} untouched=${modelsConfigBytes() === truncated}`,
    );
  } finally {
    writeFileSync(modelsJsonPath, originalModelsBytes, "utf8");
  }

  // --- 22l: 符号链接要「写穿」，失效链接要拒绝（不能把链接换成普通文件） ---
  // 原子写是「临时文件 + rename」，rename 落在链接路径上会把链接本身替换掉，而链接目标
  // 保持旧内容 —— 面板一切正常，用户的 dotfiles 那份永远停在旧版本，且没有任何报错。
  // 这条用例是那个行为的分界：链接必须**还是链接**，目标必须**真的更新**。
  let symlinkState = "not started";
  try {
    const linkTarget = join(agentDir, "dotfiles-models.json");
    writeFileSync(linkTarget, originalModelsBytes, "utf8");
    rmSync(modelsJsonPath, { force: true });
    symlinkSync(linkTarget, modelsJsonPath);
    const linkedGet = await withCookie("/api/models-config");
    const linkedPayload = jsonOf(linkedGet);
    const linkedPut = await withCookie(
      "/api/models-config",
      { "content-type": "application/json" },
      "PUT",
      {
        providers: {
          ...(linkedPayload.providers ?? {}),
          symlinked: { api: "openai-completions", baseUrl: "https://example.invalid/v1", models: [{ id: "m" }] },
        },
      },
    );
    const stillLink = lstatSync(modelsJsonPath).isSymbolicLink();
    const targetNow = JSON.parse(readFileSync(linkTarget, "utf8"));
    // 失效链接：目标删掉之后 GET 必须说清楚，PUT 必须拒绝，且链接不能被普通文件顶掉。
    rmSync(linkTarget, { force: true });
    const danglingGet = await withCookie("/api/models-config");
    const danglingPut = await withCookie(
      "/api/models-config",
      { "content-type": "application/json" },
      "PUT",
      { providers: { alpha: { api: "openai-completions", models: [{ id: "alpha-fast" }] } } },
    );
    const linkSurvivedDangling = lstatSync(modelsJsonPath).isSymbolicLink();
    symlinkState = `put=${linkedPut.status} link=${stillLink} target=${Boolean(targetNow.providers?.symlinked)} dangling=${danglingGet.status}/${danglingPut.status} survived=${linkSurvivedDangling}`;
    check(
      "22l a symlinked models.json is written through (link survives, target updates) and a dangling link is refused",
      linkedPut.status === 200 && stillLink && targetNow.providers?.symlinked?.models?.[0]?.id === "m"
        && danglingGet.status === 200 && String(jsonOf(danglingGet).configError ?? "").includes("符号链接")
        && danglingPut.status === 500 && linkSurvivedDangling,
      symlinkState,
    );
  } catch (error) {
    // 这条用例要用 `symlinkSync`：不支持的挂载（Windows 无权限、部分网络卷）会 EPERM。
    // 那是**异常**而不是断言失败，不接住就会从 try 里逃出去、把后面 24a/25a/25b 等几十条
    // 一起变哑（一条根因看起来像「22 之后全挂了」）。降级成一条 FAIL，其余照跑。
    check(
      "22l a symlinked models.json is written through (link survives, target updates) and a dangling link is refused",
      false,
      `threw: ${error instanceof Error ? error.message : String(error)}${symlinkState === "not started" ? "" : ` | ${symlinkState}`}`,
    );
  } finally {
    // 先删**链接本身**（`rmSync` 不跟随链接），再写回原始字节：否则 link 还指着刚被删掉的目标。
    rmSync(modelsJsonPath, { force: true });
    writeFileSync(modelsJsonPath, originalModelsBytes, "utf8");
  }

  // 25a/25b: 并发栅栏（`X-Models-Config-Revision`）。GET 给版本号，PUT 带上它就必须与磁盘一致；
  // 不带 = 无条件写（老客户端 / 脚本零影响）。冲突时磁盘字节一个都不动。
  const revisionOf = (res) => res.headers["x-models-config-revision"] ?? "";
  const freshGet = await withCookie("/api/models-config");
  const currentRevision = revisionOf(freshGet);
  const bytesBeforeConflict = modelsConfigBytes();
  const staleRevisionPayload = await modelsConfigOf();
  const conflict = await withCookie(
    "/api/models-config",
    { "content-type": "application/json", "x-models-config-revision": "deadbeef".repeat(4) },
    "PUT",
    staleRevisionPayload,
  );
  const conflictBody = jsonOf(conflict);
  const conflictUntouched = modelsConfigBytes() === bytesBeforeConflict;
  const matching = await withCookie(
    "/api/models-config",
    { "content-type": "application/json", "x-models-config-revision": currentRevision },
    "PUT",
    staleRevisionPayload,
  );
  // 内容没变的重存必须**仍是同一个 revision**（原子写会换 mtime，用 mtime 就会在这里造出假冲突）
  const afterMatch = await withCookie("/api/models-config");
  check(
    "25a a stale revision is rejected with 409 and the file is untouched",
    freshGet.status === 200
      && /^[0-9a-f]{32}$/.test(currentRevision)
      && conflict.status === 409
      && conflictBody.code === "MODELS_CONFIG_CONFLICT"
      && conflictUntouched,
    `${freshGet.status} rev=${currentRevision.slice(0, 8)}… conflict=${conflict.status} code=${conflictBody.code} untouched=${conflictUntouched}`,
  );
  // 不带头的 PUT 必须照旧能写（老客户端 / 脚本 / curl 的兼容契约）。
  const unconditional = await withCookie(
    "/api/models-config",
    { "content-type": "application/json" },
    "PUT",
    staleRevisionPayload,
  );
  const afterUnconditional = await withCookie("/api/models-config");
  check(
    "25b the current revision and a header-less PUT both still write, keeping the revision stable",
    matching.status === 200
      && unconditional.status === 200
      && afterMatch.status === 200
      && revisionOf(afterMatch) === currentRevision
      && revisionOf(afterUnconditional) === currentRevision,
    `match=${matching.status} unconditional=${unconditional.status} `
      + `rev-after=${revisionOf(afterUnconditional).slice(0, 8)}… rev-before=${currentRevision.slice(0, 8)}…`,
  );

  // 24a: 改 model id 时 model 级 headers 必须跟着走（§11）。磁盘上按 id 存 header 值，
  // 值从不回传浏览器 —— 没有 `modelIdFrom` 的话，改个 id 保存一次就把认证头永久删掉了。
  // 三步走编辑器真实路径：① 写一个 model 级 header ② GET 拿回脱敏值（''）③ 只改 id + 带别名 PUT。
  const seededConfig = await modelsConfigOf();
  const seededModel = firstAlphaModelOf(seededConfig);
  seededModel.headers = { "X-Tenant": "acme" };
  const seedWrite = await withCookie("/api/models-config", { "content-type": "application/json" }, "PUT", seededConfig);
  const redactedConfig = await modelsConfigOf();
  const redactedModel = alphaModelsOf(redactedConfig)[0];
  const redactedValue = redactedModel?.headers?.["X-Tenant"];
  if (redactedModel) {
    redactedModel.id = "alpha-fast-renamed";
    alphaModelsOf(redactedConfig)[0] = redactedModel;
  }
  const renamed = await withCookie(
    "/api/models-config",
    { "content-type": "application/json" },
    "PUT",
    { ...redactedConfig, modelIdFrom: { alpha: { "alpha-fast-renamed": "alpha-fast" } } },
  );
  const renamedDisk = JSON.parse(modelsConfigBytes());
  const renamedEntry = (renamedDisk.providers?.alpha?.models ?? [])
    .find((model) => model?.id === "alpha-fast-renamed");
  check(
    "24a renaming a model id keeps its on-disk headers through modelIdFrom",
    seedWrite.status === 200
      // GET 只给空串（写-only），这是后续断言的前提
      && redactedValue === ""
      && renamed.status === 200
      && renamedEntry?.headers?.["X-Tenant"] === "acme"
      && !("modelIdFrom" in renamedDisk),
    `seed=${seedWrite.status} redacted=${JSON.stringify(redactedValue)} rename=${renamed.status} `
      + `entry=${JSON.stringify(renamedEntry ?? null).slice(0, 100)} uiKey=${"modelIdFrom" in renamedDisk}`,
  );

  // --- 23a–23c: deferred media keeps the block index and the payload is fetchable ---
  const deferredMedia = await withCookie(`/api/sessions/${mediaSessionId}?includeState&limit=50&deferMedia=1`);
  const deferredBody = jsonOf(deferredMedia);
  const deferredResult = (deferredBody.context?.messages ?? []).find((message) => message?.role === "toolResult");
  const deferredImage = deferredResult?.content?.[1];
  check(
    "23a deferMedia=1 keeps the image block (index 1) and strips only its payload",
    deferredMedia.status === 200
      && deferredResult?.content?.length === 2
      && deferredResult?.content?.[0]?.type === "text"
      && deferredImage?.type === "image"
      && deferredImage?.mimeType === "image/png"
      && deferredImage?.deferred === true
      && !("data" in (deferredImage ?? {})),
    `${deferredMedia.status} blocks=${deferredResult?.content?.length} image=${JSON.stringify(deferredImage ?? null).slice(0, 120)}`,
  );

  const mediaPayload = await withCookie(
    `/api/sessions/${mediaSessionId}/media?kind=image&toolCallId=${MEDIA_TOOL_CALL_ID}&blockIndex=1`,
  );
  const mediaPayloadBody = jsonOf(mediaPayload);
  check(
    "23b the media endpoint returns the stripped payload for that block index",
    mediaPayload.status === 200
      && mediaPayloadBody.data === MEDIA_BASE64
      && mediaPayloadBody.mimeType === "image/png",
    `${mediaPayload.status} data=${String(mediaPayloadBody.data ?? "").slice(0, 16)}... mime=${mediaPayloadBody.mimeType ?? "-"}`,
  );

  // 反向对照：不带 deferMedia 时 base64 原样在 context 里 —— 证明「剥」是 defer 干的，
  // 也不是会话文件本身缺数据。
  const inlineMedia = await withCookie(`/api/sessions/${mediaSessionId}?includeState&limit=50`);
  const inlineBody = jsonOf(inlineMedia);
  const inlineImage = (inlineBody.context?.messages ?? [])
    .find((message) => message?.role === "toolResult")?.content?.[1];
  check(
    "23c without deferMedia the inline base64 is still in the context payload",
    inlineMedia.status === 200
      && inlineImage?.type === "image"
      && inlineImage?.data === MEDIA_BASE64
      && inlineImage?.deferred === undefined,
    `${inlineMedia.status} data=${String(inlineImage?.data ?? "").slice(0, 16)}...`,
  );

  // --- 28a: a malformed legacy message must not 500 the session read ---
  //
  // Session files are parsed without validation (SDK: "old versions, forks, or
  // hand-edited files can contain messages with null/missing content"). The UI
  // always asks for `deferThinking=1&deferMedia=1`, and that map used to throw on
  // shapes the SDK passes through untouched (string content, a `thinking` block
  // with no text). §18 listed this as the remaining hole after 0.8.173 hardened
  // `applyContextDeferral`; this pins the behaviour instead of trusting the read.
  {
    const legacyId = randomUUID();
    const legacyPath = sessionFilePathFor(legacyId, reparentStamp);
    writeFileSync(
      legacyPath,
      [
        { type: "session", version: 3, id: legacyId, timestamp: reparentStamp, cwd },
        { type: "message", id: "legacy-1", parentId: null, timestamp: reparentStamp, message: { role: "user", content: "legacy turn" } },
        // string content (pre-array format)
        { type: "message", id: "legacy-2", parentId: "legacy-1", timestamp: reparentStamp, message: { role: "assistant", content: "legacy text", provider: "alpha", model: "alpha-fast" } },
        // a thinking block with no `thinking` string
        { type: "message", id: "legacy-3", parentId: "legacy-2", timestamp: reparentStamp, message: { role: "assistant", content: [{ type: "thinking" }, { type: "text", text: "answer" }], provider: "alpha", model: "alpha-fast" } },
        // tool-result content that is not an array
        { type: "message", id: "legacy-4", parentId: "legacy-3", timestamp: reparentStamp, message: { role: "toolResult", toolCallId: "call-legacy", content: null } },
      ].map((entry) => JSON.stringify(entry)).join("\n") + "\n",
    );
    const legacyRead = await withCookie(`/api/sessions/${legacyId}?includeState&limit=50&deferThinking=1&deferMedia=1`);
    let legacyBody = {};
    try { legacyBody = JSON.parse(legacyRead.text); } catch { legacyBody = {}; }
    const legacyMessages = legacyBody.context?.messages ?? [];
    check(
      "28a a malformed legacy message does not 500 the deferred session read",
      legacyRead.status === 200 && legacyMessages.length === 4,
      `status=${legacyRead.status} messages=${legacyMessages.length}`,
    );
  }

  // --- 26a–26d: DELETE reparents children without touching anything else ---
  //
  // 诚实说明：这四条是**回归护栏**，不是旧缺陷的探测器 —— 旧实现（读全文 +
  // `writeFileSync` 原地重写）同样能让它们变绿。旧实现真正的风险是**崩溃窗口**与
  // **与正在运行的 child 抢写**，黑盒 HTTP 断言观测不到（要让一个会话真正 busy
  // 需要一个会挂住的 provider，见 docs/tech-debt.md §19）。所以这里钉的是行为语义
  // （只改首行 / 根会话删键 / 兄弟零改动 / mode 不变），原子性与 busy 跳过由
  // `lib/session-reparent.test.mjs` 的单测 + 代码形状保证。
  {
    const childBodyBefore = readFileSync(reparentChildPath, "utf8").split("\n").slice(1);
    // Capture the mode instead of hardcoding 0664: the assertion is "unchanged",
    // and a hardcoded literal made this check depend on the runner's umask.
    const childModeBefore = statSync(reparentChildPath).mode & 0o777;
    const siblingBefore = readFileSync(reparentSiblingPath, "utf8");
    const deleted = await withCookie(`/api/sessions/${reparentParentId}`, { "content-type": "application/json" }, "DELETE");
    const childAfter = readFileSync(reparentChildPath, "utf8").split("\n");
    const childHeaderAfter = JSON.parse(childAfter[0]);
    check(
      "26a DELETE reparents the child to the deleted session's parent",
      deleted.status === 200 && sameFile(childHeaderAfter.parentSession, reparentGrandPath),
      `${deleted.status} parent=${baseName(childHeaderAfter.parentSession)}`,
    );
    check(
      "26b the reparent rewrite touches only the header line",
      childAfter.slice(1).join("\n") === childBodyBefore.join("\n")
        && (statSync(reparentChildPath).mode & 0o777) === childModeBefore,
      `body=${childAfter.slice(1).join("\n") === childBodyBefore.join("\n")} mode=${(statSync(reparentChildPath).mode & 0o777).toString(8)}->${childModeBefore.toString(8)}`,
    );
    check(
      "26c a sibling that is not a child stays byte-identical",
      readFileSync(reparentSiblingPath, "utf8") === siblingBefore,
      `changed=${readFileSync(reparentSiblingPath, "utf8") !== siblingBefore}`,
    );

    const rootDeleted = await withCookie(`/api/sessions/${reparentRootId}`, { "content-type": "application/json" }, "DELETE");
    const rootChildHeader = JSON.parse(readFileSync(reparentRootChildPath, "utf8").split("\n")[0]);
    check(
      "26d deleting a root session drops the child's parentSession key",
      rootDeleted.status === 200 && !("parentSession" in rootChildHeader),
      `${rootDeleted.status} keys=${Object.keys(rootChildHeader).join(",")}`,
    );
  }

  // --- 26e/26f: a deleted parent must not rewrite a child that is running ---
  //
  // The reparent rewrite is atomic now, but the riskier half is the busy child: a
  // child mid-run is still appending, so rewriting its file would race the writer.
  // §19 recorded this as the one thing no black-box test covered — it needs a
  // session that is genuinely busy, which a `sleep` in shell mode provides.
  {
    const busyParentId = randomUUID();
    const busyChildId = randomUUID();
    const busyParentPath = sessionFilePathFor(busyParentId, reparentStamp);
    const busyChildPath = sessionFilePathFor(busyChildId, reparentStamp);
    writeFileSync(busyParentPath, `${JSON.stringify({ type: "session", version: 3, id: busyParentId, timestamp: reparentStamp, cwd })}\n`);
    writeFileSync(
      busyChildPath,
      `${JSON.stringify({ type: "session", version: 3, id: busyChildId, timestamp: reparentStamp, cwd, parentSession: busyParentPath })}\n`
        + `${JSON.stringify({ type: "message", id: "busy-child-1", parentId: null, timestamp: reparentStamp, message: { role: "user", content: "keep me running" } })}\n`,
    );

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    // Shell mode marks the wrapper busy for the whole run (`busyOperations.add("bash")`).
    const bashPromise = withCookie(
      `/api/agent/${busyChildId}`,
      { "content-type": "application/json" },
      "POST",
      { type: "bash", command: "sleep 12", excludeFromContext: true },
      30000,
    );

    // The FIRST request also starts the wrapper (extensions, skills, prompt), which
    // takes seconds — polling the observable is what makes this test honest.
    let busy = false;
    for (let attempt = 0; attempt < 60 && !busy; attempt += 1) {
      await sleep(250);
      const stateRes = await withCookie(`/api/agent/${busyChildId}`);
      try {
        busy = stateRes.status === 200 && JSON.parse(stateRes.text).running === true;
      } catch {
        busy = false;
      }
    }

    // Snapshot AFTER the run started: only the DELETE's own write may change it.
    const busyBytesBefore = readFileSync(busyChildPath, "utf8");
    const busyDeleted = await withCookie(`/api/sessions/${busyParentId}`, { "content-type": "application/json" }, "DELETE");
    const busyBytesAfter = readFileSync(busyChildPath, "utf8");
    const busyChildHeader = JSON.parse(busyBytesAfter.split("\n")[0]);
    // Compare the recorded path as a string: the parent no longer exists, so
    // `sameFile()` (realpathSync) would report false for the *skipped* child too.
    const stillParented = busyChildHeader.parentSession === busyParentPath;
    check(
      "26e deleting a parent leaves a running child byte-identical",
      busy
        && busyDeleted.status === 200
        && busyBytesAfter === busyBytesBefore
        && stillParented,
      `busy=${busy} delete=${busyDeleted.status} bytes=${busyBytesAfter === busyBytesBefore} still-parented=${stillParented}`,
    );

    await bashPromise.catch(() => {});
    // Same directory, same moment: the atomic write must not leave a temp file.
    const strayTemps = readdirSync(sessionsDir).filter((name) => name.startsWith(".") && name.endsWith(".tmp"));
    check("26f the atomic write leaves no temp files behind", strayTemps.length === 0, strayTemps.join(",") || "none");
  }

  // --- 27a: a destroyed wrapper ends its open SSE stream ---
  //
  // The idle timer (10 min), a project-trust change and DELETE all destroy the
  // wrapper while a browser stream stays open; the old code left that stream
  // heartbeating forever against a listener list nobody publishes to, so the next
  // prompt's reply never streamed and only a reconcile could recover it silently.
  {
    const detachedId = randomUUID();
    const detachedPath = sessionFilePathFor(detachedId, reparentStamp);
    writeFileSync(detachedPath, `${JSON.stringify({ type: "session", version: 3, id: detachedId, timestamp: reparentStamp, cwd })}\n`);

    const abort = new AbortController();
    const streamRes = await fetch(`http://127.0.0.1:${PORT}/api/agent/${detachedId}/events?replay=1`, {
      headers: { cookie },
      signal: abort.signal,
    });
    const reader = streamRes.body.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    const readUntil = async (predicate, deadlineMs) => {
      const deadline = Date.now() + deadlineMs;
      while (Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) return { done: true, seen };
        seen += decoder.decode(value, { stream: true });
        if (predicate(seen)) return { done: false, seen };
      }
      return { done: false, seen };
    };

    const connected = await readUntil((text) => text.includes('"connected"'), 5000);
    const deleted = await withCookie(`/api/sessions/${detachedId}`, { "content-type": "application/json" }, "DELETE");
    const afterDelete = await readUntil(() => false, 3000);
    abort.abort();

    check(
      "27a destroying the wrapper tells the open stream and ends it",
      streamRes.status === 200
        && connected.seen.includes('"connected"')
        && deleted.status === 200
        && afterDelete.done === true
        && afterDelete.seen.includes("session_detached"),
      `status=${streamRes.status} connected=${connected.seen.includes('"connected"')} delete=${deleted.status} closed=${afterDelete.done} detached=${afterDelete.seen.includes("session_detached")}`,
    );
  }

  // --- password-disabled workflow: Host/Origin still apply ---
  await stopServer();
  rmSync(authFile, { force: true });
  await startServer();
  check("16 no web-auth.json GET /api/sessions -> 200", (await rawRequest({ path: "/api/sessions" })).status === 200);
  check(
    "16b no web-auth.json but Host: evil.example -> 403",
    (await rawRequest({ path: "/api/sessions", headers: { host: "evil.example" } })).status === 403,
  );

  // --- an explicit allow-list is authoritative even when a password is set (ADR-0005) ---
  await stopServer();
  writeFileSync(
    authFile,
    JSON.stringify({ enabled: true, passwordHash: bcrypt.hashSync(PASSWORD, 10) }, null, 2),
    { mode: 0o600 },
  );
  await restartServer({ ANNOVIBE_ALLOWED_HOSTS: "app.example.com" });
  check(
    "16c an explicit ANNOVIBE_ALLOWED_HOSTS restores the Host gate -> 403",
    (await rawRequest({ path: "/api/sessions", headers: { host: "evil.example" } })).status === 403,
  );
  check(
    "16d the listed hostname is admitted (401 without a cookie)",
    (await rawRequest({ path: "/api/sessions", headers: { host: "app.example.com" } })).status === 401,
  );

  // --- HTTPS deployments opt in to Secure cookies ---
  await stopServer();
  writeFileSync(
    authFile,
    JSON.stringify({ enabled: true, passwordHash: bcrypt.hashSync(PASSWORD, 10) }, null, 2),
    { mode: 0o600 },
  );
  await restartServer({ ANNOVIBE_HTTPS: "1" });
  const secureLogin = await rawRequest({
    method: "POST",
    path: "/api/auth/login",
    headers: { "content-type": "application/json" },
    body: { password: PASSWORD },
  });
  check(
    "17 ANNOVIBE_HTTPS=1 marks the cookie Secure",
    secureLogin.status === 200 && /;\s*Secure/i.test(String(secureLogin.headers["set-cookie"])),
    String(secureLogin.headers["set-cookie"]).slice(0, 80),
  );

  // --- 30a–30d: subagent drill-down (GET /api/sessions/<id>/subagents/<runId>) ---
  //
  // The drill-down serves a child session and a `*_output.md` that this fixture
  // does not have, so these four assertions pin the boundary instead of the happy
  // path: unauthenticated → 401, an id that no run directory and no meta ever
  // named → 404 with no absolute path in the body, and two closed parameter
  // enums → 400 with a stable `code`. The payload itself is pinned by
  // `lib/subagent-timeline.test.mjs` / `lib/subagent-output.test.mjs` /
  // `lib/subagent-runs.test.mjs`; a true end-to-end drill-down needs a real
  // pi-subagents run (see docs/manual-verify-checklist.md), which is why 30b is
  // the not-found branch rather than a timeline page.
  {
    // This block runs after `web-auth.json` was rewritten with a fresh bcrypt
    // salt, which changes the token signing secret — the `cookie` captured at the
    // top of the file no longer verifies, so log in again instead of reusing it.
    const relogin = await rawRequest({
      method: "POST",
      path: "/api/auth/login",
      headers: { "content-type": "application/json" },
      body: { password: PASSWORD },
    });
    const drillCookie = cookieFrom(relogin.headers["set-cookie"]);
    const drill = (path) => rawRequest({ path, headers: { cookie: drillCookie } });
    const codeOf = (text) => {
      try {
        return JSON.parse(String(text ?? "")).code ?? "";
      } catch {
        return "";
      }
    };

    const drillSessionId = randomUUID();
    const drillStamp = new Date(Date.now() - 50_000).toISOString();
    writeSessionFixture(drillSessionId, drillStamp, [
      { type: "session", version: 3, id: drillSessionId, timestamp: drillStamp, cwd },
      { type: "message", id: randomUUID().slice(0, 8), parentId: null, timestamp: drillStamp, message: { role: "user", content: "drill-down fixture" } },
    ]);
    const drillBase = `/api/sessions/${drillSessionId}/subagents/${randomUUID()}`;

    const unauthDrill = await rawRequest({ path: drillBase });
    check(
      "30a subagent drill-down without a cookie -> 401",
      relogin.status === 200 && unauthDrill.status === 401,
      `login=${relogin.status} drill=${unauthDrill.status}`,
    );

    const missingRun = await drill(drillBase);
    const missingRunBody = String(missingRun.text ?? "");
    check(
      "30b drill-down of an unobserved runId -> 404 with no absolute path",
      missingRun.status === 404
        && codeOf(missingRunBody) === "RUN_NOT_FOUND"
        && !missingRunBody.includes("/tmp/")
        && !missingRunBody.includes("sessions/"),
      `${missingRun.status} ${missingRunBody.slice(0, 80)}`,
    );

    const badView = await drill(`${drillBase}?view=nope`);
    check(
      "30c drill-down view=nope -> 400 INVALID_VIEW",
      badView.status === 400 && codeOf(badView.text) === "INVALID_VIEW",
      `${badView.status} code=${codeOf(badView.text)}`,
    );

    const badLimit = await drill(`${drillBase}?limit=0`);
    check(
      "30d drill-down limit=0 -> 400 INVALID_LIMIT",
      badLimit.status === 400 && codeOf(badLimit.text) === "INVALID_LIMIT",
      `${badLimit.status} code=${codeOf(badLimit.text)}`,
    );

    // --- 30e–30j: subagent control plane (POST /api/agent/<id> → subagent_*) ---
    //
    // This fixture has no pi-subagents package, so the *unavailable* branch is the
    // one a real deployment hits first: `subagent_capabilities` must answer 200 with
    // an explicit `available: false` (never a missing field, never a 500), and the
    // acting commands must refuse with a closed 501 code **without** hanging on an
    // RPC. The validation assertions (30g/30h) run before any capability probe, so
    // they stay fast and prove “422 costs zero RPC” at the HTTP layer too. The happy
    // path needs a real pi-subagents install — see docs/manual-verify-checklist.md;
    // payload shapes are pinned by lib/subagent-control-*.test.mjs.
    {
      const agentBase = `/api/agent/${drillSessionId}`;
      const control = (body, headers = {}) => rawRequest({
        method: "POST",
        path: agentBase,
        headers: { "content-type": "application/json", cookie: drillCookie, ...headers },
        body,
        timeout: 30000,
      });

      const capabilities = await control({ type: "subagent_capabilities" });
      const capabilitiesBody = (() => {
        try {
          return JSON.parse(String(capabilities.text ?? ""));
        } catch {
          return {};
        }
      })();
      const controlCaps = capabilitiesBody?.data ?? {};
      check(
        "30e subagent_capabilities -> 200 with an explicit available:false snapshot",
        capabilities.status === 200
          && controlCaps.available === false
          && Array.isArray(controlCaps.actions)
          && controlCaps.actions.length === 0
          && typeof controlCaps.source === "string"
          && controlCaps.events !== undefined,
        `${capabilities.status} ${JSON.stringify(controlCaps).slice(0, 120)}`,
      );

      const unavailableStatus = await control({ type: "subagent_status", id: "r1" });
      check(
        "30f subagent_status without pi-subagents -> 501 SUBAGENT_UNAVAILABLE",
        unavailableStatus.status === 501
          && codeOf(unavailableStatus.text) === "SUBAGENT_UNAVAILABLE",
        `${unavailableStatus.status} code=${codeOf(unavailableStatus.text)}`,
      );

      const blankMessage = await control({ type: "subagent_steer", id: "r1", message: "   " });
      check(
        "30g subagent_steer with a blank message -> 422 SUBAGENT_INVALID_PARAMS",
        blankMessage.status === 422
          && codeOf(blankMessage.text) === "SUBAGENT_INVALID_PARAMS",
        `${blankMessage.status} code=${codeOf(blankMessage.text)}`,
      );

      // `dir` is a real upstream status param (an async run directory). Accepting it
      // from a browser would let the caller pick a server path, so it is a 422 here.
      const extraDir = await control({ type: "subagent_status", id: "r1", dir: "/tmp/agents/run-3" });
      const extraDirBody = String(extraDir.text ?? "");
      check(
        "30h subagent_status with a dir param -> 422 and no path echoed back",
        extraDir.status === 422
          && codeOf(extraDirBody) === "SUBAGENT_INVALID_PARAMS"
          && !extraDirBody.includes("/tmp/"),
        `${extraDir.status} ${extraDirBody.slice(0, 80)}`,
      );

      const anonymous = await rawRequest({
        method: "POST",
        path: agentBase,
        headers: { "content-type": "application/json" },
        body: { type: "subagent_capabilities" },
      });
      check(
        "30i subagent control without a cookie -> 401",
        anonymous.status === 401,
        String(anonymous.status),
      );

      const crossSite = await control({ type: "subagent_capabilities" }, {
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
      });
      check(
        "30j subagent control with a cross-site Origin -> 403",
        crossSite.status === 403,
        String(crossSite.status),
      );
    }
  }

} catch (error) {
  check("api smoke completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await stopServer();
  rmSync(sandbox, { recursive: true, force: true });
}

const failed = report.filter((r) => !r.ok);
// Strict equality, same guard as `scripts/ui-smoke.mjs`: a `check(...)` that silently
// stops running (an early `return`, a fixture that failed to seed, a renamed branch)
// otherwise reads as "all green" — the failure count is 0 either way. Adding or removing
// an assertion means updating this number, and the docs that quote it.
const expectedChecks = 149;
if (report.length !== expectedChecks) {
  console.error(`expected ${expectedChecks} checks, ran ${report.length} — update expectedChecks if this is intentional`);
}
console.log(`\n${report.length - failed.length}/${report.length} checks passed`);
process.exit(failed.length || report.length !== expectedChecks ? 1 : 0);
