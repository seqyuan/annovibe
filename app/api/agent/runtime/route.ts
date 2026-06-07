import { NextResponse } from "next/server";
import { getRuntimeStatus } from "@/lib/rpc-manager";
import { getMemoryStatus } from "@/lib/memory-runtime";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const cwd = url.searchParams.get("cwd");
  return NextResponse.json({
    runningVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
    ...getRuntimeStatus(),
    memory: cwd ? getMemoryStatus(cwd) : null,
  });
}
