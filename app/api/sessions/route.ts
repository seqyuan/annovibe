import { NextRequest, NextResponse } from "next/server";
import { listAllSessions } from "@/lib/session-reader";

export async function GET(request: NextRequest) {
  try {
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
