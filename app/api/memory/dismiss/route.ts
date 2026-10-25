import { NextResponse } from "next/server";
import { dismissCandidate } from "@/lib/memory-runtime";
import { errorDetail } from "@/lib/api-error-message";
import { apiErrorResponse } from "@/lib/api-error";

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
    const notFound = errorDetail(error).includes("not found");
    return apiErrorResponse(error, {
      context: "POST /api/memory/dismiss",
      status: notFound ? 404 : 500,
      expose: notFound,
    });
  }
}
