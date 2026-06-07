import { NextResponse } from "next/server";
import { promoteMemoryRecord } from "@/lib/memory-runtime";

interface PromoteBody {
  cwd?: string;
  memoryId?: string;
  target?: "memory" | "context";
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as PromoteBody;
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "Missing 'cwd' field" }, { status: 400 });
    }
    if (typeof body.memoryId !== "string" || !body.memoryId.trim()) {
      return NextResponse.json({ error: "Missing 'memoryId' field" }, { status: 400 });
    }
    if (body.target !== "memory" && body.target !== "context") {
      return NextResponse.json({ error: "Invalid 'target' field" }, { status: 400 });
    }

    const result = await promoteMemoryRecord(body.cwd, body.memoryId, body.target);
    return NextResponse.json({ success: true, result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("not found") ? 404 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
