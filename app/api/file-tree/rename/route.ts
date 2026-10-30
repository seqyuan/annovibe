import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { getAllowedFileRoots, isFileEntryAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";
import { lstatEntry } from "@/lib/file-tree-entry-ops";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { oldPath: string; newPath: string };
    const { oldPath, newPath } = body;

    if (!oldPath || !newPath || typeof oldPath !== "string" || typeof newPath !== "string") {
      return NextResponse.json({ error: "Missing 'oldPath' or 'newPath' fields" }, { status: 400 });
    }

    const allowedRoots = await getAllowedFileRoots();
    // `rename(2)` follows intermediate components but never the last one, so
    // both paths are authorized as directory entries. Authorization comes
    // before any existence probe: a 403 must never leak whether a path exists.
    if (!isFileEntryAllowed(oldPath, allowedRoots) || !isFileEntryAllowed(newPath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    // `lstat`, not `exists`: a dangling link is a valid source.
    if (!lstatEntry(oldPath)) {
      return NextResponse.json({ error: "Source not found" }, { status: 404 });
    }

    // Any occupied destination entry — file, directory, link, dangling link —
    // is a conflict: `rename` would silently replace it.
    if (lstatEntry(newPath)) {
      return NextResponse.json({ error: "A file or folder with the new name already exists" }, { status: 409 });
    }

    try {
      // Raw string on purpose: no realpath/canonicalize. The entry the kernel
      // moves is exactly the one that was authorized above.
      fs.renameSync(oldPath, newPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EINVAL") {
        return NextResponse.json({ error: "Cannot move a folder into its own subfolder" }, { status: 400 });
      }
      if (code === "ENOENT") {
        return NextResponse.json({ error: "Target folder no longer exists" }, { status: 409 });
      }
      return apiErrorResponse(error, { context: "POST /api/file-tree/rename", status: 403 });
    }

    return NextResponse.json({ success: true, path: newPath });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/rename" });
  }
}
