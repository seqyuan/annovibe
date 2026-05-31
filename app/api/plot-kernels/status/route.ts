import { NextResponse } from "next/server";
import { enforcePlotKernelIdleTimeout, getPlotKernelStatus } from "@/lib/plot-kernel-status";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await enforcePlotKernelIdleTimeout();
    const { searchParams } = new URL(req.url);
    const cwd = searchParams.get("cwd");
    const sessionId = searchParams.get("sessionId");
    const status = await getPlotKernelStatus({ cwd, sessionId });
    return NextResponse.json(status);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
