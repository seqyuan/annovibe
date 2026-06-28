import { NextResponse } from "next/server";
import { resolveSessionPath } from "@/lib/session-reader";
import { parseWorkbenchKernelState } from "@/lib/workbench-kernel-state";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!id) return NextResponse.json({ error: "session id required" }, { status: 400 });

    const sessionPath = await resolveSessionPath(id);
    if (!sessionPath) return NextResponse.json({ error: "session not found" }, { status: 404 });

    const state = parseWorkbenchKernelState(sessionPath);
    if (!state) return NextResponse.json({ error: "no kernel state found" }, { status: 404 });

    return NextResponse.json(state);
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
