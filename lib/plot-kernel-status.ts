import { execFile } from "child_process";
import { type Dirent } from "fs";
import { readdir, readFile, readlink, stat } from "fs/promises";
import { join, resolve } from "path";
import { promisify } from "util";
import { readAnnoVibeSettings } from "./annovibe-settings";
import { getRpcSession } from "./rpc-manager";

const execFileAsync = promisify(execFile);

export type PlotKernelLanguage = "python" | "r";

export interface PlotKernelProcess {
  pid: number;
  ppid: number;
  rssBytes: number;
  language: PlotKernelLanguage;
  command: string;
  cwd: string | null;
  sessionId: string | null;
  lastActivity: string | null;
  source: "process";
}

export interface PlotKernelStatus {
  totalBytes: number;
  currentSessionBytes: number;
  kernels: PlotKernelProcess[];
  projects: Record<string, number>;
  generatedAt: string;
  precision: "process";
}

interface ProcessRow {
  pid: number;
  ppid: number;
  rssBytes: number;
  command: string;
}

interface RunOwnerInfo {
  cwd: string;
  sessionId: string;
  language: PlotKernelLanguage;
  updatedMs: number;
}

const PROCESS_TIMEOUT_MS = 2500;
const RECENT_RUN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const STOP_GRACE_MS = 1500;

function isLanguage(value: unknown): value is PlotKernelLanguage {
  return value === "python" || value === "r";
}

function parsePs(output: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\s\S]+)$/);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssBytes: Number(match[3]) * 1024,
      command: match[4],
    });
  }
  return rows;
}

function detectWarmKernelLanguage(command: string): PlotKernelLanguage | null {
  if (/(^|\s|\/)R\s+--slave\s+--vanilla(\s|$)/.test(command)) return "r";
  if (!command.includes("WARMPLOT_KERNEL_RESPONSE")) return null;
  if (/(^|\s)R(\s|$)|--slave|--vanilla/.test(command)) return "r";
  if (/(^|\s)python[0-9.]*\s/i.test(command) || command.includes("python")) return "python";
  return null;
}

async function getProcessCwd(pid: number): Promise<string | null> {
  try {
    return resolve(await readlink(`/proc/${pid}/cwd`));
  } catch {
    try {
      const { stdout } = await execFileAsync("pwdx", [String(pid)], { timeout: PROCESS_TIMEOUT_MS });
      const match = stdout.match(/^\d+:\s*(.+)\s*$/);
      return match?.[1] ? resolve(match[1]) : null;
    } catch {
      return null;
    }
  }
}

async function readProcessTable(): Promise<ProcessRow[]> {
  try {
    const { stdout } = await execFileAsync("ps", ["-axo", "pid=,ppid=,rss=,command="], { timeout: PROCESS_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 });
    return parsePs(stdout);
  } catch {
    const { stdout } = await execFileAsync("ps", ["-eo", "pid=,ppid=,rss=,args="], { timeout: PROCESS_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 });
    return parsePs(stdout);
  }
}

async function scanRecentRunOwners(cwd: string | null): Promise<RunOwnerInfo[]> {
  if (!cwd) return [];
  const runsRoot = join(cwd, ".pi", "kernel-lite", "sessions");
  const owners: RunOwnerInfo[] = [];
  let sessionDirs: Dirent<string>[];
  try {
    sessionDirs = await readdir(runsRoot, { withFileTypes: true });
  } catch {
    return owners;
  }

  const cutoff = Date.now() - RECENT_RUN_WINDOW_MS;
  for (const sessionDir of sessionDirs) {
    if (!sessionDir.isDirectory()) continue;
    const runsDir = join(runsRoot, sessionDir.name, "runs");
    let runDirs: Dirent<string>[];
    try {
      runDirs = await readdir(runsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const runDir of runDirs) {
      if (!runDir.isDirectory()) continue;
      const manifestPath = join(runsDir, runDir.name, "manifest.json");
      try {
        const [info, raw] = await Promise.all([stat(manifestPath), readFile(manifestPath, "utf8")]);
        if (info.mtimeMs < cutoff) continue;
        const manifest = JSON.parse(raw) as { ownerId?: unknown; language?: unknown };
        if (typeof manifest.ownerId !== "string" || !isLanguage(manifest.language)) continue;
        owners.push({
          cwd,
          sessionId: manifest.ownerId,
          language: manifest.language,
          updatedMs: info.mtimeMs,
        });
      } catch {
        continue;
      }
    }
  }
  return owners.sort((a, b) => b.updatedMs - a.updatedMs);
}

function inferSessionId(input: {
  cwd: string | null;
  language: PlotKernelLanguage;
  sessionId?: string | null;
  owners: RunOwnerInfo[];
}): string | null {
  if (input.sessionId) {
    const current = input.owners.find((owner) => owner.sessionId === input.sessionId && owner.language === input.language);
    if (current) return current.sessionId;
  }
  return input.owners.find((owner) => owner.language === input.language)?.sessionId ?? null;
}

function latestOwnerActivity(kernels: PlotKernelProcess[], owners: RunOwnerInfo[]): PlotKernelProcess[] {
  return kernels.map((kernel) => {
    const owner = owners.find((item) =>
      item.language === kernel.language &&
      item.sessionId === kernel.sessionId &&
      (!kernel.cwd || resolve(item.cwd) === kernel.cwd)
    );
    return owner ? { ...kernel, lastActivity: new Date(owner.updatedMs).toISOString() } : { ...kernel, lastActivity: null };
  });
}

export async function getPlotKernelStatus(input: { cwd?: string | null; sessionId?: string | null } = {}): Promise<PlotKernelStatus> {
  const rows = await readProcessTable();
  const candidates = await Promise.all(rows.flatMap((row) => {
    const language = detectWarmKernelLanguage(row.command);
    if (!language) return [];
    return [getProcessCwd(row.pid).then((processCwd) => ({
      row,
      language,
      cwd: processCwd ? resolve(processCwd) : input.cwd ? resolve(input.cwd) : null,
    }))];
  }));

  const ownerCwds = [...new Set([
    ...(input.cwd ? [resolve(input.cwd)] : []),
    ...candidates.map((candidate) => candidate.cwd).filter((cwd): cwd is string => !!cwd),
  ])];
  const owners = (await Promise.all(ownerCwds.map((cwd) => scanRecentRunOwners(cwd)))).flat();

  const detected = candidates.map((candidate): PlotKernelProcess | null => {
    const matchingOwners = candidate.cwd
      ? owners.filter((owner) => resolve(owner.cwd) === candidate.cwd)
      : owners;
    if (candidate.language === "r" && !matchingOwners.some((owner) => owner.language === "r")) return null;
    return {
      pid: candidate.row.pid,
      ppid: candidate.row.ppid,
      rssBytes: candidate.row.rssBytes,
      language: candidate.language,
      command: candidate.row.command,
      cwd: candidate.cwd,
      sessionId: inferSessionId({ cwd: candidate.cwd, language: candidate.language, sessionId: input.sessionId ?? null, owners: matchingOwners }),
      lastActivity: null,
      source: "process",
    };
  });
  const kernels = latestOwnerActivity(
    detected.filter((kernel): kernel is PlotKernelProcess => kernel !== null),
    owners,
  );

  const projects: Record<string, number> = {};
  for (const kernel of kernels) {
    if (!kernel.cwd) continue;
    projects[kernel.cwd] = (projects[kernel.cwd] ?? 0) + kernel.rssBytes;
  }

  return {
    totalBytes: kernels.reduce((sum, kernel) => sum + kernel.rssBytes, 0),
    currentSessionBytes: kernels
      .filter((kernel) => input.sessionId && kernel.sessionId === input.sessionId)
      .reduce((sum, kernel) => sum + kernel.rssBytes, 0),
    kernels,
    projects,
    generatedAt: new Date().toISOString(),
    precision: "process",
  };
}

export async function stopPlotKernel(input: { sessionId: string; language?: PlotKernelLanguage }): Promise<void> {
  const wrapper = getRpcSession(input.sessionId);
  if (wrapper?.isAlive()) {
    const tool = wrapper.inner.getToolDefinition?.("kernel_plot_stop");
    const ctx = wrapper.inner.extensionRunner?.createContext?.();
    if (tool && ctx) {
      await tool.execute(
        `annovibe-plot-stop-${Date.now()}`,
        input.language ? { language: input.language } : {},
        undefined,
        undefined,
        ctx,
      );
      return;
    }
  }

  const status = await getPlotKernelStatus({ sessionId: input.sessionId });
  const kernels = status.kernels.filter((kernel) =>
    kernel.sessionId === input.sessionId &&
    (!input.language || kernel.language === input.language)
  );
  if (kernels.length === 0) {
    throw new Error("No matching plot kernel process was detected for this chat");
  }
  await stopPlotKernelProcesses(kernels);
}

export async function stopPlotKernelByPid(input: {
  pid: number;
  cwd?: string | null;
  sessionId?: string | null;
  language?: PlotKernelLanguage;
}): Promise<void> {
  if (!Number.isInteger(input.pid) || input.pid <= 0) {
    throw new Error("Invalid plot kernel pid");
  }

  const status = await getPlotKernelStatus({ cwd: input.cwd ?? null, sessionId: input.sessionId ?? null });
  const kernel = status.kernels.find((item) => {
    if (item.pid !== input.pid) return false;
    if (input.language && item.language !== input.language) return false;
    if (input.cwd && item.cwd && resolve(item.cwd) !== resolve(input.cwd)) return false;
    if (input.sessionId && item.sessionId && item.sessionId !== input.sessionId) return false;
    return true;
  });

  if (!kernel) {
    throw new Error("No matching plot kernel process was detected for this pid");
  }

  const stopped = await stopPlotKernelProcesses([kernel]);
  if (stopped === 0) {
    throw new Error("No matching plot kernel process was stopped");
  }
}

export async function stopPlotKernelProcesses(kernels: PlotKernelProcess[]): Promise<number> {
  const pids = [...new Set(kernels.map((kernel) => kernel.pid))].filter((pid) => pid > 0 && pid !== process.pid);
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone or not owned by this process.
    }
  }
  await new Promise((resolve) => setTimeout(resolve, STOP_GRACE_MS));
  for (const pid of pids) {
    try {
      process.kill(pid, 0);
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone or not owned by this process.
    }
  }
  return pids.length;
}

export async function enforcePlotKernelIdleTimeout(): Promise<number> {
  const timeoutMs = readAnnoVibeSettings().plotIdleTimeoutMs;
  if (timeoutMs <= 0) return 0;
  const status = await getPlotKernelStatus();
  const cutoff = Date.now() - timeoutMs;
  const expired = status.kernels.filter((kernel) => {
    if (!kernel.lastActivity) return false;
    const time = new Date(kernel.lastActivity).getTime();
    return Number.isFinite(time) && time < cutoff;
  });
  if (expired.length === 0) return 0;
  return stopPlotKernelProcesses(expired);
}
