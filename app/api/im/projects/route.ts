/**
 * GET /api/im/projects — List all project IM configs (for gateway startup).
 */
import { NextRequest, NextResponse } from "next/server";
import { listProjectImConfigs } from "@/lib/im/config";
import { verifyGatewayToken } from "@/lib/im/gateway-auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!verifyGatewayToken(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const configs = await listProjectImConfigs();
  return NextResponse.json({ projects: configs });
}
