import { NextResponse } from "next/server";
import { mkdirSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { apiErrorResponse } from "@/lib/api-error";

// POST /api/default-cwd
// Creates ~/annovibe/workspace/<YYYYMMDD> if it doesn't exist and returns the path.
export async function POST() {
  try {
    const now = new Date();
    const date = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("");
    const dir = join(homedir(), "annovibe", "workspace", date);
    mkdirSync(dir, { recursive: true });
    return NextResponse.json({ cwd: dir });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/default-cwd" });
  }
}
