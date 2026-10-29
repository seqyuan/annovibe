import { NextResponse } from "next/server";
import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { generateSessionTitle } from "@/lib/session-title";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { invalidateCachedSessionContext, resolveSessionPath } from "@/lib/session-reader";
import { bumpSessionIndexBySessionId } from "@/lib/session-index-watch";
import { errorDetail } from "@/lib/api-error-message";
import { apiErrorResponse } from "@/lib/api-error";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const existing = getRpcSession(id);
    const { session } = existing?.isAlive()
      ? { session: existing }
      : await startRpcSession(id, filePath, SessionManager.open(filePath).getCwd() ?? "");

    const result = await generateSessionTitle(session.inner as unknown as AgentSession);

    if (!session.isAlive()) {
      return NextResponse.json(
        { error: "The session was closed while its title was being generated. Please try again." },
        { status: 409 },
      );
    }

    (session.inner as unknown as AgentSession).setSessionName(result.title);
    invalidateCachedSessionContext(id);
    await bumpSessionIndexBySessionId(id);
    return NextResponse.json({ title: result.title, usage: result.usage ?? null });
  } catch (error) {
    const closed = /session (was )?closed/i.test(errorDetail(error));
    return apiErrorResponse(error, {
      context: "POST /api/sessions/[id]/auto-name",
      status: closed ? 409 : 500,
      expose: closed,
    });
  }
}
