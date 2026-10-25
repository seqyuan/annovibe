import { NextResponse } from "next/server";
import { enforcePlotKernelIdleTimeout, getPlotKernelStatus } from "@/lib/plot-kernel-status";
import { apiErrorResponse } from "@/lib/api-error";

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
    return apiErrorResponse(error, { context: "GET /api/plot-kernels/status", status: 500, expose: true });
  }
}
