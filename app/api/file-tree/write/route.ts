import { NextRequest, NextResponse } from "next/server";
import { canonicalizeAuthorizedWritePath, getAllowedFileRoots, isNewFilePathAllowed } from "@/lib/file-access";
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

    // Authorization keeps its existing contract (`{ error: "Access denied" }`),
    // then the canonical path is what actually gets created. `mkdirNoFollow`
    // refuses every symlinked segment, so writing through a symlinked project
    // root would fail with ELOOP without this step.
    let canonicalFile: string;
    try {
      canonicalFile = canonicalizeAuthorizedWritePath(filePath, allowedRoots);
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/write", status: 403 });
    }

    try {
      mkdirNoFollow(path.dirname(canonicalFile), { recursive: true });
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/write", status: 403 });
    }

    try {
      writeFileNoFollow(canonicalFile, body.content ?? "");
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/write", status: 403 });
    }

    return NextResponse.json({ success: true, path: filePath });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/write" });
  }
}
