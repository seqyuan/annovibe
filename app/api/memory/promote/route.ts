import { NextResponse } from "next/server";
import { promoteMemoryRecord } from "@/lib/memory-runtime";
import { errorDetail } from "@/lib/api-error-message";
import { apiErrorResponse } from "@/lib/api-error";
import { assertProjectWriteAllowed, ProjectAccessDeniedError } from "@/lib/file-access";
import { getProjectMemoryPath } from "@/lib/context-files";

interface PromoteBody {
  cwd?: string;
  memoryId?: string;
  target?: "memory";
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
    if (body.target !== "memory") {
      return NextResponse.json({ error: "Invalid 'target' field" }, { status: 400 });
    }

    await assertProjectWriteAllowed(body.cwd, [getProjectMemoryPath(body.cwd)]);
    const result = await promoteMemoryRecord(body.cwd, body.memoryId, body.target);
    return NextResponse.json({ success: true, result });
  } catch (error) {
    if (error instanceof ProjectAccessDeniedError) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    const notFound = errorDetail(error).includes("not found");
    return apiErrorResponse(error, {
      context: "POST /api/memory/promote",
      status: notFound ? 404 : 500,
      expose: notFound,
    });
  }
}
