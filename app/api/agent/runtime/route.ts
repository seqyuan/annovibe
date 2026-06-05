import { NextResponse } from "next/server";
import { getRuntimeStatus } from "@/lib/rpc-manager";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    runningVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
    ...getRuntimeStatus(),
  });
}
