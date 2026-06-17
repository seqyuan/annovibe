/**
 * GET /api/im/gateway-status — Check if gateway is running.
 */
import { NextResponse } from "next/server";
import { readGatewayState } from "@/lib/im/config";

export const dynamic = "force-dynamic";

export async function GET() {
  const state = readGatewayState();
  if (!state?.pid) {
    return NextResponse.json({ running: false });
  }
  return NextResponse.json({ running: true, startedAt: state.startedAt, pid: state.pid });
}
