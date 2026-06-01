import { NextResponse } from "next/server";
import { getRuntimeStatus } from "@/lib/rpc-manager";

export const dynamic = "force-dynamic";

const CURRENT_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";

function isAuthorized(req: Request): boolean {
  const token = process.env.ANNOVIBE_INTERNAL_TOKEN;
  if (!token) return false;
  return req.headers.get("x-annovibe-internal-token") === token;
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return NextResponse.json({
    runningVersion: CURRENT_VERSION,
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
    ...getRuntimeStatus(),
  });
}
