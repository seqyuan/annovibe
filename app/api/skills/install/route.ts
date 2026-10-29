import { NextResponse } from "next/server";
import { runNpx, spawnNpx } from "@/lib/npx";
import { assertProjectWriteAllowed, ProjectAccessDeniedError } from "@/lib/file-access";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SKILLS_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;
const MAX_STREAM_OUTPUT_CHARS = 1024 * 1024;

type InstallRequest = {
  package?: string;
  scope?: string;
  cwd?: string;
  stream?: boolean;
};

type ProgressPattern = {
  key: string;
  stage: string;
  regex: RegExp;
  line: string | ((match: RegExpMatchArray) => string);
};

const PROGRESS_PATTERNS: ProgressPattern[] = [
  {
    key: "source",
    stage: "Source resolved",
    regex: /Source:\s*([^\n]+)/,
    line: (match) => `Source: ${match[1].trim()}`,
  },
  { key: "fetch", stage: "Fetching skills", regex: /Fetching skills/, line: "Fetching skills" },
  { key: "clone", stage: "Cloning repository", regex: /Cloning repository/, line: "Cloning repository" },
  { key: "cloned", stage: "Repository cloned", regex: /Repository cloned/, line: "Repository cloned" },
  { key: "discover", stage: "Discovering skills", regex: /Discovering skills/, line: "Discovering skills" },
  {
    key: "found",
    stage: "Skills discovered",
    regex: /(Found\s+\d+\s+skills?)/,
    line: (match) => match[1],
  },
  {
    key: "selected",
    stage: "Skill selected",
    regex: /(Selected\s+\d+\s+skills?:?\s*[^\n]*)/,
    line: (match) => match[1],
  },
  { key: "summary", stage: "Preparing install", regex: /Installation Summary/, line: "Preparing install" },
  { key: "risk", stage: "Checking risk report", regex: /Security Risk Assessments/, line: "Checking risk report" },
  { key: "complete", stage: "Installation complete", regex: /Installation complete/, line: "Installation complete" },
  {
    key: "installed",
    stage: "Installed",
    regex: /(Installed\s+\d+\s+skills?)/,
    line: (match) => match[1],
  },
  { key: "done", stage: "Done", regex: /Done!/, line: "Done" },
  { key: "clone-failed", stage: "Clone failed", regex: /Failed to clone repository/, line: "Failed to clone repository" },
  { key: "failed", stage: "Installation failed", regex: /Installation failed|Failed to install/, line: "Installation failed" },
];

function cleanOutput(raw: string): string {
  return raw
    .replace(ANSI_RE, "")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .filter((line, index, lines) => index === 0 || line !== lines[index - 1])
    .join("\n");
}

function tailOutput(output: string): string {
  return output.split("\n").slice(-20).join("\n");
}

function progressEvents(raw: string): Array<{ key: string; stage: string; line: string }> {
  const clean = cleanOutput(raw);
  const events: Array<{ key: string; stage: string; line: string }> = [];
  for (const pattern of PROGRESS_PATTERNS) {
    const match = clean.match(pattern.regex);
    if (!match) continue;
    const line = typeof pattern.line === "function" ? pattern.line(match) : pattern.line;
    events.push({ key: pattern.key, stage: pattern.stage, line });
  }
  return events;
}

function isSuccessfulInstall(output: string): boolean {
  return /Installation complete|Installed \d+ skill/.test(output);
}

function formatInstallFailure(output: string, fallback: string): string {
  const tail = tailOutput(output);
  const lower = output.toLowerCase();
  const isQuotaError =
    /unknown system error -122/i.test(output) ||
    /\berrno\s+-122\b/i.test(output) ||
    /\bedquot\b/i.test(output);
  const isNpmCacheError =
    /_cacache|_npx|npm cache|tar_entry_error/i.test(output) ||
    (/eexist/i.test(output) && /file exists/i.test(output));

  if (isQuotaError) {
    return [
      "Skill installer failed while npm was unpacking the `skills` CLI because the system reported EDQUOT (disk quota exceeded).",
      "Free space/quota in the user's home directory, or move npm's cache to a writable location with enough quota, then retry.",
      "Useful checks: `quota -s`, `df -h ~`, `du -sh ~/.npm`.",
      "Useful cleanup: `npm cache verify`, then `rm -rf ~/.npm/_npx ~/.npm/_cacache/tmp` if stale temp files remain.",
      tail,
    ].filter(Boolean).join("\n");
  }

  if (isNpmCacheError && lower.includes("file exists")) {
    return [
      "Skill installer failed while npm was unpacking the `skills` CLI, likely because the local npm cache is corrupted or was left in a partial state.",
      "Run `npm cache verify` and remove stale npx temp directories with `rm -rf ~/.npm/_npx ~/.npm/_cacache/tmp`, then retry.",
      tail,
    ].filter(Boolean).join("\n");
  }

  return tail || fallback;
}

function killProcessTree(child: ReturnType<typeof spawnNpx>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGTERM");
    else child.kill("SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      // Process is already gone.
    }
  }, 5000).unref();
}

function streamInstall(req: Request, args: string[], cwd: string | undefined): Response {
  const encoder = new TextEncoder();
  let child: ReturnType<typeof spawnNpx> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      let output = "";
      let settled = false;
      const seenProgress = new Set<string>();

      const send = (event: unknown) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };

      const cleanup = () => {
        clearTimeout(timeout);
        req.signal.removeEventListener("abort", abort);
      };

      const finish = (event: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          send(event);
        } finally {
          controller.close();
        }
      };

      const fail = (message: string) => {
        const clean = cleanOutput(output);
        finish({ type: "error", error: message, output: clean });
      };

      const abort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (child) killProcessTree(child);
        try {
          controller.close();
        } catch {
          // Client already disconnected.
        }
      };

      const timeout = setTimeout(() => {
        if (child) killProcessTree(child);
        const clean = cleanOutput(output);
        fail(`Skill installation timed out after ${Math.round(SKILLS_INSTALL_TIMEOUT_MS / 60000)} minutes while cloning or installing. Last output:\n${tailOutput(clean)}`);
      }, SKILLS_INSTALL_TIMEOUT_MS);

      req.signal.addEventListener("abort", abort);
      try {
        child = spawnNpx(args, {
          cwd,
          env: { ...process.env, FORCE_COLOR: "0" },
          detached: process.platform !== "win32",
        });
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
        return;
      }

      send({ type: "progress", stage: "Starting installer", line: "Starting installer" });

      const handleOutput = (chunk: Buffer) => {
        const raw = chunk.toString("utf8");
        output = (output + raw).slice(-MAX_STREAM_OUTPUT_CHARS);
        for (const event of progressEvents(output)) {
          const key = `${event.key}:${event.line}`;
          if (seenProgress.has(key)) continue;
          seenProgress.add(key);
          send({ type: "progress", stage: event.stage, line: event.line });
        }
      };

      child.stdout.on("data", handleOutput);
      child.stderr.on("data", handleOutput);
      child.on("error", (err) => {
        fail(err.message);
      });
      child.on("close", (code, signal) => {
        if (settled) return;
        const clean = cleanOutput(output);
        if (isSuccessfulInstall(clean)) {
          finish({ type: "done", success: true, output: clean });
          return;
        }
        const suffix = code !== null ? `exit code ${code}` : `signal ${signal ?? "unknown"}`;
        fail(`${formatInstallFailure(clean, "Install failed")}\nInstaller exited with ${suffix}.`);
      });
    },
    cancel() {
      if (child) killProcessTree(child);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

// POST /api/skills/install  body: { package: string; scope: "global" | "project"; cwd?: string }
export async function POST(req: Request) {
  try {
    const { package: pkg, scope, cwd, stream } = await req.json() as InstallRequest;
    if (!pkg?.trim()) return NextResponse.json({ error: "package required" }, { status: 400 });

    const isGlobal = scope !== "project";
    if (!isGlobal) {
      if (!cwd?.trim()) return NextResponse.json({ error: "cwd required" }, { status: 400 });
      await assertProjectWriteAllowed(cwd);
    }
    const args = ["--yes", "skills", "add", pkg.trim(), "-y", "--agent", "pi"];
    if (isGlobal) args.push("-g");

    console.log(`[skills/install] running: npx ${args.join(" ")}`);
    if (stream) return streamInstall(req, args, !isGlobal && cwd ? cwd : undefined);

    const { stdout, stderr } = await runNpx(args, {
      timeout: SKILLS_INSTALL_TIMEOUT_MS,
      cwd: !isGlobal && cwd ? cwd : undefined,
      env: { ...process.env, FORCE_COLOR: "0" },
    });

    const output = cleanOutput(stdout + stderr);
    const success = isSuccessfulInstall(output);
    if (!success) {
      return NextResponse.json({ error: formatInstallFailure(output, "Install failed"), output }, { status: 500 });
    }
    return NextResponse.json({ success: true, output });
  } catch (e: unknown) {
    if (e instanceof ProjectAccessDeniedError) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    const err = e as { stdout?: string; stderr?: string; message?: string; signal?: string; killed?: boolean };
    const output = cleanOutput((err.stdout ?? "") + (err.stderr ?? ""));
    const timedOut = err.killed || err.signal === "SIGTERM" || /timed out|timeout/i.test(err.message ?? "");
    const message = timedOut
      ? `Skill installation timed out after ${Math.round(SKILLS_INSTALL_TIMEOUT_MS / 60000)} minutes while cloning or installing. Last output:\n${tailOutput(output)}`
      : formatInstallFailure(output, err.message ?? String(e));
    return NextResponse.json({ error: message, output }, { status: 500 });
  }
}
