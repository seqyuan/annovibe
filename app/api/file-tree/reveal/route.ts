import { NextRequest, NextResponse } from "next/server";
import { exec } from "child_process";
import fs from "fs";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import path from "path";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

function revealPlatform(targetPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const platform = process.platform;
    let command: string;

    if (platform === "darwin") {
      const isDir = fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory();
      command = isDir
        ? `open "${targetPath}"`
        : `open -R "${targetPath}"`;
    } else if (platform === "win32") {
      command = `explorer /select,"${targetPath}"`;
    } else {
      // Linux: reveal containing directory
      const stat = fs.existsSync(targetPath) ? fs.statSync(targetPath) : null;
      const dir = stat?.isDirectory() ? targetPath : path.dirname(targetPath);
      command = `xdg-open "${dir}"`;
    }

    exec(command, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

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

    await revealPlatform(targetPath);

    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/file-tree/reveal" });
  }
}
