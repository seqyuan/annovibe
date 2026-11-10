import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative) {
  return readFileSync(join(root, relative), "utf8");
}

test("/smoke is dynamic and 404s unless the smoke flag is set", () => {
  const layout = read("app/smoke/layout.tsx");
  assert.match(layout, /ANNOVIBE_ENABLE_SMOKE/);
  assert.match(layout, /force-dynamic/);
  assert.match(layout, /notFound\(\)/);
  // The env has to be read on the server; a baked static 404 can never be
  // revived by starting the same build with the flag.
  assert.match(layout, /process\.env\.ANNOVIBE_SMOKE_REPO_ROOT \?\? process\.cwd\(\)/);
  const env = read("app/smoke/SmokeEnv.tsx");
  assert.match(env, /useSmokeRepoRoot/);
  assert.match(env, /createContext/);
});

test("/api/smoke/prompt-admission is gated before any AgentSessionWrapper", () => {
  const route = read("app/api/smoke/prompt-admission/route.ts");
  assert.match(route, /ANNOVIBE_ENABLE_SMOKE/);
  const gateAt = route.indexOf("ANNOVIBE_ENABLE_SMOKE");
  const wrapperAt = route.indexOf("new AgentSessionWrapper");
  assert.ok(gateAt > 0);
  assert.ok(wrapperAt > 0);
  assert.ok(gateAt < wrapperAt, "the env gate must run before a session is built");
  // A JSON 404 keeps the script's parse path simple (notFound() renders HTML).
  assert.match(route, /status: 404/);
});

test("the smoke page no longer hard-codes the repository path", () => {
  const page = read("app/smoke/page.tsx");
  assert.equal(page.includes("/Volumes/"), false);
  assert.equal(page.includes("process.cwd("), false);
  assert.equal(page.includes("process.env"), false);
  assert.match(page, /useSmokeRepoRoot\(\)/);
});

test("CI starts both smoke servers with the flag enabled", () => {
  const workflow = read(".github/workflows/release-preflight.yml");
  const starts = workflow
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .filter((line) => line.includes("next start"));
  // Two browser-smoke servers plus one SWC-free config-load boot.
  assert.equal(starts.length, 3);
  const smokeStarts = starts.filter((line) => line.includes("ANNOVIBE_ENABLE_SMOKE=1"));
  assert.equal(smokeStarts.length, 2);
  // The config-load boot forbids SWC outright: next.config.mjs must be reached
  // with a plain import(), never the SWC transpile path (glibc >= 2.30).
  const noSwcStarts = starts.filter((line) => line.includes("forbid-swc.cjs"));
  assert.equal(noSwcStarts.length, 1);
  // The boot fails on the two log signatures a .ts config produces.
  assert.ok(workflow.includes("Attempted to load"));
  assert.ok(workflow.includes("GLIBC_2"));
  assert.equal(workflow.includes("NEXT_TEST_WASM=1"), false);
  const script = read("scripts/ui-smoke.mjs");
  assert.match(script, /ANNOVIBE_ENABLE_SMOKE=1/);
  assert.match(script, /returned 404/);
});

test("the python smoke fixtures fail fast when the smoke flag is missing", () => {
  for (const file of ["scripts/smoke_generative_ui.py", "scripts/smoke_session_stream.py"]) {
    const script = read(file);
    assert.match(script, /ANNOVIBE_ENABLE_SMOKE=1/, `${file} must document the env flag`);
    assert.match(script, /returned 404/, `${file} must fail fast on a 404 page`);
  }
});
