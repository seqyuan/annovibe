import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { getAllowedFileRoots, isNewFilePathAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { path: string };
    const dirPath = body.path;

    if (!dirPath || typeof dirPath !== "string") {
      return NextResponse.json({ error: "Missing 'path' field" }, { status: 400 });
    }

    const allowedRoots = await getAllowedFileRoots();
    if (!isNewFilePathAllowed(dirPath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    if (fs.existsSync(dirPath)) {
      return NextResponse.json({ error: "Directory already exists" }, { status: 409 });
    }

    try {
      fs.mkdirSync(dirPath, { recursive: true });
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir", status: 403 });
    }

    return NextResponse.json({ success: true, path: dirPath });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir" });
  }
}
