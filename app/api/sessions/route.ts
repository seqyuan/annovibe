import { NextRequest, NextResponse } from "next/server";
import { listAllSessions, listSessionsByCwds } from "@/lib/session-reader";
import { getRunningRpcSessionIds } from "@/lib/rpc-manager";

export async function GET(request: NextRequest) {
  try {
    const runningSessionIds = getRunningRpcSessionIds();
    const cwdsParam = request.nextUrl.searchParams.get("cwds");
    if (cwdsParam) {
      const cwds = cwdsParam.split(",").map((c) => decodeURIComponent(c.trim())).filter(Boolean);
      const sessions = cwds.length > 0 ? await listSessionsByCwds(cwds) : await listAllSessions();
      return NextResponse.json({ sessions, runningSessionIds });
    }
    const sessions = await listAllSessions();
    const cwd = request.nextUrl.searchParams.get("cwd");
    if (cwd) {
      return NextResponse.json({ sessions: sessions.filter((s) => s.cwd === decodeURIComponent(cwd)), runningSessionIds });
    }
    return NextResponse.json({ sessions, runningSessionIds });
  } catch (error) {
    return NextResponse.json(
      { error: String(error) },
      { status: 500 }
    );
  }
}
