import { NextResponse } from "next/server";
import { createKernelLiteCore } from "@seqyuan/kernel-lite-core";
import { resolveReplayToken } from "@/lib/replay-token-store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json() as {
      replayToken?: string;
      format?: string;
      dpi?: number;
      width?: number;
      height?: number;
    };

    const { replayToken, format, dpi, width, height } = body;
    if (!replayToken) return NextResponse.json({ error: "replayToken required" }, { status: 400 });

    const entry = resolveReplayToken(replayToken);
    if (!entry) return NextResponse.json({ error: "Save session expired. Re-render the plot." }, { status: 410 });

    const core = await createKernelLiteCore();
    if (!core.save) return NextResponse.json({ error: "kernel-lite-core does not support save" }, { status: 501 });

    const result = await core.save({
      scriptPath: entry.scriptPath,
      outputDir: entry.outputDir,
      language: entry.language,
      format: (format === "png" || format === "svg") ? format : "pdf",
      dpi: typeof dpi === "number" && Number.isFinite(dpi) && dpi >= 72 && dpi <= 1200 ? dpi : 300,
      width: typeof width === "number" && Number.isFinite(width) && width >= 100 ? width : 800,
      height: typeof height === "number" && Number.isFinite(height) && height >= 100 ? height : 600,
    });

    return NextResponse.json({
      ok: true,
      savedPath: result.savedPath,
      artifacts: result.artifacts,
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
