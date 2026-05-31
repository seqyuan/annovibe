import { NextResponse } from "next/server";
import { stopPlotKernel, type PlotKernelLanguage } from "@/lib/plot-kernel-status";

export const dynamic = "force-dynamic";

function isLanguage(value: unknown): value is PlotKernelLanguage {
  return value === "python" || value === "r";
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as { sessionId?: unknown; language?: unknown };
    if (typeof body.sessionId !== "string" || !body.sessionId.trim()) {
      return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
    }
    if (body.language !== undefined && !isLanguage(body.language)) {
      return NextResponse.json({ error: "language must be python or r" }, { status: 400 });
    }
    await stopPlotKernel({
      sessionId: body.sessionId.trim(),
      ...(body.language ? { language: body.language } : {}),
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}
