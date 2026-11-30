import { NextRequest, NextResponse } from "next/server";
import { getAllowedFileRoots, isFileEntryAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";
import { lstatEntry, removeEntry } from "@/lib/file-tree-entry-ops";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { path: string };
    const targetPath = body.path;

    if (!targetPath || typeof targetPath !== "string") {
      return NextResponse.json({ error: "Missing 'path' field" }, { status: 400 });
    }

    // Authorization **before** any existence probe: a 403 must never leak whether a
    // path exists (the rule `/api/file-tree/rename` already follows). `isFileEntryAllowed()`
    // answers for a missing path too — its parent is what has to be inside the roots —
    // so a nonexistent path *outside* the roots is 403, not 404.
    const allowedRoots = await getAllowedFileRoots();
    if (!isFileEntryAllowed(targetPath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    // `lstat` (not an existence probe): a dangling link must still be
    // deletable, and the entry itself (never its target) is what gets removed.
    if (!lstatEntry(targetPath)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    try {
      removeEntry(targetPath);
    } catch (error) {
      return apiErrorResponse(error, { context: "POST /api/file-tree/delete", status: 403 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/delete" });
  }
}
