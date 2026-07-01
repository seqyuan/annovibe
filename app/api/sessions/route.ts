import { NextRequest, NextResponse } from "next/server";
import { listAllSessions, listSessionsByCwds } from "@/lib/session-reader";

export async function GET(request: NextRequest) {
  try {
    const cwdsParam = request.nextUrl.searchParams.get("cwds");
    if (cwdsParam) {
      const cwds = cwdsParam.split(",").map((c) => decodeURIComponent(c.trim())).filter(Boolean);
      const sessions = cwds.length > 0 ? await listSessionsByCwds(cwds) : await listAllSessions();
      return NextResponse.json({ sessions });
    }
    const sessions = await listAllSessions();
    const cwd = request.nextUrl.searchParams.get("cwd");
    if (cwd) {
      return NextResponse.json({ sessions: sessions.filter((s) => s.cwd === decodeURIComponent(cwd)) });
    }
    return NextResponse.json({ sessions });
  } catch (error) {
    return NextResponse.json(
      { error: String(error) },
      { status: 500 }
    );
  }
}
