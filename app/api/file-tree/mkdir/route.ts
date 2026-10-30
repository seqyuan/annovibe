import { NextRequest, NextResponse } from "next/server";
import { lstatSync } from "fs";
import { canonicalizeAuthorizedWritePath, getAllowedFileRoots, isNewFilePathAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";
import { mkdirNoFollow } from "@/lib/safe-write";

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

    try {
      const st = lstatSync(dirPath);
      if (st.isSymbolicLink()) {
        return NextResponse.json({ error: "Cannot create directory" }, { status: 403 });
      }
      if (st.isDirectory()) {
        return NextResponse.json({ error: "Directory already exists" }, { status: 409 });
      }
      return NextResponse.json({ error: "Cannot create directory" }, { status: 409 });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir", status: 403 });
      }
    }

    // Same reason as the write route: `mkdirNoFollow` walks every segment with
    // O_NOFOLLOW, so a symlinked project root must be canonicalized first.
    let canonicalDir: string;
    try {
      canonicalDir = canonicalizeAuthorizedWritePath(dirPath, allowedRoots);
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir", status: 403 });
    }

    try {
      mkdirNoFollow(canonicalDir, { recursive: true });
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir", status: 403 });
    }

    return NextResponse.json({ success: true, path: dirPath });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/mkdir" });
  }
}
