import { NextRequest, NextResponse } from "next/server";
import { resolveSessionPath } from "@/lib/session-reader";
import { parseWorkbenchKernelState } from "@/lib/workbench-kernel-state";
import { buildWorkbenchArtifactRecords } from "@/lib/workbench-artifacts";
import { buildWorkbenchReview } from "@/lib/workbench-review";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const targetPath = req.nextUrl.searchParams.get("path");
    if (!id) return NextResponse.json({ error: "session id required" }, { status: 400 });
    if (!targetPath) return NextResponse.json({ error: "path is required" }, { status: 400 });

    const sessionPath = await resolveSessionPath(id);
    if (!sessionPath) return NextResponse.json({ error: "session not found" }, { status: 404 });

    const state = parseWorkbenchKernelState(sessionPath);
    if (!state) return NextResponse.json({ artifact: null, reviewIssues: [] });

    const artifacts = buildWorkbenchArtifactRecords(id, state.cells);
    const artifact = artifacts.find((item) => item.path === targetPath) ?? null;
    const review = buildWorkbenchReview(state, artifacts);
    return NextResponse.json({
      artifact,
      reviewIssues: artifact ? review.issues.filter((issue) => issue.artifactId === artifact.id) : [],
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
