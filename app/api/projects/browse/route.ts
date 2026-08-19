import { NextRequest, NextResponse } from "next/server";
import { readdir, access, mkdir } from "fs/promises";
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

interface Crumb {
  name: string;
  path: string;
}

/** Ancestor chain from the filesystem root to `dir`, e.g. `/a/b` → `[/, /a, /a/b]`. */
function buildCrumbs(dir: string): Crumb[] {
  const isWindows = /^[A-Za-z]:[\\/]/.test(dir);
  if (isWindows) {
    const drive = dir.slice(0, 2) + "\\";
    const parts = dir.slice(2).split(/[\\/]/).filter(Boolean);
    const crumbs: Crumb[] = [{ name: drive, path: drive }];
    let acc = drive;
    for (const part of parts) {
      acc = acc.endsWith("\\") ? acc + part : `${acc}\\${part}`;
      crumbs.push({ name: part, path: acc });
    }
    return crumbs;
  }
  if (dir === "/") return [{ name: "/", path: "/" }];
  const parts = dir.split("/").filter(Boolean);
  const crumbs: Crumb[] = [{ name: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ name: part, path: acc });
  }
  return crumbs;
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
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({
        name: entry.name,
        path: path.join(resolvedDir, entry.name),
        hidden: entry.name.startsWith("."),
      }))
      .sort((a, b) => {
        if (a.hidden !== b.hidden) return a.hidden ? 1 : -1;
        return a.name.localeCompare(b.name);
      });

    return NextResponse.json({
      current: resolvedDir,
      parent: path.dirname(resolvedDir) !== resolvedDir ? path.dirname(resolvedDir) : null,
      directories,
      crumbs: buildCrumbs(resolvedDir),
      home: homedir(),
      drives: await getWindowsDrives(),
    });
  } catch {
    return NextResponse.json({ error: "Cannot read directory" }, { status: 500 });
  }
}

/** Create a subdirectory inside an existing parent (the picker's "New folder"). */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { dir?: unknown; name?: unknown };
    if (typeof body.dir !== "string" || typeof body.name !== "string" || !body.name.trim()) {
      return NextResponse.json({ error: "dir and name are required" }, { status: 400 });
    }
    const parentDir = path.resolve(body.dir);
    // Only a single path segment is accepted — no nested traversal.
    if (body.name.includes("/") || body.name.includes("\\") || body.name === "." || body.name === "..") {
      return NextResponse.json({ error: "Invalid folder name" }, { status: 400 });
    }
    try {
      await access(parentDir, constants.R_OK);
    } catch {
      return NextResponse.json({ error: "Directory does not exist or cannot be read" }, { status: 404 });
    }
    const createdPath = path.join(parentDir, body.name);
    try {
      await mkdir(createdPath, { recursive: false });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") {
        return NextResponse.json({ error: "Folder already exists" }, { status: 409 });
      }
      throw err;
    }
    return NextResponse.json({ ok: true, path: createdPath });
  } catch {
    return NextResponse.json({ error: "Cannot create directory" }, { status: 500 });
  }
}
