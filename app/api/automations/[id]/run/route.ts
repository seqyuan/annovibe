/**
 * `POST /api/automations/[id]/run` —— 「立即运行」。
 *
 * 契约：`docs/plans/2026-11-10-automation-design-v2.md` §8：
 * **`run` 是"启动"不是"等待"**。同步等一次 8 分钟的运行会挂住 HTTP 连接（浏览器超时、
 * 代理断开、用户以为失败又点一次）。
 *
 * 所以这里只有一次同步的 claim + 一次 `void runTask()`，然后立刻 `{ success: true }`。
 * 四条准入检查与它们的错误码都在 `requestAutomationRun()`（`lib/automation-runner.ts`）里，
 * 顺序是：任务不存在 404 → 已在跑 409 → 不是 `active` 409 → 另一实例持锁 409 → cwd 不可用 400。
 *
 * 三个刻意的选择：
 * - **不写第二套授权**：`session` 类由 `proxy.ts` 兜底（`lib/api-auth.test.mjs` 有一条断言
 *   `…/run/extra` 仍是 `session`，防的是有人在这里加前缀放宽）。
 * - **不在响应里回运行 id / 会话 id**：`GET /api/automations` 会带 `lastStatus: "running"`，
 *   C5 的状态条靠轮询它；把内部 id 塞进这里只会多一份要同步的形状。
 * - **写盘失败 = 500**（`apiErrorResponse` 的默认分支）：claim 没落盘就是"没发生"，
 *   不能回 `success: true` —— 那会让用户以为任务跑起来了。
 */
import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { automationRouteErrorDescriptor, type AutomationRequestErrorCode } from "@/lib/automation-routes";
import { requestAutomationRun } from "@/lib/automation-runner";

export const dynamic = "force-dynamic";

const CONTEXT = "POST /api/automations/[id]/run";

function fail(code: AutomationRequestErrorCode): NextResponse {
  const descriptor = automationRouteErrorDescriptor(code);
  return apiErrorResponse(new Error(descriptor.error), {
    context: CONTEXT,
    status: descriptor.status,
    code: descriptor.code,
    expose: true,
  });
}

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const result = requestAutomationRun(id);
    if (!result.ok) return fail(result.code ?? "TASK_NOT_FOUND");
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: CONTEXT });
  }
}
