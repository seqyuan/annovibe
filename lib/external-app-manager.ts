import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { createServer } from "net";
import { existsSync, mkdirSync, statSync } from "fs";
import { join, relative, resolve } from "path";
import { randomBytes } from "crypto";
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
const MAX_LOG_LINES = 160;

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

function assertProjectFile(appType: ExternalAppType, cwdInput: string, filePathInput: string): { cwd: string; filePath: string } {
  const cwd = resolve(cwdInput);
  const filePath = resolve(filePathInput);
  const rel = relative(cwd, filePath);
  if (!rel || rel.startsWith("..") || rel.startsWith("/") || rel.startsWith("\\")) {
    throw new Error(`${extensionLabelForApp(appType).toUpperCase()} file must be inside the active project.`);
  }
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    throw new Error(`${extensionLabelForApp(appType).toUpperCase()} file not found.`);
  }
  if (!hasAllowedExtension(appType, filePath)) {
    throw new Error(`Only ${extensionLabelForApp(appType)} files can be opened with ${titleForApp(appType)}.`);
  }
  return { cwd, filePath };
}

function resolveH5adexpCommand(): { command: string; argsPrefix: string[] } {
  const localBin = resolve(process.cwd(), "..", "h5adexp", "bin", "h5adexp.mjs");
  if (existsSync(localBin)) {
    return { command: process.execPath, argsPrefix: [localBin] };
  }
  const pathDirs = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  const commandNames = process.platform === "win32" ? ["h5adexp.cmd", "h5adexp.exe", "h5adexp"] : ["h5adexp"];
  const found = pathDirs.some((dir) => commandNames.some((name) => existsSync(join(dir, name))));
  if (!found) {
    throw new Error("h5adexp is not installed or not available on PATH. Install it with `npm install -g @seqyuan/h5adexp`, or keep a local ../h5adexp checkout next to annovibe.");
  }
  return { command: "h5adexp", argsPrefix: [] };
}

function localStexpPackageDir(): string | null {
  const localDir = resolve(process.cwd(), "..", "stexp");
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
      env: {
        ...process.env,
        ...kernel.env,
        ANNOVIBE_APP_ID: app.id,
        ANNOVIBE_STEXP_PATH: app.filePath,
        ANNOVIBE_RDS_PATH: app.filePath,
      },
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
    env: {
      ...process.env,
      H5ADEXP_HOME: runtimeHome,
      ANNOVIBE_APP_ID: app.id,
    },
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
  const { cwd, filePath } = assertProjectFile(appType, input.cwd, input.filePath);
  const key = appKey({ appType, cwd, filePath, sessionId: input.sessionId });
  const existing = [...registry().values()].find((app) =>
    appKey({ appType: app.appType, cwd: app.cwd, filePath: app.filePath, sessionId: app.sessionId }) === key
  );
  if (existing) {
    normalizeExisting(existing);
    if (existing.status === "starting" || existing.status === "running") {
      existing.lastActivity = new Date().toISOString();
      return existing;
    }
    registry().delete(existing.id);
  }

  const id = randomBytes(9).toString("hex");
  const port = await findFreePort();
  const startedAt = new Date().toISOString();
  const url = `/api/apps/${encodeURIComponent(id)}/`;
  const directUrl = `http://127.0.0.1:${port}/`;
  const app: ExternalAppInstance = {
    id,
    appType,
    title: titleForApp(appType),
    filePath,
    cwd,
    sessionId: input.sessionId ?? null,
    port,
    pid: null,
    status: "starting",
    url,
    directUrl,
    startedAt,
    lastActivity: startedAt,
    logs: [],
  };

  const child = await spawnExternalApp(app, input.origin || "http://localhost:30141");

  app.child = child;
  app.pid = child.pid ?? null;
  registry().set(id, app);

  child.stdout.on("data", (chunk) => {
    appendLog(app, chunk);
    if (app.status === "starting") app.status = "running";
    app.lastActivity = new Date().toISOString();
  });
  child.stderr.on("data", (chunk) => {
    appendLog(app, chunk);
    if (app.status === "starting" && (String(chunk).includes("Listening on") || String(chunk).includes("[h5adexp] Ready"))) {
      app.status = "running";
    }
  });
  child.on("error", (error) => {
    app.status = "error";
    app.error = error.message;
    appendLog(app, error.message);
  });
  child.on("exit", (code, signal) => {
    app.status = code === 0 || signal === "SIGTERM" ? "stopped" : "error";
    app.error = app.status === "error" ? `${app.title} exited with code ${code ?? "null"} signal ${signal ?? "null"}` : app.error;
    appendLog(app, `process exited: code=${code ?? "null"} signal=${signal ?? "null"}`);
  });

  await new Promise((resolve) => setTimeout(resolve, STARTUP_GRACE_MS));
  normalizeExisting(app);
  if (app.status === "starting" && isProcessAlive(app.pid)) app.status = "running";
  return app;
}

export function getExternalApp(id: string): ExternalAppInstance | null {
  const app = registry().get(id);
  return app ? normalizeExisting(app) : null;
}

export function serializeExternalApp(app: ExternalAppInstance) {
  const normalized = normalizeExisting(app);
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
    logs: normalized.logs,
    error: normalized.error,
  };
}

export async function stopExternalApp(id: string): Promise<ExternalAppInstance | null> {
  const app = registry().get(id);
  if (!app) return null;
  app.lastActivity = new Date().toISOString();
  if (app.child && isProcessAlive(app.pid)) {
    app.child.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (isProcessAlive(app.pid)) app.child.kill("SIGKILL");
  }
  app.status = "stopped";
  return app;
}
