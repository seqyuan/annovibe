/**
 * POST /api/im/cancel — Cancel a running IM turn.
 */
import { NextRequest, NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { readProjectImSession } from "@/lib/im/config";
import { verifyGatewayToken } from "@/lib/im/gateway-auth";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!verifyGatewayToken(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json() as { cwd?: string };
  const cwd = (body.cwd ?? "").trim();
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }

  const sessionInfo = readProjectImSession(cwd);
  if (!sessionInfo?.sessionId) {
    return NextResponse.json({ ok: false, cancelled: false, reply: "No active session" });
  }

  const session = getRpcSession(sessionInfo.sessionId);
  if (!session?.isAlive() || !session.isBusy()) {
    return NextResponse.json({ ok: false, cancelled: false, reply: "No running turn to cancel" });
  }

  try {
    await session.send({ type: "abort" });
    return NextResponse.json({ ok: true, cancelled: true, reply: "已取消当前任务。" });
  } catch (error) {
    return NextResponse.json({ ok: false, cancelled: false, reply: error instanceof Error ? error.message : String(error) });
  }
}
