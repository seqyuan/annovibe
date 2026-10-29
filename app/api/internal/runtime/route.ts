import { NextResponse } from "next/server";
import { getRuntimeStatus } from "@/lib/rpc-manager";
import { internalTokenFailureStatus } from "@/lib/api-auth";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const CURRENT_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";

export async function GET(req: Request) {
  const failure = internalTokenFailureStatus(req);
  if (failure) {
    return apiErrorResponse(new Error("Rejected internal runtime request"), {
      context: "GET /api/internal/runtime",
      status: failure,
    });
  }

  return NextResponse.json({
    runningVersion: CURRENT_VERSION,
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
    ...getRuntimeStatus(),
  });
}
