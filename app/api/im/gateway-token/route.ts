/**
 * GET /api/im/gateway-token — Get the gateway auth token.
 */
import { NextResponse } from "next/server";
import { readGatewayState } from "@/lib/im/config";

export const dynamic = "force-dynamic";

export async function GET() {
  const state = readGatewayState();
  return NextResponse.json({ token: state?.token ?? "" });
}
