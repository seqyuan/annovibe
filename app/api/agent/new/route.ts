import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { randomUUID } from "crypto";
import { startRpcSession } from "@/lib/rpc-manager";
import { resolveSessionPath } from "@/lib/session-reader";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { setSessionMeta } from "@/lib/session-meta-store";

// POST /api/agent/new  body: { cwd: string; type: string; message: string; ... }
// Spawns a brand-new pi session and immediately sends the first command.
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
    const { provider, modelId, toolNames, thinkingLevel, parentSessionId, sessionName, workbenchMeta, ...promptCommand } = command as {
      provider?: string;
      modelId?: string;
      toolNames?: string[];
      thinkingLevel?: string;
      parentSessionId?: string;
      sessionName?: string;
      workbenchMeta?: { sourcePath?: string; kernel?: "r" | "python"; kernelId?: string; kernelDisplayName?: string };
      [key: string]: unknown;
    };

    let sessionFile = "";
    const isWorkbenchSession = workbenchMeta && typeof workbenchMeta === "object";
    if (!isWorkbenchSession && typeof parentSessionId === "string" && parentSessionId.trim()) {
      const parentPath = await resolveSessionPath(parentSessionId.trim());
      if (!parentPath) {
        return NextResponse.json({ error: "Parent session not found" }, { status: 404 });
      }
      const newManager = SessionManager.create(cwd, undefined);
      sessionFile = newManager.newSession({ parentSession: parentPath }) ?? "";
    }

    const tempKey = `__new__${randomUUID()}`;
    const { session, realSessionId } = await startRpcSession(tempKey, sessionFile, cwd, toolNames);

    // Keep the files-route allowed-roots cache (see app/api/files/[...path]/route.ts)
    // in sync so the new cwd is immediately readable via /api/files. Without this,
    // a file request under a brand-new cwd would 403 for up to the cache TTL.
    globalThis.__piAllowedRootsCache?.roots.add(cwd);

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

    if (isWorkbenchSession) {
      await setSessionMeta(realSessionId, {
        sessionKind: "workbench",
        lastToolNames: Array.isArray(toolNames) ? toolNames : [],
        createdBy: "launcher",
        createdAt: new Date().toISOString(),
        initialSourcePath: typeof workbenchMeta?.sourcePath === "string" && workbenchMeta.sourcePath ? workbenchMeta.sourcePath : undefined,
        initialKernel: workbenchMeta?.kernel === "python" ? "python" : "r",
        initialKernelId: typeof workbenchMeta?.kernelId === "string" && workbenchMeta.kernelId ? workbenchMeta.kernelId : undefined,
        initialKernelDisplayName: typeof workbenchMeta?.kernelDisplayName === "string" && workbenchMeta.kernelDisplayName ? workbenchMeta.kernelDisplayName : undefined,
      });
    }

    const result = await session.send(promptCommand);

    return NextResponse.json({ success: true, sessionId: realSessionId, data: result });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
