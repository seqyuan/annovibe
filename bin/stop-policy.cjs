"use strict";

/**
 * `annovibe stop` 的身份判定。三个身份来源（`/proc/<pid>/cmdline`、`ps`、`lsof`）
 * 在 Windows 上一个都没有，于是每个 pid 都查成空字符串 —— 而「查不出来」与
 * 「确认不是 annovibe」是两件事：前者不能删 state、不能报成功。
 */

/** 有身份来源的平台上，认不出的进程是别人的服务，跳过；没有来源时只能说"不知道"。 */
function classifyStopCandidate({ platform, looksLikeAnnoVibe }) {
  if (looksLikeAnnoVibe) return "stop";
  return platform === "win32" ? "unverified" : "skip";
}

/** `findListeningPids()` 在 Windows 上无条件返回 []，那是"没查"，不是"没有"。 */
function canConfirmNoListener(platform) {
  return platform !== "win32";
}

function stopExitCode({ stopped, unverifiedCount }) {
  return stopped && unverifiedCount === 0 ? 0 : 1;
}

const UNVERIFIED_STOP_HINT =
  "Stop them manually (Task Manager, or `taskkill /PID <pid>`), then re-run `annovibe stop`.";

module.exports = { classifyStopCandidate, canConfirmNoListener, stopExitCode, UNVERIFIED_STOP_HINT };