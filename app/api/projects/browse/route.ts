import { NextRequest, NextResponse } from "next/server";
import { readdir, access } from "fs/promises";
import { constants } from "fs";
import { homedir } from "os";
import path from "path";

async function getWindowsDrives(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const drives: string[] = [];
  for (let code = 65; code <= 90; code += 1) {
    const drive = `${String.fromCharCode(code)}:\\`;
    try {
      await access(drive, constants.R_OK);
      drives.push(drive);
    } catch {
      // drive not available
    }
  }
  return drives;
}

export async function GET(request: NextRequest) {
  const dir = request.nextUrl.searchParams.get("dir") || homedir();
  const resolvedDir = path.resolve(dir);

  try {
    await access(resolvedDir, constants.R_OK);
  } catch {
    return NextResponse.json({ error: "Directory does not exist or cannot be read" }, { status: 404 });
  }

  try {
    const entries = await readdir(resolvedDir, { withFileTypes: true });
    const directories = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => ({
        name: entry.name,
        path: path.join(resolvedDir, entry.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({
      current: resolvedDir,
      parent: path.dirname(resolvedDir) !== resolvedDir ? path.dirname(resolvedDir) : null,
      directories,
      drives: await getWindowsDrives(),
    });
  } catch {
    return NextResponse.json({ error: "Cannot read directory" }, { status: 500 });
  }
}
