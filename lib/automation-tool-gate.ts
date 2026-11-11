/**
 * `automation_create` 的开关：**一个环境变量，零 IO**。
 *
 * 契约来源：`docs/plans/2026-11-11-automation-create-tool.md` §2.2。
 *
 * 为什么连带 runner 的开关：runner 关掉时创建任务等于生产一个永远不会跑的空壳（没有 tick、
 * 没有结算、没有审计），而模型看到的是一句"已创建"。同一个开关同时让 `npm run test:api`
 * 保持确定性 —— 那边正是用 `ANNOVIBE_AUTOMATION_RUNNER=0` 起服务器的，于是那边不会意外看到
 * 这个工具（`scripts/api-smoke.mjs` 的 15ab 断言它不在 `get_tools` 里）。
 *
 * 刻意**没有**参数、没有缓存、没有默认开关文件：`process.env` 在进程生命周期里不变，加一层
 * 缓存只会多一处需要失效的状态。
 */

export const AUTOMATION_RUNNER_ENV = "ANNOVIBE_AUTOMATION_RUNNER";

/** `ANNOVIBE_AUTOMATION_RUNNER !== "0"`（默认开）。 */
export function automationToolsEnabled(): boolean {
  return process.env[AUTOMATION_RUNNER_ENV] !== "0";
}
