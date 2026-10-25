import { NextResponse } from "next/server";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { dirname, join } from "path";
import { homedir } from "os";
import { getCanonicalGlobalSoulPath, getGlobalSoulPath } from "@/lib/context-files";
import { apiErrorResponse } from "@/lib/api-error";

function getAgentDir(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR
    ?? join(homedir(), ".pi", "agent");
  return agentDir;
}

function getSoulPath(): string {
  return getGlobalSoulPath(getAgentDir());
}

// GET /api/soul — read global SOUL.md
export async function GET() {
  try {
    const path = getSoulPath();
    if (!existsSync(path)) {
      return NextResponse.json({ content: "", exists: false });
    }
    const content = readFileSync(path, "utf-8");
    return NextResponse.json({ content, exists: true, size: Buffer.byteLength(content, "utf-8") });
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/soul" });
  }
}

// PUT /api/soul — write global SOUL.md
export async function PUT(req: Request) {
  try {
    const body = await req.json() as { content?: string };
    if (typeof body.content !== "string") {
      return NextResponse.json({ error: "Missing 'content' field" }, { status: 400 });
    }
    const path = getCanonicalGlobalSoulPath(getAgentDir());
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body.content, "utf-8");
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/soul" });
  }
}
