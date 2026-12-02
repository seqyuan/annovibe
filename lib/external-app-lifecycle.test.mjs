import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * 外部应用（h5adexp / R stexp）的子进程生命周期守卫。
 *
 * 为什么是源码守卫：`lib/external-app-manager.ts` 的每条路径都要
 * `spawn()` 一个真实进程（h5adexp 二进制或 R 内核），本仓的 CI 里两者都不存在，
 * 所以「删掉一行 → 全绿」的形态只能靠钉住那几行的**结构与理由**来防。
 * 它证明不了行为，只能证明这些决定还在；真机验证记在 docs/tech-debt.md §60。
 */

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "..", "lib", "external-app-manager.ts"), "utf8");

test("服务退出时杀掉子进程，但**不**接管 SIGINT/SIGTERM", () => {
  assert.match(source, /process\.once\("exit",\s*\(\)\s*=>\s*killAllChildren\(/, "没有 exit 钩子：\n服务正常退出时 h5adexp / stexp 会变成孤儿");
  // 注册 SIGINT/SIGTERM 监听器会**去掉 Node 的默认终止行为**，而 `next start` 自己
  // 也有处理函数 —— 为省一个子进程换来一个不响应的服务，是更坏的交换。
  assert.equal(/process\.(once|on)\(\s*"(SIGINT|SIGTERM|SIGHUP)"/.test(source), false, "不要接管信号：那会覆盖 Node 的默认终止与 next 自己的 handler");
});

test("端口被抢时按次重试，且只统计本次尝试的日志", () => {
  assert.match(source, /const MAX_START_ATTEMPTS = (\d+);/, "没有重试上限");
  assert.match(source, /ADDRESS_IN_USE_RE\.test\(app\.logs\.slice\(logStart\)/, "重试判断必须只看本次尝试的日志：累计日志里的旧 EADDRINUSE 会让重试永远成立");
  assert.match(source, /if \(!portTaken \|\| attempt === MAX_START_ATTEMPTS\) break;/, "重试循环没有终点");
});

test("被放弃的那次尝试的迟到事件不能改写新尝试的状态", () => {
  // 两次尝试共用同一个 `app` 对象：不给 child 身份判据，上一轮 exit 的 "error"
  // 会盖掉这一轮的 "running"。
  assert.match(source, /function childStillOwns\(/, "缺少 child 身份判据");
  // 逐个 handler 截到它自己的 `});`，而不是“往后看 400 字符” —— 后者会被隔壁
  // handler 的守卫蒙混过关（实测过：删掉 stdout 的守卫，400 字符窗口里仍有 stderr 的）。
  const handlers = ["stdout.on(\"data\"", "stderr.on(\"data\"", "child.on(\"error\"", "child.on(\"exit\""];
  for (const handler of handlers) {
    const index = source.indexOf(handler);
    assert.ok(index >= 0, `找不到 ${handler}`);
    const end = source.indexOf("\n    });", index);
    assert.ok(end > index, `${handler} 找不到边界`);
    const body = source.slice(index, end);
    assert.ok(body.includes("childStillOwns(app, child)"), `${handler} 没有身份判据`);
  }
});

test("stop 只有在进程真的退出后才报 stopped", () => {
  assert.match(source, /did not exit after SIGKILL/, "SIGKILL 之后仍活着时必须报 error，而不是 stopped");
});
