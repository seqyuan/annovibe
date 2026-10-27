/**
 * Session-list latency benchmark.
 *
 *   node scripts/bench-sessions.mjs --cwd /tmp/ui-test/many-0 --requests 5
 *
 * Starts a production server on a throwaway copy of the given agent dir's
 * projection cache (cold run deletes `session-projections` first), then
 * measures `GET /api/sessions?cwd=…`. Prints the raw timings plus p50/p95.
 *
 * Requires `npm run build`. Never points at the real ~/.pi/agent.
 */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const agentDir = arg("--agent-dir", process.env.PI_CODING_AGENT_DIR || join(tmpdir(), "ui-test"));
const cwd = arg("--cwd", join(agentDir, "cwd-a"));
const requests = Number(arg("--requests", "5"));
const port = Number(arg("--port", "31298"));
const limit = arg("--limit", "");

if (!agentDir.startsWith(tmpdir())) {
  console.error(`refusing to benchmark outside ${tmpdir()}: ${agentDir}`);
  process.exit(2);
}

const server = spawn(process.execPath, ["node_modules/.bin/next", "start", "-p", String(port)], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(port), PI_CODING_AGENT_DIR: agentDir, NODE_ENV: "production" },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (chunk) => { log += chunk.toString(); });
server.stderr.on("data", (chunk) => { log += chunk.toString(); });

function get(path) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const req = http.get(
      { host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${port}` }, timeout: 120000 },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({
          status: res.statusCode,
          ms: performance.now() - started,
          bodyLength: Buffer.concat(chunks).length,
        }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

async function waitReady() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const res = await get("/api/auth/status");
      if (res.status === 200) return;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`server did not start\n${log}`);
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function report(label, timings) {
  const p50 = percentile(timings, 50);
  const p95 = percentile(timings, 95);
  console.log(`${label}: n=${timings.length} p50=${p50.toFixed(0)}ms p95=${p95.toFixed(0)}ms min=${Math.min(...timings).toFixed(0)}ms max=${Math.max(...timings).toFixed(0)}ms`);
  return { p50, p95 };
}

try {
  if (args.includes("--cold")) {
    rmSync(join(agentDir, "session-projections"), { recursive: true, force: true });
    console.log("cold: removed session-projections");
  }
  await waitReady();

  const query = `/api/sessions?cwd=${encodeURIComponent(cwd)}${limit ? `&limit=${limit}` : ""}`;
  const cold = [];
  const first = await get(query);
  if (first.status !== 200) throw new Error(`GET ${query} -> ${first.status}\n${log}`);
  cold.push(first.ms);
  console.log(`cold first request: ${first.ms.toFixed(0)}ms (${first.bodyLength} bytes)`);

  const warm = [];
  for (let i = 0; i < requests; i += 1) {
    const res = await get(query);
    if (res.status !== 200) throw new Error(`GET ${query} -> ${res.status}`);
    warm.push(res.ms);
  }
  report("cold", cold);
  report("warm", warm);
  console.log(`cwd=${cwd} port=${port} node=${process.version} platform=${process.platform}/${process.arch}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
  setTimeout(() => server.kill("SIGKILL"), 3000).unref();
}
