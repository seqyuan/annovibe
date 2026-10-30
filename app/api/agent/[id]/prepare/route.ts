import { NextResponse } from "next/server";
import { resolveSessionPath } from "@/lib/session-reader";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { statSync } from "fs";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// POST /api/agent/[id]/prepare — warm up an AgentSession before SSE or prompt.
// Called by the client before connectEvents() so the SSE route doesn't block
// on startRpcSession() and trigger the 10s–30s timeout.
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    // Fast path: already alive
    const existing = getRpcSession(id);
    if (existing?.isAlive()) {
      return NextResponse.json({ ok: true, sessionId: id });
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

    const { realSessionId } = await startRpcSession(id, filePath, cwd);
    return NextResponse.json({ ok: true, sessionId: realSessionId });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/agent/[id]/prepare" });
  }
}
