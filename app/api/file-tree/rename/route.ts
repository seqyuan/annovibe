import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { getAllowedFileRoots, isExistingFilePathAllowed, isNewFilePathAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { oldPath: string; newPath: string };
    const { oldPath, newPath } = body;

    if (!oldPath || !newPath || typeof oldPath !== "string" || typeof newPath !== "string") {
      return NextResponse.json({ error: "Missing 'oldPath' or 'newPath' fields" }, { status: 400 });
    }

    if (!fs.existsSync(oldPath)) {
      return NextResponse.json({ error: "Source not found" }, { status: 404 });
    }

    const allowedRoots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(oldPath, allowedRoots) || !isNewFilePathAllowed(newPath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    if (fs.existsSync(newPath)) {
      return NextResponse.json({ error: "A file or folder with the new name already exists" }, { status: 409 });
    }

    try {
      fs.renameSync(oldPath, newPath);
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/rename", status: 403 });
    }

    return NextResponse.json({ success: true, path: newPath });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/rename" });
  }
}
