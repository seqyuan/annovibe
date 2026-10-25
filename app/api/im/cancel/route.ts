/**
 * POST /api/im/cancel — Cancel a running IM turn.
 */
import { NextRequest, NextResponse } from "next/server";
import { existsSync } from "fs";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { readProjectImSession } from "@/lib/im/config";
import { verifyGatewayToken } from "@/lib/im/gateway-auth";
import { resolveSessionPath } from "@/lib/session-reader";
import { errorDetail } from "@/lib/api-error-message";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!verifyGatewayToken(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json() as { cwd?: string; userId?: string };
  const cwd = (body.cwd ?? "").trim();
  const userId = (body.userId ?? "").trim();
  if (!cwd || !userId) {
    return NextResponse.json({ error: "Missing cwd or userId" }, { status: 400 });
  }
  if (!existsSync(cwd)) {
    return NextResponse.json({ error: `Directory does not exist: ${cwd}` }, { status: 400 });
  }

  const sessionInfo = readProjectImSession(cwd);
  if (!sessionInfo?.sessionId) {
    return NextResponse.json({ ok: false, cancelled: false, reply: "No active session" });
  }

  let session = getRpcSession(sessionInfo.sessionId);
  if (!session?.isAlive()) {
    const sessionFile = await resolveSessionPath(sessionInfo.sessionId);
    if (sessionFile) {
      session = (await startRpcSession(sessionInfo.sessionId, sessionFile, cwd, undefined, "im")).session;
    }
  }

  if (!session?.isAlive() || !session.isBusy()) {
    return NextResponse.json({ ok: false, cancelled: false, reply: "当前没有可取消的任务。", sessionId: sessionInfo.sessionId });
  }

  try {
    await session.send({ type: "abort" });
    return NextResponse.json({ ok: true, cancelled: true, reply: "已取消当前任务。", sessionId: session.sessionId });
  } catch (error) {
    return NextResponse.json({ ok: false, cancelled: false, reply: errorDetail(error) });
  }
}
