"use strict";

const path = require("path");

/**
 * 启动前的安装完整性预检。
 *
 * 被截断的 npm 解包会留下一个"看起来装好了"的目录：`bin/pi-web.js` 在、
 * `package.json` 在，`.next/server/*-manifest.json` 不在。起因通常与包本身无关 ——
 * 磁盘配额/空间不足（EDQUOT / `Unknown system error -122`）、ENOSPC、安装被 Ctrl-C
 * 打断。`next start` 对这种情况的输出是一段和原因毫无关系的栈，用户拿不到任何线索。
 *
 * 这里只负责一件事：把"哪个运行时文件不见了"讲清楚，并给出可执行的修复步骤。
 *
 * 判据是**存在且非空**：EDQUOT 留下的常常是 0 字节文件（先创建、再写入失败），
 * 它比"文件不存在"更隐蔽，所以要单独报。
 */

/**
 * 一个"能跑起来"的安装必须有的文件（相对包根）。与 `scripts/check-npm-pack.mjs`
 * 共用这一份列表 —— 发布前的形状检查和启动前的运行时检查必须是同一个判据。
 */
const REQUIRED_BUILD_FILES = [
  ".next/BUILD_ID",
  ".next/required-server-files.json",
  ".next/server/app-paths-manifest.json",
  ".next/server/middleware-manifest.json",
];

const NEXT_ENTRY_LABEL = "node_modules/next/dist/bin/next";

const REINSTALL_COMMANDS = [
  "npm uninstall -g @seqyuan/annovibe",
  "npm cache clean --force",
  "npm install -g @seqyuan/annovibe",
];

// 与 `isQuotaExceededError()` / `formatFsError()`（bin/pi-web.js）同一套词汇：
// 运行时写不进去、和安装时没解全，是同一个 errno 的两种后果。
const QUOTA_CHECKS = "quota -s / df -h ~ / df -i ~ / du -sh ~/.pi ~/.npm";

/**
 * @param {object} input
 * @param {string} input.pkgDir 包根（仅用于拼路径与在报错里点名是哪一个安装）
 * @param {string | null | undefined} input.nextEntry 解析出来的 next CLI 入口（绝对路径）
 * @param {(target: string) => boolean} input.exists
 * @param {(target: string) => number} input.size 不存在时返回 0
 */
function checkInstallIntegrity({ pkgDir, nextEntry, exists, size }) {
  const missing = [];
  const empty = [];

  for (const relative of REQUIRED_BUILD_FILES) {
    const target = path.join(pkgDir, relative);
    if (!exists(target)) missing.push(relative);
    else if (!(size(target) > 0)) empty.push(relative);
  }

  // next 是独立依赖包，我们只能确认它的入口还在；被截断的 source map 不影响运行，
  // 不去逐个核对。
  if (!nextEntry || !exists(nextEntry)) missing.push(NEXT_ENTRY_LABEL);

  return { ok: missing.length === 0 && empty.length === 0, pkgDir, missing, empty };
}

function formatInstallIntegrityError(report) {
  const lines = [`annovibe 无法启动：这次安装不完整（${report.pkgDir}）。`];

  if (report.missing.length > 0) {
    lines.push(`  缺失：${report.missing.join("、")}`);
  }
  if (report.empty.length > 0) {
    lines.push(`  空文件（写到一半就中断了）：${report.empty.join("、")}`);
  }

  lines.push("");
  lines.push("最常见的原因是解包时磁盘配额用尽（EDQUOT, errno 122）或空间不足。npm 对");
  lines.push("这种失败只会打印 `npm warn tar TAR_ENTRY_ERROR Unknown system error -122`，");
  lines.push("安装看上去成功了，文件其实只解出了一部分。");
  lines.push("");
  lines.push(`先查空间：${QUOTA_CHECKS}`);
  lines.push("然后彻底重装（装在项目里就去掉 -g）：");
  for (const command of REINSTALL_COMMANDS) lines.push(`  ${command}`);
  lines.push("");
  lines.push("空间充足、重装后仍然报这个错，请把上面这几行原样报给我们。");

  return lines.join("\n");
}

module.exports = {
  REQUIRED_BUILD_FILES,
  NEXT_ENTRY_LABEL,
  REINSTALL_COMMANDS,
  QUOTA_CHECKS,
  checkInstallIntegrity,
  formatInstallIntegrityError,
};
