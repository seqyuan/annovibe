import { NextResponse } from "next/server";
import { stopPlotKernel, stopPlotKernelByPid, type PlotKernelLanguage } from "@/lib/plot-kernel-status";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

function isLanguage(value: unknown): value is PlotKernelLanguage {
  return value === "python" || value === "r";
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as { sessionId?: unknown; language?: unknown; pid?: unknown; cwd?: unknown };
    if (body.language !== undefined && !isLanguage(body.language)) {
      return NextResponse.json({ error: "language must be python or r" }, { status: 400 });
    }
    if (body.pid !== undefined) {
      const pid = typeof body.pid === "number" ? body.pid : Number(body.pid);
      if (!Number.isInteger(pid) || pid <= 0) {
        return NextResponse.json({ error: "pid must be a positive integer" }, { status: 400 });
      }
      await stopPlotKernelByPid({
        pid,
        ...(typeof body.cwd === "string" && body.cwd.trim() ? { cwd: body.cwd.trim() } : {}),
        ...(typeof body.sessionId === "string" && body.sessionId.trim() ? { sessionId: body.sessionId.trim() } : {}),
        ...(body.language ? { language: body.language } : {}),
      });
      return NextResponse.json({ success: true });
    }
    if (typeof body.sessionId !== "string" || !body.sessionId.trim()) {
      return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
    }
    await stopPlotKernel({
      sessionId: body.sessionId.trim(),
      ...(body.language ? { language: body.language } : {}),
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/plot-kernels/stop", status: 409, expose: true });
  }
}
