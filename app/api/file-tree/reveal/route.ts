import { NextRequest, NextResponse } from "next/server";
import { execFile } from "child_process";
import fs from "fs";
import { promisify } from "util";
import { apiErrorResponse } from "@/lib/api-error";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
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

    if (!fs.existsSync(targetPath)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const allowedRoots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(targetPath, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const isDir = fs.statSync(targetPath).isDirectory();
    const { command, args } = buildRevealInvocation(process.platform, targetPath, isDir);
    await execFileAsync(command, args);

    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/reveal" });
  }
}
