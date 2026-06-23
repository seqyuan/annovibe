/**
 * GET /api/im/gateway-token — Get the gateway auth token.
 */
import { NextRequest, NextResponse } from "next/server";
import { readGatewayState } from "@/lib/im/config";
import { isLocalHostRequest } from "@/lib/im/gateway-auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!isLocalHostRequest(request)) {
    return NextResponse.json({ error: "Gateway token sync is localhost-only" }, { status: 403 });
  }

  const state = readGatewayState();
  return NextResponse.json({ token: state?.token ?? "" });
}
