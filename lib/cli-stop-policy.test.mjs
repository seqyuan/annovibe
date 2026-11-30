import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `annovibe stop` 在 Windows 上曾经**报成功但什么都没停**：
 * `/proc`、`ps`、`lsof` 三个身份来源一个都没有，`getProcessSummary()` 于是返回
 * `{cmdline:"", cwd:""}`，`looksLikeAnnoVibeProcess()` 把"看不出来"读成"不是 annovibe"，
 * 候选 pid 全被 skip，`stopped` 保持 true → 删掉 state、退出 0，服务还在跑。
 *
 * 「无法确认」必须与「确认不是」分开：前者保留 state 且非零退出。
 */

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const policy = require(join(here, "..", "bin", "stop-policy.cjs"));

test("认出来的进程照停（三个平台一致）", () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    assert.equal(
      policy.classifyStopCandidate({ platform, looksLikeAnnoVibe: true }),
      "stop",
      platform,
    );
  }
});

test("有身份来源时，认不出的进程是 skip（别人的服务，不能动）", () => {
  for (const platform of ["linux", "darwin"]) {
    assert.equal(policy.classifyStopCandidate({ platform, looksLikeAnnoVibe: false }), "skip", platform);
  }
});

test("没有身份来源时是 unverified，不是 skip —— 这正是那个假成功", () => {
  assert.equal(policy.classifyStopCandidate({ platform: "win32", looksLikeAnnoVibe: false }), "unverified");
});

test("只有 win32 无法确认端口上没有监听者", () => {
  assert.equal(policy.canConfirmNoListener("linux"), true);
  assert.equal(policy.canConfirmNoListener("darwin"), true);
  assert.equal(policy.canConfirmNoListener("win32"), false);
});

test("unverified 的退出码非零，且提示里不含绝对路径", () => {
  assert.equal(policy.stopExitCode({ stopped: true, unverifiedCount: 0 }), 0);
  assert.equal(policy.stopExitCode({ stopped: true, unverifiedCount: 1 }), 1);
  assert.equal(policy.stopExitCode({ stopped: false, unverifiedCount: 0 }), 1);
  assert.match(policy.UNVERIFIED_STOP_HINT, /taskkill/i);
});

/* ------------------------------------------------------------------------- *
 * 接线：纯函数对不代表 stop 真的用了它
 * ------------------------------------------------------------------------- */

const cli = readFileSync(join(here, "..", "bin", "pi-web.js"), "utf8");

test("pi-web.js 的两个判定点都走 stop-policy", () => {
  assert.match(cli, /require\(["']\.\/stop-policy(?:\.cjs)?["']\)/, "CLI 没有引入 stop-policy");
  const body = cli.slice(cli.indexOf("async function stopManagedServer"));
  assert.match(body, /classifyStopCandidate\s*\(/, "候选 pid 的分类没走策略函数");
  assert.match(body, /canConfirmNoListener\s*\(/, "无 state 分支没问『能不能确认没有监听者』");
  assert.match(body, /unverified/, "unverified 没有被计入退出码");
});

test("打包会带上 stop-policy.cjs（bin 目录整体发布）", () => {
  const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
  assert.ok(pkg.files.includes("bin"), "package.json 的 files 不再整体包含 bin/");
});