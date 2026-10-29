import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { getAllowedFileRoots, isNewFilePathAllowed } from "@/lib/file-access";
import path from "path";
import { apiErrorResponse } from "@/lib/api-error";
import { writeFileNoFollow } from "@/lib/safe-write";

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

    // Ensure parent directory exists
    const dir = path.dirname(filePath);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // Directory may already exist or be inaccessible
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        return NextResponse.json({ error: "Cannot create parent directory" }, { status: 403 });
      }
    }

    // Write the file (creates if not exists, overwrites if exists)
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
