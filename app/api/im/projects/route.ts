/**
 * GET /api/im/projects — List all project IM configs with secrets for gateway startup.
 * Authenticated with gateway token — returns botSecret for each enabled project.
 */
import { NextRequest, NextResponse } from "next/server";
import { listEnabledImGatewayProjects } from "@/lib/im/config";
import { verifyGatewayToken } from "@/lib/im/gateway-auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!verifyGatewayToken(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const projects = listEnabledImGatewayProjects();
  return NextResponse.json({ projects });
}
