import { NextRequest, NextResponse } from "next/server";
import { execFile } from "child_process";
import { promisify } from "util";
import { apiErrorResponse } from "@/lib/api-error";
import { getAllowedFileRoots, isFileEntryAllowed } from "@/lib/file-access";
import { lstatEntry } from "@/lib/file-tree-entry-ops";
import { buildRevealInvocation } from "@/lib/reveal-command";

export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { path: string };
    const targetPath = body.path;

    if (!targetPath || typeof targetPath !== "string") {
      return NextResponse.json({ error: "Missing 'path' field" }, { status: 400 });
    }

    // Authorization first (same rule as `/api/file-tree/rename`): a 403 must not
    // tell the caller whether the path exists.
    const allowedRoots = await getAllowedFileRoots();
    if (!isFileEntryAllowed(targetPath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const entry = lstatEntry(targetPath);
    if (!entry) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // `lstat` never reports a symlink as a directory, so a link to a directory
    // reveals the link itself instead of following it out of the roots.
    const isDir = entry.isDirectory();
    const { command, args } = buildRevealInvocation(process.platform, targetPath, isDir);
    await execFileAsync(command, args);

    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/reveal" });
  }
}
