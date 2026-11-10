import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const configName = "next.config.mjs";
const configPath = join(repoRoot, configName);
const configSource = readFileSync(configPath, "utf8");
const { version: packageVersion } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));

// Plain ESM: importing it needs no loader flag, which is the whole point.
const { resolveAppVersion } = await import(pathToFileURL(configPath).href);

const VERSION_ENV_KEYS = ["NEXT_PUBLIC_APP_VERSION", "npm_package_version", "npm_package_json"];

function scrubbedEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of VERSION_ENV_KEYS) delete env[key];
  return { ...env, ...overrides };
}

/**
 * A preload that makes SWC unloadable, the way glibc < 2.30 does on a real host
 * (`version 'GLIBC_2.29' not found`): both the native binding and the WASM
 * package are refused. Anything that still touches SWC throws instead of
 * silently downloading 30 MB from the registry.
 */
function writeForbidSwcPreload(dir) {
  const path = join(dir, "forbid-swc.cjs");
  writeFileSync(path, [
    'const Module = require("node:module");',
    "const load = Module._load;",
    "Module._load = function (request) {",
    "  if (/^@next[\\\\/]swc|(^|[\\\\/])build[\\\\/]swc$/.test(request)) {",
    '    throw new Error("SWC is unavailable on this host: " + request);',
    "  }",
    "  return load.apply(this, arguments);",
    "};",
    "",
  ].join("\n"));
  return path;
}

test("resolveAppVersion: explicit NEXT_PUBLIC_APP_VERSION wins and skips the filesystem", () => {
  const read = [];
  const version = resolveAppVersion(
    { NEXT_PUBLIC_APP_VERSION: " 1.2.3 ", npm_package_version: "0.0.1" },
    (path) => { read.push(path); return JSON.stringify({ version: "9.9.9" }); },
    ["/app/package.json"],
  );
  assert.equal(version, "1.2.3");
  assert.deepEqual(read, []);
});

test("resolveAppVersion: npm_package_version (npm scripts) beats the file read", () => {
  const read = [];
  const version = resolveAppVersion(
    { npm_package_version: "0.8.155" },
    (path) => { read.push(path); return JSON.stringify({ version: "9.9.9" }); },
    ["/app/package.json"],
  );
  assert.equal(version, "0.8.155");
  assert.deepEqual(read, []);
});

test("resolveAppVersion: falls back to the first readable package.json", () => {
  const version = resolveAppVersion({}, (path) => {
    if (path === "/missing/package.json") throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    if (path === "/broken/package.json") return "{not json";
    if (path === "/no-version/package.json") return JSON.stringify({ name: "x" });
    return JSON.stringify({ version: "4.5.6" });
  }, ["/missing/package.json", "/broken/package.json", "/no-version/package.json", "/app/package.json"]);
  assert.equal(version, "4.5.6");
});

test("resolveAppVersion: never throws, ends at 0.0.0", () => {
  assert.equal(resolveAppVersion({}, () => { throw new Error("boom"); }, ["/app/package.json"]), "0.0.0");
  assert.equal(resolveAppVersion({ NEXT_PUBLIC_APP_VERSION: "   " }, () => "", []), "0.0.0");
});

test("the config resolves the version as native ESM, independent of cwd", () => {
  // Before 0.8.155 this import threw `ReferenceError: __dirname is not defined in
  // ES module scope`. A cwd-based fallback would silently pick up the decoy below.
  const decoyDir = mkdtempSync(join(tmpdir(), "annovibe-next-config-"));
  writeFileSync(join(decoyDir, "package.json"), JSON.stringify({ name: "decoy", version: "99.0.0" }));

  const script = [
    `const { pathToFileURL } = await import("node:url");`,
    `const mod = await import(${JSON.stringify(pathToFileURL(configPath).href)});`,
    `process.stdout.write(JSON.stringify({`,
    `  version: mod.default?.env?.NEXT_PUBLIC_APP_VERSION,`,
    `  external: mod.default?.serverExternalPackages,`,
    `  headers: typeof mod.default?.headers,`,
    `}));`,
  ].join("\n");

  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: decoyDir,
    env: scrubbedEnv(),
    encoding: "utf8",
  });
  const result = JSON.parse(output);
  assert.equal(result.version, packageVersion);
  assert.equal(result.headers, "function");
  assert.deepEqual(result.external, ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"]);
});

test("Next's own loader reads the config with SWC unloadable", () => {
  // The regression this pins: `next start` used to transpile next.config.ts with
  // SWC (native binding needs glibc >= 2.30; otherwise a registry download). The
  // config must now load through the plain `import()` branch, with SWC refused.
  const dir = mkdtempSync(join(tmpdir(), "annovibe-next-config-noswc-"));
  const preload = writeForbidSwcPreload(dir);
  const script = [
    `const loadConfig = require("next/dist/server/config").default;`,
    `loadConfig("phase-production-server", ${JSON.stringify(repoRoot)}).then((config) => {`,
    `  process.stdout.write(JSON.stringify({`,
    `    version: config.env?.NEXT_PUBLIC_APP_VERSION,`,
    `    external: config.serverExternalPackages,`,
    `    headers: typeof config.headers,`,
    `    file: config.configFileName,`,
    `  }));`,
    `}, (error) => { console.error(error?.stack ?? String(error)); process.exit(1); });`,
  ].join("\n");

  const output = execFileSync(process.execPath, ["-r", preload, "-e", script], {
    cwd: repoRoot,
    env: scrubbedEnv(),
    encoding: "utf8",
  });
  const result = JSON.parse(output);
  assert.equal(result.version, packageVersion);
  assert.equal(result.file, configName);
  assert.equal(result.headers, "function");
  assert.deepEqual(result.external, ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"]);
});

test("no next.config.ts exists and the tarball ships the .mjs config", () => {
  // A `.ts` config is the *only* reason Next's startup path loads SWC. Renaming
  // this file back would silently re-introduce the glibc dependency and a
  // first-start download, so both halves are pinned here.
  assert.equal(existsSync(join(repoRoot, "next.config.ts")), false);
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  assert.ok(pkg.files.includes(configName), `package.json files must include ${configName}`);
  assert.equal(pkg.files.some((entry) => /^next\.config\.(ts|mts)$/.test(entry)), false);
});

test("the config uses no CommonJS-only or cwd-dependent globals outside comments", () => {
  // The package is started from an arbitrary working directory, and the config
  // must keep working if Next ever imports it from another module system again.
  const withoutComments = configSource
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(withoutComments, /\b__dirname\b/);
  assert.doesNotMatch(withoutComments, /\b__filename\b/);
  assert.doesNotMatch(withoutComments, /\bprocess\s*\.\s*cwd\s*\(/);
});
