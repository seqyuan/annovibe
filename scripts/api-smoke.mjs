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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const agentDir = mkdtempSync(join(tmpdir(), "annovibe-api-"));
if (!agentDir.startsWith(tmpdir())) {
  throw new Error(`refusing to run outside ${tmpdir()}: ${agentDir}`);
}

const cwd = join(agentDir, "cwd");
// Two extra project dirs with *different* project settings (15t): 用来断言 `?cwd=` 的缓存/设置
// 互不污染。两个目录都在允许根里（各自是 annovibe-projects.json 的注册项目）。
const settingsCwdA = join(agentDir, "settings-a");
const settingsCwdB = join(agentDir, "settings-b");
const skillDir = join(agentDir, "skills", "demo");
const outsideFile = join(agentDir, "outside.txt");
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

// Three minimal legal sessions so the pagination checks have something to page.
const encodedCwd = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
const sessionsDir = join(agentDir, "sessions", encodedCwd);
mkdirSync(sessionsDir, { recursive: true });
for (let i = 0; i < 3; i += 1) {
  const id = randomUUID();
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

let child = null;
let serverLog = "";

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
  const withCookie = (path, extraHeaders = {}, method = "GET", body) =>
    rawRequest({ method, path, headers: { cookie, ...extraHeaders }, body });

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
  check("11 Host: evil.example -> 403", (await noAuth("/api/sessions", { host: "evil.example" })).status === 403);
  check(
    "12 cross-site Origin -> 403 even with a cookie",
    (
      await withCookie("/api/sessions", {
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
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

  const browseParent = mkdtempSync(join(agentDir, "browse-parent-"));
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
  // 用 agentDir 下的兄弟目录而不是 `/etc`，这样「允许根恰好是 /」的宿主也不会让断言失真。
  const outsideCwd = join(agentDir, "outside-project");
  mkdirSync(outsideCwd, { recursive: true });
  const modelsOutside = await withCookie(`/api/models?cwd=${encodeURIComponent(outsideCwd)}`);
  check(
    "15r GET /api/models?cwd=<existing dir outside the roots> -> 400",
    modelsOutside.status === 400,
    `${modelsOutside.status} ${modelsOutside.text.slice(0, 80)}`,
  );

  // 不存在：realpath 失败同样落到 400（与上面「越界」是两条不同的拒绝分支）。
  const missingCwd = join(agentDir, "no-such-project");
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

  // --- password-disabled workflow: Host/Origin still apply ---
  await stopServer();
  rmSync(authFile, { force: true });
  await startServer();
  check("16 no web-auth.json GET /api/sessions -> 200", (await rawRequest({ path: "/api/sessions" })).status === 200);
  check(
    "16b no web-auth.json but Host: evil.example -> 403",
    (await rawRequest({ path: "/api/sessions", headers: { host: "evil.example" } })).status === 403,
  );

  // --- HTTPS deployments opt in to Secure cookies ---
  await stopServer();
  writeFileSync(
    authFile,
    JSON.stringify({ enabled: true, passwordHash: bcrypt.hashSync(PASSWORD, 10) }, null, 2),
    { mode: 0o600 },
  );
  await startServer({ ANNOVIBE_HTTPS: "1" });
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
} catch (error) {
  check("api smoke completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await stopServer();
  rmSync(agentDir, { recursive: true, force: true });
}

const failed = report.filter((r) => !r.ok);
console.log(`\n${report.length - failed.length}/${report.length} checks passed`);
process.exit(failed.length ? 1 : 0);
