import { NextResponse } from "next/server";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";

function getHarnessPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR
    ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "harness.md");
}

// GET /api/harness — read global harness.md
export async function GET() {
  try {
    const path = getHarnessPath();
    if (!existsSync(path)) {
      return NextResponse.json({ content: "", exists: false });
    }
    const content = readFileSync(path, "utf-8");
    return NextResponse.json({ content, exists: true, size: Buffer.byteLength(content, "utf-8") });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// PUT /api/harness — write global harness.md
export async function PUT(req: Request) {
  try {
    const body = await req.json() as { content?: string };
    if (typeof body.content !== "string") {
      return NextResponse.json({ error: "Missing 'content' field" }, { status: 400 });
    }
    const path = getHarnessPath();
    writeFileSync(path, body.content, "utf-8");
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
