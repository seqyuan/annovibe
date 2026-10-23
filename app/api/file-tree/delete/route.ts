import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";

export const dynamic = "force-dynamic";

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

    try {
      fs.rmSync(targetPath, { recursive: true, force: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return NextResponse.json({ error: message }, { status: 403 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
