import { NextResponse } from "next/server";
import { isSessionBusyError } from "@/lib/rpc-manager";
import { createSession, SessionCreateError } from "@/lib/session-create";
import { bumpSessionIndex } from "@/lib/session-index-watch";
import { apiErrorResponse } from "@/lib/api-error";

// POST /api/agent/new  body: { cwd: string; type: string; message: string; ... }
// Spawns a brand-new pi session. By default it also sends the first command;
// pass deferPrompt=true to create the session only and send the prompt later.
// Returns { sessionId, data } where sessionId is pi's real session id.
//
// The creation path itself lives in `lib/session-create.ts` — the automation
// runner creates task sessions with no HTTP request behind them, and a copy of
// these steps would drift from this route. This handler only parses the body,
// calls it, and (optionally) sends the first prompt.
export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: string; [key: string]: unknown };
    const { cwd, ...command } = body;
    // `createSession()` rejects an empty/non-string cwd with the exact 400 the
    // route has always returned ("cwd is required").
    const sessionCwd = typeof cwd === "string" ? cwd : "";

    const { provider, modelId, toolNames, thinkingLevel, parentSessionId, sessionName, deferPrompt, ...promptCommand } = command as {
      provider?: string;
      modelId?: string;
      toolNames?: string[];
      thinkingLevel?: string;
      parentSessionId?: string;
      sessionName?: string;
      deferPrompt?: boolean;
      [key: string]: unknown;
    };

    const { session, sessionId } = await createSession({
      cwd: sessionCwd,
      toolNames,
      sessionName,
      parentSessionId,
      provider,
      modelId,
      thinkingLevel,
    });

    if (deferPrompt === true) {
      return NextResponse.json({ success: true, sessionId, data: null });
    }

    const result = await session.send(promptCommand);
    // First prompt completed: the session's message count/content changed.
    bumpSessionIndex(sessionCwd);
    return NextResponse.json({ success: true, sessionId, data: result });
  } catch (error) {
    if (error instanceof SessionCreateError) {
      // 400 for a bad/missing cwd, 404 for an unknown parent session — the same
      // statuses and messages this route returned before the split.
      return NextResponse.json(
        { error: error.message },
        { status: error.code === "PARENT_SESSION_NOT_FOUND" ? 404 : 400 },
      );
    }
    if (isSessionBusyError(error)) {
      return NextResponse.json({ error: error.message, code: error.code, reason: error.reason }, { status: 409 });
    }
    return apiErrorResponse(error, { context: "POST /api/agent/new" });
  }
}
