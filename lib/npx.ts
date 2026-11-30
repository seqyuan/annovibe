import { execFile, spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { promisify } from "util";
import { existsSync, statSync } from "fs";
import { dirname, join } from "path";
import { execPath } from "process";
import { homedir, tmpdir } from "os";
import { sanitizeCommandEnv } from "./command-env.ts";

const execFileAsync = promisify(execFile);

/**
 * Locate `npx-cli.js` shipped with the running Node.js installation.
 *
 * On Windows the `npx` on PATH is actually `npx.cmd`, which Node.js (since
 * 20.12 due to CVE-2024-27980) refuses to spawn from `execFile`/`spawn`
 * without `shell: true`. Going through a shell reintroduces quoting bugs for
 * user-supplied args. Instead we find the real `npx-cli.js` and invoke it
 * directly via the current `node` binary, which works identically on every
 * platform and needs no shell.
 */
function findNpxCli(): string | null {
  const nodeDir = dirname(execPath);
  const candidates = [
    // Windows MSI installer layout: node.exe and node_modules share a dir
    join(nodeDir, "node_modules", "npm", "bin", "npx-cli.js"),
    // Unix layout: .../bin/node + .../lib/node_modules/npm/bin/npx-cli.js
    join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"),
  ];
  for (const p of candidates) {
    try {
      if (existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

export interface RunNpxOptions {
  timeout?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
}

export interface SpawnNpxOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  detached?: boolean;
}

export interface RunNpxResult {
  stdout: string;
  stderr: string;
}

function isExistingDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function getFallbackCwd(): string {
  const candidates = [
    process.env.PI_CODING_AGENT_DIR,
    homedir(),
    tmpdir(),
  ].filter((path): path is string => Boolean(path));
  for (const candidate of candidates) {
    if (isExistingDirectory(candidate)) return candidate;
  }
  return "/";
}

function resolveNpxCwd(cwd?: string): string {
  if (cwd) {
    if (!isExistingDirectory(cwd)) {
      throw new Error(`Working directory does not exist or is not accessible: ${cwd}`);
    }
    return cwd;
  }

  try {
    const current = process.cwd();
    if (isExistingDirectory(current)) return current;
  } catch {
    // The server may have been started from a directory that was later deleted
    // or unmounted. npm/npx calls process.cwd() during config initialization and
    // otherwise fails with a low-level `uv_cwd` ENOENT stack trace.
  }

  return getFallbackCwd();
}

function getNpxCommand(args: string[]): { command: string; commandArgs: string[] } {
  const npxCli = findNpxCli();
  return npxCli
    ? { command: execPath, commandArgs: [npxCli, ...args] }
    : { command: "npx", commandArgs: args };
}

/**
 * Cross-platform wrapper for invoking `npx <args>` without ever using a
 * shell, so user-controlled arguments are never interpreted as shell syntax.
 *
 * The env is sanitized unconditionally: every caller passes
 * `{ ...process.env, FORCE_COLOR: "0" }`, so "only when env is absent" would
 * never fire, and `npx skills` is a third-party package that must not inherit
 * the host's credentials.
 */
export async function runNpx(args: string[], opts: RunNpxOptions = {}): Promise<RunNpxResult> {
  const { command, commandArgs } = getNpxCommand(args);
  return execFileAsync(command, commandArgs, {
    timeout: opts.timeout,
    cwd: resolveNpxCwd(opts.cwd),
    env: sanitizeCommandEnv(opts.env ?? process.env),
    maxBuffer: opts.maxBuffer ?? 10 * 1024 * 1024,
  });
}

export function spawnNpx(args: string[], opts: SpawnNpxOptions = {}): ChildProcessWithoutNullStreams {
  const { command, commandArgs } = getNpxCommand(args);
  const child = spawn(command, commandArgs, {
    cwd: resolveNpxCwd(opts.cwd),
    env: sanitizeCommandEnv(opts.env ?? process.env),
    detached: opts.detached,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdin.end();
  return child;
}
