/**
 * GET /api/im/gateway-status — Check if gateway is running (process alive check).
 */
import { NextResponse } from "next/server";
import { readGatewayState } from "@/lib/im/config";
import { evaluateImGatewayStatus } from "@/lib/im/gateway-status";

export const dynamic = "force-dynamic";

export async function GET() {
  const state = readGatewayState();
  const status = evaluateImGatewayStatus(state);
  return NextResponse.json({ gateway: status });
}
