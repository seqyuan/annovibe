import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, Module } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const configPath = join(repoRoot, "next.config.ts");
const configSource = readFileSync(configPath, "utf8");
const { version: packageVersion } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));

// Same module instance Next gets from Node's native TypeScript loader.
const { resolveAppVersion } = await import(pathToFileURL(configPath).href);

const VERSION_ENV_KEYS = ["NEXT_PUBLIC_APP_VERSION", "npm_package_version", "npm_package_json"];

function scrubbedEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of VERSION_ENV_KEYS) delete env[key];
  return { ...env, ...overrides };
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

test("next.config.ts resolves the version when imported as native ESM, independent of cwd", () => {
  // Before the fix this import threw `ReferenceError: __dirname is not defined in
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

  const output = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
    cwd: decoyDir,
    env: scrubbedEnv(),
    encoding: "utf8",
  });
  const result = JSON.parse(output);
  assert.equal(result.version, packageVersion);
  assert.equal(result.headers, "function");
  assert.deepEqual(result.external, ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"]);
});

test("next.config.ts survives the SWC -> CommonJS transpile Next uses by default", async () => {
  // Mirrors next/dist/build/next-config-ts/transpile-config.js: module.type
  // "commonjs", isModule "unknown", then Module._compile. `import.meta.url` must be
  // rewritten by SWC (to pathToFileURL(__filename)) for this to work.
  const requireFromRepo = createRequire(join(repoRoot, "package.json"));
  const { loadBindings } = requireFromRepo("next/dist/build/swc");
  const bindings = await loadBindings();
  const { code } = await bindings.transform(configSource, {
    jsc: { parser: { syntax: "typescript" } },
    module: { type: "commonjs" },
    isModule: "unknown",
    env: { targets: { node: process.versions.node } },
  });

  const filename = join(repoRoot, "next.config.compiled.test.js");
  const saved = new Map(VERSION_ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of VERSION_ENV_KEYS) delete process.env[key];
  try {
    const mod = new Module(filename);
    mod.paths = Module._nodeModulePaths(repoRoot);
    mod._compile(code, filename);
    assert.equal(mod.exports.default.env.NEXT_PUBLIC_APP_VERSION, packageVersion);
    assert.equal(typeof mod.exports.default.headers, "function");
    assert.deepEqual(mod.exports.default.serverExternalPackages, [
      "@earendil-works/pi-coding-agent",
      "@earendil-works/pi-ai",
    ]);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("next.config.ts has no CommonJS-only globals outside comments", () => {
  // SWC's WASM binding emits ESM for this file even when asked for CommonJS.
  // Hosts that cannot load the native binding (glibc < 2.29) run it in ES scope.
  const withoutComments = configSource
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(withoutComments, /\b__dirname\b/);
  assert.doesNotMatch(withoutComments, /\b__filename\b/);
  assert.doesNotMatch(withoutComments, /\bprocess\s*\.\s*cwd\s*\(/);
});
