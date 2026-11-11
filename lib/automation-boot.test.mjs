import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Static assertions on the two files that decide *whether* the automation runner
 * ever starts. No server is booted here: the contract (`docs/plans/2026-11-10-automation-design-v2.md`
 * §5.1 / §5.2) is about module shape, and module shape is exactly what a static
 * check can hold — the runtime behaviour is pinned elsewhere (`lib/automation-decisions.test.mjs`,
 * `lib/automation-error.test.mjs`).
 *
 * Same technique as `lib/next-config-version.test.mjs`: read the source, strip
 * comments, assert on the remaining code. Two properties are load-bearing:
 *
 * 1. `instrumentation.ts` imports the runner **dynamically, inside `register()`**.
 *    A top-level `import` would evaluate `lib/automation-runner.ts` →
 *    `lib/rpc-manager.ts` → the SDK in the build-time and edge module graph, so
 *    the `NEXT_PHASE`/`NEXT_RUNTIME` guards inside `register()` would run *after*
 *    the damage. The guard has to come before the import, which only a dynamic
 *    import can guarantee.
 * 2. `lib/automation-runner.ts` has **no top-level side effects**: no
 *    `setInterval(`, no file write at module scope. Anything at column 0 runs on
 *    every import — including the build's module evaluation and any test that
 *    touches the module — which is precisely how a "start in `register()`" design
 *    silently becomes a "start everywhere" design.
 */

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Replace comments with their newlines so line structure survives but prose does not. */
function stripComments(source) {
  let out = "";
  let index = 0;
  let quote = null;
  let inLine = false;
  let inBlock = false;
  while (index < source.length) {
    const ch = source[index];
    const next = source[index + 1];
    if (inLine) {
      if (ch === "\n") {
        inLine = false;
        out += ch;
      }
      index += 1;
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        index += 2;
        continue;
      }
      if (ch === "\n") out += ch;
      index += 1;
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === "\\") {
        if (next !== undefined) out += next;
        index += 2;
        continue;
      }
      if (ch === quote) quote = null;
      index += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLine = true;
      index += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlock = true;
      index += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      index += 1;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

/** Body of a top-level function declaration (brace counted; comments already stripped). */
function functionBody(source, name) {
  const signature = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const match = signature.exec(source);
  assert.ok(match, `${name}() must be declared`);
  const open = source.indexOf("{", match.index + match[0].length);
  assert.ok(open > 0, `${name}() must have a body`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  return assert.fail(`${name}(): unbalanced braces`);
}

test("instrumentation.ts exists, guards runtime + build phase, and imports the runner dynamically from inside register()", () => {
  const path = join(repoRoot, "instrumentation.ts");
  assert.equal(existsSync(path), true, "Next only boots a root-level instrumentation.ts");

  const code = stripComments(readFileSync(path, "utf8"));

  // ① register() 是导出函数，两个守卫都在 register 里（顺序：守卫先、import 后）。
  assert.match(code, /export\s+async\s+function\s+register\s*\(/);
  const body = functionBody(code, "register");
  assert.match(body, /process\.env\.NEXT_RUNTIME\s*!==\s*["']nodejs["']/, "edge/node 必须分流");
  assert.match(body, /NEXT_PHASE\s*===\s*["']phase-production-build["']/, "build 期不许启动 runner");

  // ② 动态 import，且写在函数体里 —— 顶层静态 import 会在守卫生效前就求值整条依赖链。
  assert.doesNotMatch(code, /^import\b[^\n]*automation-runner/m, "automation-runner 不许被顶层静态 import");
  assert.equal(
    code.split("\n").filter((line) => /^\s*import\b[^\n]*automation-runner/.test(line)).length,
    0,
    "静态 import 即使换行/带空白也不行",
  );
  assert.match(body, /await\s+import\(\s*["']\.\/lib\/automation-runner["']\s*\)/);
  // import 必须排在守卫之后（否则守卫没意义）。
  assert.ok(body.indexOf("NEXT_RUNTIME") < body.indexOf("import("), "守卫必须在 import 之前");

  // ③ 真的把它启动了（否则 instrumentation 存在与否都一样）。
  assert.match(body, /startAutomationRunner\(\)/);
  assert.doesNotMatch(body, /await\s+startAutomationRunner\(\)/, "首次 tick 不许拖慢 register()");
});

test("automation-runner.ts has no top-level timer or file write (importing it must be side-effect free)", () => {
  const path = join(repoRoot, "lib", "automation-runner.ts");
  const code = stripComments(readFileSync(path, "utf8"));

  // ① 顶层（第 0 列）一行的副作用调用：一个都没有。
  const topLevelSideEffects = code
    .split("\n")
    .map((line, index) => ({ line: line.trimEnd(), index }))
    .filter(({ line }) => /^(setInterval|setTimeout|writeFileSync|appendFileSync|unlinkSync|mkdirSync|startAutomationRunner)\s*\(/.test(line));
  assert.deepEqual(
    topLevelSideEffects.map(({ line, index }) => `${index + 1}: ${line}`),
    [],
    "定时器与写盘只能出现在函数体里（列 0 = 模块求值时就执行）",
  );

  // ② 裸 `writeFileSync` 一次都不许有：写盘只走 `writePrivateFileAtomicSync()`（0600 + 原子）。
  assert.doesNotMatch(code, /\bwriteFileSync\s*\(/);

  // ③ 正控：定时器确实存在，装在 `startAutomationRunner()` 里、并且 `unref()` 过。
  assert.match(code, /\bsetInterval\s*\(/);
  assert.match(code, /\.unref\?\.\s*\(\)/, "定时器必须 unref，否则一个人吊住事件循环");
  assert.match(code, /export\s+function\s+startAutomationRunner\s*\(/);
  assert.match(functionBody(code, "startAutomationRunner"), /setInterval\(/);

  // ④ 单例落在 globalThis（模块级变量撑不过 HMR，HMR 之后会有两份 tick）。
  assert.match(code, /globalThis\.__piAutomationRunner/);
});
