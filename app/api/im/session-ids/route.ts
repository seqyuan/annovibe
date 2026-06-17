/**
 * GET /api/im/session-ids — Get session IDs for all IM-enabled projects.
 */
import { NextResponse } from "next/server";
import { listProjectImConfigs, readProjectImSession } from "@/lib/im/config";

export const dynamic = "force-dynamic";

export async function GET() {
  const configs = listProjectImConfigs();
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
