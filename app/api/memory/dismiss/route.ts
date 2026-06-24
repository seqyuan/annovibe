import { NextResponse } from "next/server";
import { dismissCandidate } from "@/lib/memory-runtime";

interface DismissBody {
  cwd?: string;
  memoryId?: string;
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as DismissBody;
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "Missing 'cwd' field" }, { status: 400 });
    }
    if (typeof body.memoryId !== "string" || !body.memoryId.trim()) {
      return NextResponse.json({ error: "Missing 'memoryId' field" }, { status: 400 });
    }

    await dismissCandidate(body.cwd, body.memoryId);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("not found") ? 404 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
