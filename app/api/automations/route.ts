/**
 * `GET /api/automations` —— 任务列表（C 阶段唯一的列表出口）。
 *
 * 契约：`docs/plans/2026-11-10-automation-design-v2.md` §8。
 *
 * ```jsonc
 * { "tasks": [{ "id": "0f0a1c2e-…", "name": "每日进展汇总", "cwd": "/path", "prompt": "…",
 *               "schedule": { "type": "daily", "hour": 9, "minute": 0 }, "tools": "read-only",
 *               "state": "active", "sessionId": "01a1…", "nextRunAt": "…", "lastRunAt": "…",
 *               "lastStatus": "ok", "lastErrorCode": null, "consecutiveFailures": 0,
 *               "recentRuns": [] }] }
 * ```
 *
 * 四条纪律：
 *
 * 1. **含 `prompt`**（plan-v2 §1-F17）。`/api/workbench/status` 的"不含 prompt / cwd / sessionId"
 *    只适用于那个状态条端点；`/api/automations` 就是任务 prompt 的编辑器，删了它等于把 API 变砖。
 * 2. **不含会话文件路径**。投影走 `lib/automation-routes.ts` 的白名单，绝不 `{ ...task }`
 *    （store 会原样保留未知字段，那是前向兼容的要求，不能顺手把它们送上屏）。
 * 3. **授权只靠 `proxy.ts`**：`classifyApiPath()` 的默认分支就是 `session`，这里不写第二套边界
 *    （`lib/api-auth.test.mjs` 有 4 条分类断言，含 `…/run/extra` 防前缀放宽）。
 * 4. **顺带懒启动 runner**（设计 §5.1 的第 2 条兜底）。`instrumentation.ts` 覆盖不到宿主时，
 *    第一个打开页面的人就是启动点。`startAutomationRunner()` 是幂等的（`globalThis` 单例 +
 *    `started` 标记 + 单实例锁），所以这里多调一次没有代价；它**不 await 首次 tick**。
 *
 * 没有 `POST`（plan-v2 §1-F12）：首期创建走 CLI / 手写 JSON，模型可调用的创建工具是下一个包。
 */
import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { readAutomationStore } from "@/lib/automation-store";
import { projectTaskSummaries } from "@/lib/automation-routes";
import { startAutomationRunner } from "@/lib/automation-runner";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    // 幂等懒启动（设计 §5.1 把它叫作 `ensureAutomationRunner()`；C3 落地的导出名是
    // `startAutomationRunner()`）。放在读盘之前：一个坏掉的任务文件不该让 runner 永远不启动。
    startAutomationRunner();
    const store = readAutomationStore();
    return NextResponse.json({ tasks: projectTaskSummaries(store.tasks) });
  } catch (error) {
    // 损坏的 `automations.json` 落到这里：500 + 通用文案，细节只进服务端日志
    // （store 的规则是"解析失败拒绝写回"，所以唯一的出路是人去修文件）。
    return apiErrorResponse(error, { context: "GET /api/automations" });
  }
}
