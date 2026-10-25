import { NextResponse } from "next/server";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname } from "path";
import { randomUUID } from "crypto";
import { startRpcSession, isSessionBusyError } from "@/lib/rpc-manager";
import { allowFileRoot } from "@/lib/file-access";
import { resolveSessionPath } from "@/lib/session-reader";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { bumpSessionIndex, bumpProjectIndex } from "@/lib/session-index-watch";
import { apiErrorResponse } from "@/lib/api-error";

// POST /api/agent/new  body: { cwd: string; type: string; message: string; ... }
// Spawns a brand-new pi session. By default it also sends the first command;
// pass deferPrompt=true to create the session only and send the prompt later.
// Returns { sessionId, data } where sessionId is pi's real session id.
export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: string; parentSessionId?: string; sessionName?: string; [key: string]: unknown };
    const { cwd, ...command } = body;

    if (!cwd || typeof cwd !== "string") {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    if (!existsSync(cwd)) {
      return NextResponse.json({ error: `Directory does not exist: ${cwd}` }, { status: 400 });
    }

    // Use a one-time key so startRpcSession's lock doesn't conflict with real session ids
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

    let sessionFile = "";
    if (typeof parentSessionId === "string" && parentSessionId.trim()) {
      const parentPath = await resolveSessionPath(parentSessionId.trim());
      if (!parentPath) {
        return NextResponse.json({ error: "Parent session not found" }, { status: 404 });
      }
      const newManager = SessionManager.create(cwd, undefined);
      sessionFile = newManager.newSession({ parentSession: parentPath }) ?? "";
      // pi defers persisting a fresh session until the first assistant reply.
      // Write the header now so the child session is durable/browsable before
      // then, and so startRpcSession's open() keeps the same session id instead
      // of regenerating one for the not-yet-existing file.
      if (sessionFile) {
        const header = newManager.getHeader();
        if (header) {
          mkdirSync(dirname(sessionFile), { recursive: true });
          writeFileSync(sessionFile, `${JSON.stringify(header)}\n`, "utf8");
        }
      }
    }

    const tempKey = `__new__${randomUUID()}`;
    const { session, realSessionId } = await startRpcSession(tempKey, sessionFile, cwd, toolNames);

    // Make the new cwd immediately readable via /api/files and the file tree;
    // otherwise a file request for a brand-new project would 403 until the
    // allowed-roots cache refresh.
    allowFileRoot(cwd);

    // Apply pre-selected model before sending the prompt
    if (provider && modelId) {
      await session.send({ type: "set_model", provider, modelId });
    }

    // Apply pre-selected thinking level before sending the prompt
    if (thinkingLevel) {
      await session.send({ type: "set_thinking_level", level: thinkingLevel });
    }

    if (typeof sessionName === "string" && sessionName.trim()) {
      const sm = SessionManager.open(session.sessionFile);
      sm.appendSessionInfo(sessionName.trim());
    }

    // New session file is now visible: invalidate the cwd list + project index.
    bumpSessionIndex(cwd);
    bumpProjectIndex();

    if (deferPrompt === true) {
      return NextResponse.json({ success: true, sessionId: realSessionId, data: null });
    }

    const result = await session.send(promptCommand);
    // First prompt completed: the session's message count/content changed.
    bumpSessionIndex(cwd);
    return NextResponse.json({ success: true, sessionId: realSessionId, data: result });
  } catch (error) {
    if (isSessionBusyError(error)) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    return apiErrorResponse(error, { context: "POST /api/agent/new" });
  }
}
