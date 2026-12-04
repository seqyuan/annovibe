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

test("生产审计门禁：minimatch 与 cross-spawn 两条例外都不许回来", () => {
  // 两条例外的复审触发条件都是用升级兑现的：minimatch 随 pi-coding-agent 1.7（11.0.3），
  // cross-spawn 随 1.8（7.1.2，同时关掉 GHSA-GHV9-86VM-4V8M 与 GHSA-M6QR-M48X-3XHH）。
  // 钉的是这三个 id 不许回来，不是禁止一切例外——带复审触发的显式例外是门禁脚本
  // 自己文档化的机制（现为 0 条）。
  const text = readFileSync(join(root, "scripts/audit-prod.mjs"), "utf8");
  const start = text.indexOf("const ALLOWED_ADVISORIES");
  const mapLiteral = text.slice(start, text.indexOf(");", start) + 2);
  for (const id of ["GHSA-G3HV-75WG-M249", "GHSA-GHV9-86VM-4V8M", "GHSA-M6QR-M48X-3XHH"]) {
    assert.equal(
      new RegExp(id, "i").test(mapLiteral),
      false,
      `升级已落地，${id} 那条例外必须删掉而不是续期：${mapLiteral}`,
    );
  }
  const sdkPkg = JSON.parse(
    readFileSync(join(root, "node_modules/@earendil-works/pi-coding-agent/package.json"), "utf8"),
  );
  const minimatch = String(sdkPkg.dependencies?.minimatch ?? "");
  assert.ok(compareVersions(minimatch, "11.0.1") >= 0, `minimatch 仍低于 11.0.1：${minimatch}`);
});

test("装上的是 7.1.0 之后的 cross-spawn（SDK 1.8 钉的 7.1.2）", () => {
  // 与 minimatch 那条同一个陷阱：SDK 的 package.json 写的是它的**声明**，不是解析结果。
  // 1.7.0 声明 7.0.6（落在两条 Windows 注入 advisory 的区间里）—— 门禁必须问磁盘上
  // 真的装了什么，否则一条声明就能让门禁保持绿色。
  const installed = JSON.parse(
    readFileSync(join(root, "node_modules/cross-spawn/package.json"), "utf8"),
  ).version;
  assert.ok(compareVersions(installed, "7.1.0") >= 0, `安装的 cross-spawn 仍是 ${installed}`);
});

test("装上的是 11.0.8 之后的 minimatch（override），不是 SDK 声明的钉版", () => {
  // SDK 精确钉的 11.0.3 落在 GHSA-CF2H-PXJQ-68XW / GHSA-C859-JR93-M5J4 /
  // GHSA-HQMV-QGP3-JX75 的区间里，而三个都是**同 major 的 patch 修复**（11.0.8 / 11.0.10），
  // 不需要降级 SDK。所以 package.json 的 overrides 把解析结果抬到 11.0.10。
  //
  // 这条断言的失效方式值得说明：SDK 的 `package.json` 里仍然写着 11.0.3（那是它的声明，
  // 不是解析结果），只读声明会得到「已经 >= 11.0.1」的假绿；门禁问的是磁盘上真的装了什么。
  const installed = JSON.parse(readFileSync(join(root, "node_modules/minimatch/package.json"), "utf8")).version;
  assert.ok(compareVersions(installed, "11.0.8") >= 0, `安装的 minimatch 仍是 ${installed}`);
});

test("overrides 不得把 SDK 精确钉住的依赖降级", () => {
  // 真实事故：pi SDK 1.4 时代把 undici 钉到 8.12.3 写进 overrides，1.7 升到 8.12.4 之后
  // 这条例外仍留在 package.json —— override 优先级更高，于是**悄悄把 SDK 的选择降了一级**，
  // 而 `npm ls` 只显示 "overridden"，没有任何门禁会红。这里把它变成一条断言。
  //
  // 规则只有一条：SDK 用精确版本声明同一个包时，override 必须不低於它（同版或更高）。
  // 高于它是允许的：那正是 minimatch 那条的形态（修 advisory 且不跨 major）。
  const overrides = pkg.overrides ?? {};
  const offenders = [];
  for (const name of SDK_PACKAGES) {
    const sdkPkg = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8"));
    for (const [dep, sdkRange] of Object.entries(sdkPkg.dependencies ?? {})) {
      const override = overrides[dep];
      if (override === undefined) continue;
      if (!EXACT.test(String(sdkRange))) continue;
      if (!EXACT.test(String(override))) {
        offenders.push(`${dep}: ${name} 钉 ${sdkRange}，override 是范围 ${override}`);
        continue;
      }
      if (compareVersions(String(override), String(sdkRange)) < 0) {
        offenders.push(`${dep}: ${name} 钉 ${sdkRange}，override 降到 ${override}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `overrides 与 SDK 的精确钉版相矛盾：${offenders.join(" / ")}`);
});

/** 三段式版本比较（够用：SDK 与 overrides 都是 `x.y.z`）。 */
function compareVersions(a, b) {
  const left = String(a).split(".").map((part) => Number.parseInt(part, 10) || 0);
  const right = String(b).split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}