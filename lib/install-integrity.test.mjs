import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 一次被截断的 npm 解包（磁盘配额、ENOSPC、Ctrl-C）留下的目录**看起来**是装好的：
 * `bin/pi-web.js` 在、`package.json` 在，`.next/server/*-manifest.json` 不在。
 * 三个启动入口对这种情况只有一句 "Build artifacts not found. Please report this issue."，
 * `next start` 的栈又和原因无关 —— 用户拿不到任何可执行的信息。
 *
 * 这个文件钉住三件事：判据（存在**且非空**）、报错文本（点出 EDQUOT + 修复命令）、
 * 以及"三个入口都真的调用了它"（删掉调用点，这里必须变红）。
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const require = createRequire(import.meta.url);
const integrity = require(join(repoRoot, "bin", "install-integrity.cjs"));

const PKG_DIR = "/opt/lib/node_modules/@seqyuan/annovibe";
const NEXT_ENTRY = join(PKG_DIR, "node_modules", "next", "dist", "bin", "next");

/** 一个假文件系统：路径 → 字节数。 */
function fakeFs(entries) {
  return {
    exists: (target) => Object.hasOwn(entries, target),
    size: (target) => entries[target] ?? 0,
  };
}

function completeInstall() {
  const entries = {};
  for (const relative of integrity.REQUIRED_BUILD_FILES) {
    entries[join(PKG_DIR, relative)] = 128;
  }
  entries[NEXT_ENTRY] = 512;
  return entries;
}

function check(entries, nextEntry = NEXT_ENTRY) {
  return integrity.checkInstallIntegrity({ pkgDir: PKG_DIR, nextEntry, ...fakeFs(entries) });
}

test("完整安装是干净通过（正向对照 —— 少了它，下面每条都能对着一个永远报错的实现通过）", () => {
  const report = check(completeInstall());
  assert.equal(report.ok, true);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.empty, []);
  assert.equal(report.pkgDir, PKG_DIR);
});

test("缺少 .next/BUILD_ID 被判为缺失", () => {
  const entries = completeInstall();
  delete entries[join(PKG_DIR, ".next/BUILD_ID")];

  const report = check(entries);
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, [".next/BUILD_ID"]);
  assert.deepEqual(report.empty, []);
});

test("0 字节文件是 empty，不是 missing —— EDQUOT 留下的正是这种文件", () => {
  const entries = completeInstall();
  const truncated = join(PKG_DIR, ".next/server/app-paths-manifest.json");
  entries[truncated] = 0;

  const report = check(entries);
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.empty, [".next/server/app-paths-manifest.json"]);
});

test("next 入口不见了（依赖装失败）单独点名", () => {
  const entries = completeInstall();
  delete entries[NEXT_ENTRY];

  const report = check(entries);
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes(integrity.NEXT_ENTRY_LABEL), report.missing.join(","));
});

test("nextEntry 为 null（解析不出 next）同样算缺失，不能静默通过", () => {
  const report = check(completeInstall(), null);
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, [integrity.NEXT_ENTRY_LABEL]);
});

test("报错文本包含包路径、缺失项、EDQUOT 线索和可复制的修复命令", () => {
  const entries = completeInstall();
  delete entries[join(PKG_DIR, ".next/BUILD_ID")];
  entries[join(PKG_DIR, ".next/server/middleware-manifest.json")] = 0;

  const message = integrity.formatInstallIntegrityError(check(entries));
  assert.match(message, /这次安装不完整/);
  assert.match(message, new RegExp(PKG_DIR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(message, /\.next\/BUILD_ID/);
  assert.match(message, /空文件/);
  assert.match(message, /EDQUOT, errno 122/);
  assert.match(message, /Unknown system error -122/);
  assert.ok(message.includes(integrity.QUOTA_CHECKS), "缺空间排查命令");
  for (const command of integrity.REINSTALL_COMMANDS) {
    assert.ok(message.includes(`  ${command}`), `缺少修复命令: ${command}`);
  }
});

test("启动入口守卫：三个入口都走 assertInstallIntact()，旧的占位提示不再出现", () => {
  const source = readFileSync(join(repoRoot, "bin", "pi-web.js"), "utf8");

  // start（前台）/ __server（supervisor）/ __next（真正的 next start）
  const calls = source.match(/if \(!assertInstallIntact\(\)\)/g) ?? [];
  assert.equal(calls.length, 3, "三个启动入口都必须做预检");
  assert.equal(
    source.includes("Build artifacts not found"),
    false,
    "占位提示已被可诊断的报错取代，别再回来",
  );
});

test("发布形状：bin 整目录进 tarball，所以 install-integrity.cjs 会自动随包发出", () => {
  const packageJson = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  assert.ok((packageJson.files ?? []).includes("bin"), "files 必须包含 bin/");

  // 发布前的形状检查与运行时预检共用一个判据：列表只有一处定义。
  const packCheck = readFileSync(join(repoRoot, "scripts", "check-npm-pack.mjs"), "utf8");
  assert.match(packCheck, /install-integrity\.cjs/);
  assert.match(packCheck, /REQUIRED_BUILD_FILES/);
  assert.equal(
    /\.next\/BUILD_ID/.test(packCheck),
    false,
    "清单在 bin/install-integrity.cjs 里，别在 check-npm-pack.mjs 里再抄一份",
  );
});
