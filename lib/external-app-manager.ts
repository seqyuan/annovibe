import { execFile, spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { createServer } from "net";
import { existsSync, mkdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { assertExternalAppPaths, ExternalAppInputError, scrubExternalAppEnv } from "./external-app-guard.ts";
import { getAllowedFileRoots } from "./file-access.ts";
import { randomBytes } from "crypto";
import { promisify } from "util";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { defaultKernelPlotPolicy, resolveKernel, type ResolvedKernel } from "@seqyuan/kernel-lite-core";

export type ExternalAppType = "stexp" | "h5adexp";
export type ExternalAppStatus = "starting" | "running" | "stopped" | "error";

export interface ExternalAppInstance {
  id: string;
  appType: ExternalAppType;
  title: string;
  filePath: string;
  cwd: string;
  sessionId: string | null;
  port: number;
  pid: number | null;
  status: ExternalAppStatus;
  url: string;
  directUrl: string;
  startedAt: string;
  lastActivity: string;
  logs: string[];
  error?: string;
  child?: ChildProcessWithoutNullStreams;
}

declare global {
  var __annovibeExternalApps: Map<string, ExternalAppInstance> | undefined;
}

const STARTUP_GRACE_MS = 900;
const H5ADEXP_STARTUP_TIMEOUT_MS = 45_000;
const H5ADEXP_READINESS_POLL_MS = 250;
const H5ADEXP_HEALTH_TIMEOUT_MS = 1_500;
const MAX_LOG_LINES = 160;
const PROCESS_TIMEOUT_MS = 2_500;
/**
 * `findFreePort()` closes its probe socket before the child binds, so the port can
 * be taken in between (TOCTOU). The child then dies with an address-in-use error.
 * Re-picking a port is the only fix available over CLI args (we cannot hand the
 * child a bound socket), so a launch gets a few attempts.
 */
const MAX_START_ATTEMPTS = 3;
const ADDRESS_IN_USE_RE = /EADDRINUSE|address already in use|Address already in use/i;
const execFileAsync = promisify(execFile);

function registry(): Map<string, ExternalAppInstance> {
  if (!globalThis.__annovibeExternalApps) globalThis.__annovibeExternalApps = new Map();
  return globalThis.__annovibeExternalApps;
}

function appKey(input: { appType: string; filePath: string; cwd: string; sessionId?: string | null }): string {
  return `${input.appType}:${input.cwd}:${input.sessionId ?? ""}:${input.filePath}`;
}

function appendLog(app: ExternalAppInstance, chunk: unknown): void {
  const text = String(chunk);
  const lines = text.split(/\r?\n/).filter(Boolean);
  app.logs.push(...lines.map((line) => `[${new Date().toISOString()}] ${line}`));
  if (app.logs.length > MAX_LOG_LINES) app.logs.splice(0, app.logs.length - MAX_LOG_LINES);
}

function isProcessAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function normalizeExisting(app: ExternalAppInstance): ExternalAppInstance {
  if ((app.status === "starting" || app.status === "running") && !isProcessAlive(app.pid)) {
    app.status = "stopped";
    app.error ??= `${app.title} process is no longer running.`;
  }
  return app;
}

function childStillOwns(app: ExternalAppInstance, child: ChildProcessWithoutNullStreams): boolean {
  return app.child === child;
}

/**
 * Kill every live child. Registered once on `exit` only — see `ensureExitHooks()`.
 */
function killAllChildren(reason: string): void {
  for (const app of registry().values()) {
    if (!app.child) continue;
    try {
      if (isProcessAlive(app.pid)) app.child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
    app.status = "stopped";
    appendLog(app, `killed on ${reason}`);
  }
}

let exitHooksInstalled = false;

/**
 * The children (h5adexp / R `stexp`) are separate processes: nothing kills them
 * when this server goes away. On a normal shutdown `exit` fires and we SIGKILL
 * them here.
 *
 * Deliberately **no** SIGINT/SIGTERM listeners: registering one removes Node's
 * default termination for that signal, and `next start` has its own handlers —
 * hijacking them to save a child process would trade a leak for a hung server.
 * The residual (SIGKILL / OOM: no handler can run, so the children survive) is
 * recorded in `docs/tech-debt.md` §60 instead of being papered over.
 */
function ensureExitHooks(): void {
  if (exitHooksInstalled) return;
  exitHooksInstalled = true;
  process.once("exit", () => killAllChildren("server exit"));
}

async function getProcessRssBytes(pid: number | null): Promise<number | null> {
  if (!pid || !isProcessAlive(pid)) return null;
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "rss=", "-p", String(pid)], { timeout: PROCESS_TIMEOUT_MS });
    const rssKb = Number(stdout.trim().split(/\s+/)[0]);
    return Number.isFinite(rssKb) ? rssKb * 1024 : null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timeout);
  }
}

function readinessUrl(app: ExternalAppInstance): string {
  return `http://127.0.0.1:${app.port}/api/health`;
}

export async function waitForExternalAppReady(app: ExternalAppInstance, timeoutMs?: number): Promise<boolean> {
  normalizeExisting(app);
  if (app.status === "error" || app.status === "stopped") return false;

  if (app.appType !== "h5adexp") {
    await sleep(STARTUP_GRACE_MS);
    normalizeExisting(app);
    if (app.status === "starting" && isProcessAlive(app.pid)) app.status = "running";
    return app.status === "running";
  }

  const deadline = Date.now() + (timeoutMs ?? H5ADEXP_STARTUP_TIMEOUT_MS);
  let lastError = "";

  while (Date.now() < deadline) {
    const normalized = normalizeExisting(app);
    if (normalized.status === "error" || normalized.status === "stopped") return false;

    try {
      const response = await fetchWithTimeout(readinessUrl(app), H5ADEXP_HEALTH_TIMEOUT_MS);
      if (response.ok) {
        app.status = "running";
        app.error = undefined;
        app.lastActivity = new Date().toISOString();
        return true;
      }
      lastError = `health returned HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }

    await sleep(H5ADEXP_READINESS_POLL_MS);
  }

  if (app.status === "starting") {
    app.error = `${app.title} did not become ready within ${timeoutMs ?? H5ADEXP_STARTUP_TIMEOUT_MS}ms${lastError ? `; last error: ${lastError}` : ""}.`;
    appendLog(app, app.error);
  }
  return false;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function extensionsForApp(appType: ExternalAppType): string[] {
  return appType === "h5adexp" ? [".h5ad"] : [".rds", ".qs"];
}

function extensionLabelForApp(appType: ExternalAppType): string {
  return extensionsForApp(appType).join(" or ");
}

function hasAllowedExtension(appType: ExternalAppType, filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return extensionsForApp(appType).some((extension) => lower.endsWith(extension));
}

function titleForApp(appType: ExternalAppType): string {
  return appType === "h5adexp" ? "H5AD Exp" : "stexp";
}

function assertProjectFile(
  appType: ExternalAppType,
  cwdInput: string,
  filePathInput: string,
  allowedRoots: Iterable<string>,
): { cwd: string; filePath: string } {
  if (!hasAllowedExtension(appType, filePathInput)) {
    throw new ExternalAppInputError(
      400,
      `Only ${extensionLabelForApp(appType)} files can be opened with ${titleForApp(appType)}.`,
    );
  }
  return assertExternalAppPaths(cwdInput, filePathInput, allowedRoots);
}

/**
 * 本地兄弟 checkout 的锚点 —— **不再是 `process.cwd()`**。
 *
 * 这里要找的只有一种布局：开发本仓时 `h5adexp` / `stexp` 的源码就在隔壁。用 cwd 当锚点，
 * 全局安装的语义完全变了：cwd 是用户启动服务的**任意**目录，于是
 * 「工程父目录里恰好有个 `h5adexp/`」会让 `node <父目录>/h5adexp/bin/h5adexp.mjs` 被 spawn，
 * R 侧同理 `install.packages(<父目录>/stexp)`。那不是意图，只是一次路径猜中 ——
 * 与 `next.config.mjs` 那条「全局安装时 cwd 是任意目录，不要用它」的规则同一个错误。
 *
 * 所以只在**能证明 cwd 就是本仓源码 checkout** 时才认可兄弟目录：`package.json` 的 `name`
 * 必须是本包，且目录里有 `.git`。判据是可验证的事实，不是一次巧合；另开一个显式后门
 * `ANNOVIBE_DEV_SIBLINGS_ROOT`，给多仓分开检出的开发者。
 *
 * `null` = 不探兄弟目录，直接走 PATH。`resolveH5adexpCommand()` 的报错文案会告诉用户
 * 怎么装、或者怎么指路，所以这条降级不是静默的。
 */
const DEV_CHECKOUT_PACKAGE_NAMES = new Set(["annovibe", "@seqyuan/annovibe"]);
let cachedSiblingRoot: string | null | undefined;

function computeDevSiblingCheckoutRoot(): string | null {
  const explicit = process.env.ANNOVIBE_DEV_SIBLINGS_ROOT?.trim();
  if (explicit) return resolve(explicit);
  try {
    const cwd = process.cwd();
    const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { name?: unknown };
    if (typeof manifest?.name !== "string" || !DEV_CHECKOUT_PACKAGE_NAMES.has(manifest.name)) return null;
    if (!existsSync(join(cwd, ".git"))) return null;
    return resolve(cwd, "..");
  } catch {
    // 没有 package.json / 不是 JSON / 无权限：不猜，交给 PATH。
    return null;
  }
}

function devSiblingCheckoutRoot(): string | null {
  if (cachedSiblingRoot === undefined) cachedSiblingRoot = computeDevSiblingCheckoutRoot();
  return cachedSiblingRoot;
}

function resolveH5adexpCommand(): { command: string; argsPrefix: string[] } {
  const siblingRoot = devSiblingCheckoutRoot();
  const localBin = siblingRoot ? resolve(siblingRoot, "h5adexp", "bin", "h5adexp.mjs") : null;
  if (localBin && existsSync(localBin)) {
    return { command: process.execPath, argsPrefix: [localBin] };
  }
  const pathDirs = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  const commandNames = process.platform === "win32" ? ["h5adexp.cmd", "h5adexp.exe", "h5adexp"] : ["h5adexp"];
  const found = pathDirs.some((dir) => commandNames.some((name) => existsSync(join(dir, name))));
  if (!found) {
    throw new Error(
      "h5adexp is not installed or not available on PATH. Install it with `npm install -g h5adexp`. "
      + "When developing alongside a local checkout, set ANNOVIBE_DEV_SIBLINGS_ROOT to the directory "
      + "containing `h5adexp/` and restart (the value is resolved once per process). "
      + "The current working directory is deliberately never used for this.",
    );
  }
  return { command: "h5adexp", argsPrefix: [] };
}

function localStexpPackageDir(): string | null {
  // 与 `resolveH5adexpCommand()` 同一个锚点：为什么不能用 cwd 见 `devSiblingCheckoutRoot()`。
  const siblingRoot = devSiblingCheckoutRoot();
  if (!siblingRoot) return null;
  const localDir = resolve(siblingRoot, "stexp");
  return existsSync(join(localDir, "DESCRIPTION")) ? localDir : null;
}

async function resolveRKernel(cwd: string): Promise<ResolvedKernel> {
  return resolveKernel({
    language: "r",
    cwd,
    policy: defaultKernelPlotPolicy,
  });
}

function rExpressionForStexp(app: ExternalAppInstance, localPackageDir: string | null): string {
  const installLine = localPackageDir
    ? [
      "if (!requireNamespace('stexp', quietly = TRUE)) {",
      `install.packages(${JSON.stringify(localPackageDir)}, repos = NULL, type = 'source')`,
      "}",
    ].join("\n")
    : "if (!requireNamespace('stexp', quietly = TRUE)) stop('The stexp R package is required. Install it in the selected AnnoVibe R kernel environment.')";
  return [
    installLine,
    "stexp::run_app(",
    `  file = ${JSON.stringify(app.filePath)},`,
    "  host = '127.0.0.1',",
    `  port = ${app.port},`,
    "  launch.browser = FALSE",
    ")",
  ].join("\n");
}

async function spawnExternalApp(app: ExternalAppInstance, origin: string): Promise<ChildProcessWithoutNullStreams> {
  if (app.appType === "stexp") {
    const kernel = await resolveRKernel(app.cwd);
    const localPackageDir = localStexpPackageDir();
    appendLog(app, `Using R kernel: ${kernel.command} ${kernel.args.join(" ")} (${kernel.source}${kernel.kernelId ? `:${kernel.kernelId}` : ""})`);
    if (localPackageDir) appendLog(app, `Using local stexp package source: ${localPackageDir}`);
    return spawn(kernel.command, [
      ...kernel.args,
      "-e",
      rExpressionForStexp(app, localPackageDir),
    ], {
      cwd: app.cwd,
      env: scrubExternalAppEnv(process.env, {
        ...kernel.env,
        ANNOVIBE_APP_ID: app.id,
        ANNOVIBE_STEXP_PATH: app.filePath,
        ANNOVIBE_RDS_PATH: app.filePath,
      }),
    });
  }

  const runtimeHome = join(getAgentDir(), "apps", "h5adexp", app.id);
  mkdirSync(runtimeHome, { recursive: true });
  const h5adexp = resolveH5adexpCommand();
  return spawn(h5adexp.command, [
    ...h5adexp.argsPrefix,
    "serve",
    "--file",
    app.filePath,
    "--host",
    "127.0.0.1",
    "--port",
    String(app.port),
    "--embed",
    "--origin",
    origin,
    "--runtime-home",
    runtimeHome,
  ], {
    cwd: app.cwd,
    env: scrubExternalAppEnv(process.env, {
      H5ADEXP_HOME: runtimeHome,
      ANNOVIBE_APP_ID: app.id,
    }),
  });
}

export async function startExternalApp(input: {
  appType: ExternalAppType;
  filePath: string;
  cwd: string;
  sessionId?: string | null;
  origin?: string | null;
}): Promise<ExternalAppInstance> {
  const appType = input.appType;
  // 根集合在这里取一次：`assertExternalAppPaths()` 需要它来**真正**判定 cwd 是否可访问
  // （它自己不再拿 `[cwd]` 和自己比 —— 那是恒真式，见 lib/external-app-guard.ts）。
  const allowedRoots = await getAllowedFileRoots();
  const { cwd, filePath } = assertProjectFile(appType, input.cwd, input.filePath, allowedRoots);
  const key = appKey({ appType, cwd, filePath, sessionId: input.sessionId });
  const existing = [...registry().values()].find((app) =>
    appKey({ appType: app.appType, cwd: app.cwd, filePath: app.filePath, sessionId: app.sessionId }) === key
  );
  if (existing) {
    normalizeExisting(existing);
    if (existing.status === "starting" || existing.status === "running") {
      existing.lastActivity = new Date().toISOString();
      if (existing.status === "starting") await waitForExternalAppReady(existing);
      return existing;
    }
    registry().delete(existing.id);
  }

  ensureExitHooks();

  const id = randomBytes(9).toString("hex");
  const startedAt = new Date().toISOString();
  const url = `/api/apps/${encodeURIComponent(id)}`;
  const app: ExternalAppInstance = {
    id,
    appType,
    title: titleForApp(appType),
    filePath,
    cwd,
    sessionId: input.sessionId ?? null,
    port: await findFreePort(),
    pid: null,
    status: "starting",
    url,
    directUrl: "",
    startedAt,
    lastActivity: startedAt,
    logs: [],
  };

  const origin = input.origin || "http://localhost:30141";

  for (let attempt = 1; attempt <= MAX_START_ATTEMPTS; attempt += 1) {
    const logStart = app.logs.length;
    app.port = attempt === 1 ? app.port : await findFreePort();
    app.directUrl = `http://127.0.0.1:${app.port}/`;
    const child = await spawnExternalApp(app, origin);
    app.child = child;
    app.pid = child.pid ?? null;
    registry().set(id, app);

    const markRunning = (text: string) => {
      if (app.status === "starting" && (app.appType !== "h5adexp" || text.includes("Listening on") || text.includes("[h5adexp] Ready"))) {
        app.status = "running";
      }
    };

    child.stdout.on("data", (chunk) => {
      if (!childStillOwns(app, child)) return;
      appendLog(app, chunk);
      markRunning(String(chunk));
      app.lastActivity = new Date().toISOString();
    });
    child.stderr.on("data", (chunk) => {
      if (!childStillOwns(app, child)) return;
      appendLog(app, chunk);
      markRunning(String(chunk));
    });
    child.on("error", (error) => {
      if (!childStillOwns(app, child)) return;
      app.status = "error";
      app.error = error.message;
      appendLog(app, error.message);
    });
    child.on("exit", (code, signal) => {
      // A retry replaces `app.child`; both attempts share the same `app` object, so
      // a late exit from the abandoned one must not overwrite the new attempt.
      if (!childStillOwns(app, child)) return;
      app.status = code === 0 || signal === "SIGTERM" ? "stopped" : "error";
      app.error = app.status === "error" ? `${app.title} exited with code ${code ?? "null"} signal ${signal ?? "null"}` : app.error;
      appendLog(app, `process exited: code=${code ?? "null"} signal=${signal ?? "null"}`);
    });

    await waitForExternalAppReady(app);
    const failed = app.status === "error" || app.status === "stopped";
    // Only the log lines of THIS attempt count: earlier attempts' "address in use"
    // text must not make every later attempt look like the same failure.
    const portTaken = failed && ADDRESS_IN_USE_RE.test(app.logs.slice(logStart).join("\n"));
    if (!portTaken || attempt === MAX_START_ATTEMPTS) break;
    appendLog(app, `port ${app.port} was taken between probe and spawn; retrying`);
    app.child = undefined;
    app.pid = null;
    app.status = "starting";
    app.error = undefined;
  }

  return app;
}

export function getExternalApp(id: string): ExternalAppInstance | null {
  const app = registry().get(id);
  return app ? normalizeExisting(app) : null;
}

export function listExternalApps(): ExternalAppInstance[] {
  return [...registry().values()].map((app) => normalizeExisting(app));
}

export async function serializeExternalApp(app: ExternalAppInstance) {
  const normalized = normalizeExisting(app);
  const rssBytes = await getProcessRssBytes(normalized.pid);
  const now = Date.now();
  const startedAtMs = Date.parse(normalized.startedAt);
  return {
    id: normalized.id,
    appType: normalized.appType,
    title: normalized.title,
    filePath: normalized.filePath,
    cwd: normalized.cwd,
    sessionId: normalized.sessionId,
    port: normalized.port,
    pid: normalized.pid,
    status: normalized.status,
    url: normalized.url,
    directUrl: normalized.directUrl,
    startedAt: normalized.startedAt,
    lastActivity: normalized.lastActivity,
    uptimeMs: Number.isFinite(startedAtMs) ? Math.max(0, now - startedAtMs) : null,
    rssBytes,
    running: normalized.status === "starting" || normalized.status === "running",
    logs: normalized.logs,
    error: normalized.error,
  };
}

export async function serializeExternalApps(apps: ExternalAppInstance[]) {
  return Promise.all(apps.map((app) => serializeExternalApp(app)));
}

export async function stopExternalApp(id: string): Promise<ExternalAppInstance | null> {
  const app = registry().get(id);
  if (!app) return null;
  app.lastActivity = new Date().toISOString();
  // `isProcessAlive` answers for the pid; the child object answers for **our**
  // child (a reaped / reused pid would otherwise look alive for ever).
  const stillRunning = () => (app.child
    ? app.child.exitCode === null && app.child.signalCode === null
    : isProcessAlive(app.pid));
  if (app.child && stillRunning()) {
    app.child.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (stillRunning()) app.child.kill("SIGKILL");
    // SIGKILL is not synchronous for the caller: wait briefly, then say what is
    // true. Reporting "stopped" while the process still answers is the 0.8.203
    // failure shape (a status word pretending to be a fact).
    for (let i = 0; i < 10 && stillRunning(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (stillRunning()) {
      app.status = "error";
      app.error = `${app.title} did not exit after SIGKILL (pid ${app.pid ?? "unknown"}).`;
      appendLog(app, app.error);
      return app;
    }
  }
  app.status = "stopped";
  return app;
}
