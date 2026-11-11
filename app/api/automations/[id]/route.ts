/**
 * `PATCH` / `DELETE /api/automations/[id]` —— 改一条任务、删一条任务。
 *
 * 契约：`docs/plans/2026-11-10-automation-design-v2.md` §8 + §2.1（状态机）。
 *
 * PATCH：`{ state?: "active"|"paused", name?, schedule?, tools? }` → `{ task }`。
 * - 校验全在 `parsePatchBody()`（纯函数，`lib/automation-routes.test.mjs` 覆盖）：
 *   `minutes: 1` 是 `INVALID_SCHEDULE` 而不是被"修正"成 5；**未知字段忽略，不 400**。
 * - 落地全在 `applyTaskPatch()`：改 `schedule` 用 `nextSlotAfter()` 重算 `nextRunAt`、
 *   `state: "active"` 清零 `consecutiveFailures` 并把过去的槽重排到未来（§2.1「恢复时重算，不补跑」）。
 * - body 里没带的任务字段（`prompt` / `cwd` / `sessionId` …）一律不动：本阶段没有创建路由，
 *   也就没有"编辑 prompt"的入口（plan-v2 §1-F12）。
 *
 * DELETE：`{ success: true }`，**不删**任务绑定的会话文件。会话是用户的（里面有聊天记录、
 * 工具结果、附件），删任务只是"别再排期了"，不是"把这些也扔了"。也不去 `destroy()` 那个
 * wrapper：idle timer 会自然收尾，主动 destroy 会向 SSE 监听者直发 `session_detached`，
 * 踢掉正在看这个会话的标签页（§5.6）。
 *
 * 两条共同边界：
 * - 写盘走 `writeAutomationStore()`（`0600` + 原子替换），不用 `writeFileSync`；
 * - `read → 改 → 写` 之间没有 `await`（Node 单线程 + 同步写 = 这段不会被两个请求交错）。
 *   这也是这里不复用 runner 的 `updateStoreTask()` 的原因：那是单任务 read-modify-write，
 *   而 DELETE 需要整表过滤，两件事的形状不一样。
 */
import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { readAutomationStore, writeAutomationStore } from "@/lib/automation-store";
import {
  applyTaskPatch,
  automationRouteErrorDescriptor,
  parsePatchBody,
  projectTaskSummary,
  type AutomationRequestErrorCode,
} from "@/lib/automation-routes";

export const dynamic = "force-dynamic";

const CONTEXT = "PATCH/DELETE /api/automations/[id]";

/** 业务错误：封闭码 + 固定文案（`expose: true` 只放出我们自己的那句话）。 */
function fail(code: AutomationRequestErrorCode): NextResponse {
  const descriptor = automationRouteErrorDescriptor(code);
  return apiErrorResponse(new Error(descriptor.error), {
    context: CONTEXT,
    status: descriptor.status,
    code: descriptor.code,
    expose: true,
  });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      // 语法都不合法的 body：400（不是 INVALID_* 之一 —— 它连字段都没解析出来）。
      return apiErrorResponse(new Error("Request body is not valid JSON"), {
        context: CONTEXT,
        status: 400,
      });
    }

    const parsed = parsePatchBody(body);
    if (!parsed.ok) return fail(parsed.code);

    const store = readAutomationStore();
    const index = store.tasks.findIndex((task) => task && task.id === id);
    if (index < 0) return fail("TASK_NOT_FOUND");

    const next = applyTaskPatch(store.tasks[index], parsed.patch, Date.now());
    // 没有任何变化（空 patch / 值与现值相同）：不写盘。一次空 PATCH 不该刷新 `updatedAt`。
    if (!next) return NextResponse.json({ task: projectTaskSummary(store.tasks[index]) });

    const tasks = store.tasks.slice();
    tasks[index] = next;
    writeAutomationStore({ ...store, tasks });
    return NextResponse.json({ task: projectTaskSummary(next) });
  } catch (error) {
    return apiErrorResponse(error, { context: CONTEXT });
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const store = readAutomationStore();
    const index = store.tasks.findIndex((task) => task && task.id === id);
    if (index < 0) return fail("TASK_NOT_FOUND");

    const tasks = store.tasks.filter((_task, position) => position !== index);
    writeAutomationStore({ ...store, tasks });
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: CONTEXT });
  }
}
