/**
 * Pack → install → boot smoke.
 *
 * `scripts/check-npm-pack.mjs` proves the tarball has the right *shape* (files,
 * deps, size). It cannot see the failure that actually reaches users: the
 * installed package does not start. `next start` resolving a missing runtime
 * dep, a `files` entry that dropped a module the server imports lazily, a bin
 * script whose relative require only works inside the repo — all of those are
 * green in every other gate, because every other gate runs from the repo tree.
 *
 *   npm run build
 *   node scripts/pack-install-smoke.mjs
 *
 * Installs the tarball into a throwaway prefix (real registry, real install
 * scripts — that is the point) and boots it with a throwaway agent dir.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";

const PORT = Number(process.env.PACK_SMOKE_PORT || 31296);
const BOOT_TIMEOUT_MS = 120_000;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited ${result.status}\n${result.stdout ?? ""}${result.stderr ?? ""}`);
  }
  return result.stdout ?? "";
}

function get(path) {
  return new Promise((resolvePromise, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: PORT, path, headers: { host: `127.0.0.1:${PORT}` }, timeout: 5000 },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolvePromise({
          status: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString("utf8"),
        }));
      },
    );
    req.on("timeout", () => req.destroy(new Error(`timeout GET ${path}`)));
    req.on("error", reject);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(".next/BUILD_ID")) {
  console.error("pack-install-smoke needs a production build first: npm run build");
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "annovibe-pack-"));
const prefix = join(work, "app");
const agentDir = join(work, "agent");
let server = null;
let exited = false;
let log = "";

try {
  const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", work]));
  const tarball = join(work, packed[0].filename);
  console.log(`packed ${packed[0].filename} (${packed[0].size} bytes)`);

  run("npm", ["install", "--prefix", prefix, "--no-audit", "--no-fund", tarball], { cwd: work });
  const installed = join(prefix, "node_modules", "@seqyuan", "annovibe");
  const bin = join(installed, "bin", "pi-web.js");
  if (!existsSync(bin)) throw new Error(`installed package has no bin/pi-web.js at ${bin}`);
  const installedVersion = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")).version;
  console.log(`installed @seqyuan/annovibe@${installedVersion}`);

  // `__server` is the foreground supervisor — the exact process `annovibe start`
  // spawns. The bare command backgrounds itself and exits 0, which a boot probe
  // would read as "the server died" (measured on the first run of this script).
  server = spawn(process.execPath, [bin, "__server", "--port", String(PORT), "--hostname", "127.0.0.1"], {
    cwd: work,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: agentDir,
      ANNOVIBE_NO_OPEN: "1",
      // The supervisor spawns `__next` and the IM gateway; keep them in this tree.
      PORT: String(PORT),
    },
    stdio: ["ignore", "pipe", "pipe"],
    // Own process group: the supervisor spawns `__next` and the IM gateway, and
    // tearing down only the supervisor leaves them behind (measured — an orphaned
    // gateway kept re-creating the deleted temp dir). See docs/tech-debt.md.
    detached: true,
  });
  server.on("exit", () => { exited = true; });
  server.stdout.on("data", (chunk) => { log += chunk; });
  server.stderr.on("data", (chunk) => { log += chunk; });

  let ready = false;
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`server exited ${server.exitCode} before becoming ready`);
    try {
      const status = await get("/api/auth/status");
      // A 200 is not enough: anything squatting on the port answers 200 too
      // (measured with a dummy listener). Require our own payload shape.
      const body = (() => { try { return JSON.parse(status.text); } catch { return null; } })();
      if (status.status === 200 && typeof body?.authEnabled === "boolean") { ready = true; break; }
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  if (!ready) throw new Error(`installed package did not answer /api/auth/status within ${BOOT_TIMEOUT_MS}ms`);
  console.log("PASS installed package boots and answers /api/auth/status");

  const page = await get("/");
  if (page.status !== 200 || !page.text.includes("<html")) {
    throw new Error(`GET / answered ${page.status} without an HTML document`);
  }
  console.log("PASS installed package serves the app shell");

  // A prebuilt app must never reach SWC: the .mjs config is what keeps hosts
  // below glibc 2.30 bootable (see AGENTS.md). The repo-tree probe covers the
  // config; this one covers the *shipped* tree.
  if (/Attempted to load @next\/swc|GLIBC_2\.|Failed to load next\.config/.test(log)) {
    throw new Error("installed package reached SWC at startup");
  }
  console.log("PASS installed package starts without SWC");

  // The headers are declared in next.config.mjs but compiled into the build
  // manifest, so a tarball missing the config file still serves them (measured).
  // This asserts the *shipped build* carries them — a 200 alone does not.
  const expectedHeaders = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "SAMEORIGIN",
  };
  const missing = Object.entries(expectedHeaders)
    .filter(([key, value]) => page.headers[key] !== value)
    .map(([key]) => key);
  if (missing.length > 0) {
    throw new Error(`shipped package lost its security headers: ${missing.join(", ")} (is next.config.mjs in the tarball?)`);
  }
  console.log("PASS shipped package keeps the security headers");

  console.log("\n4/4 checks passed");
} catch (error) {
  console.error(`\nFAIL ${error instanceof Error ? error.message : String(error)}`);
  if (log) console.error(`--- server log ---\n${log}`);
  process.exitCode = 1;
} finally {
  if (server?.pid) {
    const signalGroup = (signal) => { try { process.kill(-server.pid, signal); } catch { /* already gone */ } };
    signalGroup("SIGTERM");
    for (let i = 0; i < 40 && !exited; i += 1) await sleep(250);
    signalGroup("SIGKILL");
  }
  rmSync(work, { recursive: true, force: true });
}