import { NextResponse } from "next/server";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { getGlobalSoulPath } from "@/lib/context-files";

function getAgentDir(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR
    ?? join(homedir(), ".pi", "agent");
  return agentDir;
}

function getSoulPath(): string {
  return getGlobalSoulPath(getAgentDir());
}

// GET /api/soul — read global soul.md
export async function GET() {
  try {
    const path = getSoulPath();
    if (!existsSync(path)) {
      return NextResponse.json({ content: "", exists: false });
    }
    const content = readFileSync(path, "utf-8");
    return NextResponse.json({ content, exists: true, size: Buffer.byteLength(content, "utf-8") });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// PUT /api/soul — write global soul.md
export async function PUT(req: Request) {
  try {
    const body = await req.json() as { content?: string };
    if (typeof body.content !== "string") {
      return NextResponse.json({ error: "Missing 'content' field" }, { status: 400 });
    }
    const path = getSoulPath();
    writeFileSync(path, body.content, "utf-8");
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
