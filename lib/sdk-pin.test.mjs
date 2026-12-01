import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * pi SDK 的钉版与 TypeBox 的入口。
 *
 * 1.4 → 1.7 只有一个硬断点：**pi-ai 1.5 起主入口不再 re-export TypeBox**。
 * 三个工具扩展（memory / plot-kernel / automation）用 `Type` 建参数 schema，
 * 它们走的是 Next/webpack 的普通解析，**不是** pi 扩展加载器那条会把
 * `@earendil-works/pi-ai` 映射到 compat + 内置 TypeBox 的路径 —— 所以文档里
 * 「扩展继续从 pi-ai 导入 Type」那句话对本仓库不成立。改用 `typebox` 直接依赖。
 *
 * 三个包是同一个 monorepo 的同一次发布：版本必须逐字相同且是精确值，
 * 半升级（pi-ai 1.7 + pi-coding-agent 1.4）在 tsc 下可能全绿而在运行期炸。
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const SDK_PACKAGES = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-coding-agent",
];
const EXACT = /^\d+\.\d+\.\d+$/;

test("每个 @earendil-works/* 依赖都是精确版本，且三者同版", () => {
  const versions = [];
  for (const name of SDK_PACKAGES) {
    const range = pkg.dependencies?.[name];
    assert.ok(range, `${name} 必须是 runtime dependency`);
    assert.match(range, EXACT, `${name} 必须精确钉版，当前 ${range}`);
    versions.push(range);
  }
  assert.equal(new Set(versions).size, 1, `三个包必须同版：${versions.join(" / ")}`);
});

test("typebox 精确钉版，且与 pi-coding-agent 自己依赖的是同一版", () => {
  const range = pkg.dependencies?.typebox;
  assert.ok(range, "typebox 必须是 runtime dependency（三个扩展的 schema 用它）");
  assert.match(range, EXACT, `typebox 必须精确钉版，当前 ${range}`);
  // 两版会在树里装出两份 TypeBox，schema 的 symbol 品牌不互认。
  const sdkPkg = JSON.parse(
    readFileSync(join(root, "node_modules/@earendil-works/pi-coding-agent/package.json"), "utf8"),
  );
  assert.equal(range, sdkPkg.dependencies?.typebox, "与 pi-coding-agent 的 typebox 版本不一致");
});

test("没有源码再从 @earendil-works/pi-ai 导入 Type（1.5 起已删除）", () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry === "node_modules" || entry.startsWith(".")) continue;
        walk(path);
        continue;
      }
      if (!/\.(ts|tsx|mjs|js)$/.test(entry) || entry.endsWith(".test.mjs")) continue;
      const text = readFileSync(path, "utf8");
      if (/import\s*\{[^}]*\bType\b[^}]*\}\s*from\s*["']@earendil-works\/pi-ai["']/.test(text)) {
        offenders.push(path.slice(root.length + 1));
      }
    }
  };
  for (const dir of ["lib", "app", "components", "hooks", "scripts", "bin"]) walk(join(root, dir));
  assert.deepEqual(offenders, [], `这些文件仍从 pi-ai 导入 Type：${offenders.join(", ")}`);
});

test("typebox 在打包门禁的 runtime 依赖白名单里", () => {
  // 漏了它，`check-npm-pack.mjs` 会把这次升级判成「误加运行期依赖」而红。
  const text = readFileSync(join(root, "scripts/check-npm-pack.mjs"), "utf8");
  const block = text.slice(text.indexOf("ALLOWED_RUNTIME_DEPENDENCIES"), text.indexOf("]);", text.indexOf("ALLOWED_RUNTIME_DEPENDENCIES")));
  assert.match(block, /"typebox"/);
});

test("生产审计门禁不再挂着 minimatch 的显式例外", () => {
  // 那条例外的复审触发条件就是这次升级；pi-coding-agent 1.7 已钉 minimatch 11.0.3。
  // 注意：钉的是 **minimatch 那条**（GHSA-G3HV-75WG-M249）不许回来，不是禁止一切例外——
  // 别的带复审触发的显式例外（如 cross-spawn，tech-debt §51）是门禁脚本自己文档化的机制。
  const text = readFileSync(join(root, "scripts/audit-prod.mjs"), "utf8");
  const start = text.indexOf("const ALLOWED_ADVISORIES");
  const mapLiteral = text.slice(start, text.indexOf(");", start) + 2);
  assert.equal(/GHSA-G3HV-75WG-M249/i.test(mapLiteral), false, `minimatch 升级已落地，那条例外必须删掉而不是续期：${mapLiteral}`);
  const sdkPkg = JSON.parse(
    readFileSync(join(root, "node_modules/@earendil-works/pi-coding-agent/package.json"), "utf8"),
  );
  const minimatch = String(sdkPkg.dependencies?.minimatch ?? "");
  const parts = minimatch.split(".").map(Number);
  const fixed = [11, 0, 1];
  const atLeastFixed = parts[0] > fixed[0]
    || (parts[0] === fixed[0] && (parts[1] > fixed[1] || (parts[1] === fixed[1] && parts[2] >= fixed[2])));
  assert.ok(atLeastFixed, `minimatch 仍低于 11.0.1：${minimatch}`);
});