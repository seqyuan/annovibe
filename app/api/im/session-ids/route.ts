/**
 * GET/DELETE /api/im/session-ids — Get or reset session IDs for IM-enabled projects.
 */
import { NextRequest, NextResponse } from "next/server";
import { listProjectImConfigs, readProjectImSession } from "@/lib/im/config";
import { resetProjectImSession } from "@/lib/im/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const configs = await listProjectImConfigs();
  const sessions = configs.map((config) => {
    const session = readProjectImSession(config.cwd);
    return {
      cwd: config.cwd,
      projectKey: config.projectKey,
      sessionId: session?.sessionId ?? null,
    };
  });
  return NextResponse.json({ sessions });
}

export async function DELETE(req: NextRequest) {
  const cwd = req.nextUrl.searchParams.get("cwd")?.trim();
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }

  const result = await resetProjectImSession(cwd);
  return NextResponse.json({
    ok: true,
    cleared: result.cleared,
    previousSessionId: result.previousSessionId,
  });
}
