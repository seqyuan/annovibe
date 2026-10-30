import { NextRequest, NextResponse } from "next/server";
import { getAllowedFileRoots, isNewFilePathAllowed } from "@/lib/file-access";
import path from "path";
import { apiErrorResponse } from "@/lib/api-error";
import { mkdirNoFollow, writeFileNoFollow } from "@/lib/safe-write";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { path: string; content: string };
    const filePath = body.path;

    if (!filePath || typeof filePath !== "string") {
      return NextResponse.json({ error: "Missing 'path' field" }, { status: 400 });
    }

    const allowedRoots = await getAllowedFileRoots();
    if (!isNewFilePathAllowed(filePath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const dir = path.dirname(filePath);
    try {
      mkdirNoFollow(dir, { recursive: true });
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/write", status: 403 });
    }

    try {
      writeFileNoFollow(filePath, body.content ?? "");
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/write", status: 403 });
    }

    return NextResponse.json({ success: true, path: filePath });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/write" });
  }
}
