import { NextResponse } from "next/server";
import { statSync } from "fs";
import { resolveSessionPath } from "@/lib/session-reader";
import {
  startRpcSession,
  getRpcSession,
  isSessionBusyError,
  isCompactionError,
} from "@/lib/rpc-manager";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { apiErrorResponse } from "@/lib/api-error";
import { ModelSelectionError } from "@/lib/model-selection-error";
import { ContextBudgetError } from "@/lib/context-budget";
import { ModelPersistError } from "@/lib/rpc-manager";
import { isSubagentControlError } from "@/lib/subagent-control-commands";
import { isPromptAdmissionError } from "@/lib/prompt-admission";

export const dynamic = "force-dynamic";

function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// POST /api/agent/[id] - Send a command to an existing session
/**
 * A budget change is applied by **rebuilding the wrapper**, not by mutating the
 * live model: `setModel()` resets the session's thinking level (measured —
 * `_getThinkingLevelForModelSwitch`), and writing `contextWindow` on the catalog
 * object would leak to every other session using that model.
 *
 * `destroy()` fans `session_detached` to SSE listeners, so the browser
 * reconnects and the next start injects the cloned model. Same precedent as a
 * project-trust change. Called **after** the command result is in hand so the
 * caller still gets its answer.
 */
function maybeRestartForBudget(
  wrapper: { destroy: () => void },
  body: { type: string },
  result: unknown,
): void {
  if (body.type !== "set_context_budget") return;
  if (!result || typeof result !== "object" || (result as { requiresRestart?: unknown }).requiresRestart !== true) return;
  wrapper.destroy();
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const body = await req.json() as { type: string; [key: string]: unknown };

    // Fast path: already-running session
    const existing = getRpcSession(id);
    if (existing?.isAlive()) {
      const result = await existing.send(body);
      maybeRestartForBudget(existing, body, result);
      return NextResponse.json({ success: true, data: result });
    }

    if (body.type === "abort") {
      return NextResponse.json({ success: true, data: { running: false } });
    }

    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // TOCTOU guard: the resolved path may have vanished since resolution and
    // reopening it would create a session file under a guessed cwd.
    try {
      statSync(filePath);
    } catch {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const cwd = SessionManager.open(filePath).getHeader()?.cwd;
    if (!cwd) {
      return NextResponse.json({ error: "Session file is missing a cwd" }, { status: 404 });
    }
    if (!directoryExists(cwd)) {
      return NextResponse.json(
        { error: `Project directory no longer exists: ${cwd}` },
        { status: 400 },
      );
    }

    const { session } = await startRpcSession(id, filePath, cwd);
    const result = await session.send(body);

    maybeRestartForBudget(session, body, result);
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    if (isSessionBusyError(error)) {
      return NextResponse.json({ error: error.message, code: error.code, reason: error.reason }, { status: 409 });
    }
    // The reservation was cancelled during the admission window (Stop pressed,
    // or the wrapper went away). Not 409: the client reads that as "another tab
    // owns the run" and would attach to a run that does not exist.
    if (isPromptAdmissionError(error)) {
      return apiErrorResponse(error, {
        context: "POST /api/agent/[id] prompt admission",
        status: 422,
        code: error.code,
        expose: true,
      });
    }
    // Compaction failures ("conversation is too short") are domain answers the
    // user asked for, not internal errors — the UI shows them as-is.
    if (isCompactionError(error)) {
      return apiErrorResponse(error, {
        context: "POST /api/agent/[id] compact",
        status: error.reason === "failed" ? 500 : 409,
        code: error.code,
        expose: true,
      });
    }
    // 切模型失败是用户可修复的配置问题（模型不存在 / 无凭据），不是 500。
    // 错误文案已在 ModelSelectionError 里写成可操作文案，因此显式 expose。
    if (error instanceof ModelSelectionError) {
      return apiErrorResponse(error, {
        context: "POST /api/agent/[id] set_model",
        status: error.status,
        code: error.code,
        expose: true,
      });
    }
    // 预算输入非法是用户可修复的输入问题，422 而不是 500。文案是固定串，不回显值/路径。
    if (error instanceof ContextBudgetError) {
      return apiErrorResponse(error, {
        context: "POST /api/agent/[id] set_context_budget",
        status: error.status,
        code: error.code,
        expose: true,
      });
    }
    // `subagent_*` control commands answer with their own closed code set
    // (`SUBAGENT_UNAVAILABLE` 501 / `SUBAGENT_RPC_TIMEOUT` 504 / `SUBAGENT_RUN_NOT_FOUND`
    // 404 / `SUBAGENT_INVALID_PARAMS` 422 / `SUBAGENT_RUN_NOT_CONTROLLABLE` 409 /
    // `SUBAGENT_CAPABILITY_MISSING` 501 / `SUBAGENT_EXECUTION_FAILED` 502).
    // They are domain answers (the UI acts on `code`), and the message already went
    // through `redactSubagentText()` — no absolute path can reach the browser here.
    if (isSubagentControlError(error)) {
      return apiErrorResponse(error, {
        context: "POST /api/agent/[id] subagent_control",
        status: error.status,
        code: error.code,
        expose: true,
      });
    }
    // 「切换成功但写设置失败」：用户需要知道默认值没有保存，否则会以为已落盘。
    if (error instanceof ModelPersistError) {
      return apiErrorResponse(error, {
        context: "POST /api/agent/[id] persist model defaults",
        status: error.status,
        code: error.code,
        expose: true,
      });
    }
    return apiErrorResponse(error, { context: "POST /api/agent/[id]" });
  }
}

// GET /api/agent/[id] - Get current agent state
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const session = getRpcSession(id);
    if (!session || !session.isAlive()) {
      return NextResponse.json({ running: false });
    }

    const state = await session.send({ type: "get_state" });
    return NextResponse.json({ running: session.isBusy(), state });
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/agent/[id]" });
  }
}
