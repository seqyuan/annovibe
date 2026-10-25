import { NextResponse } from "next/server";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { dirname, join } from "path";
import { homedir } from "os";
import { getCanonicalGlobalHarnessPath, getGlobalHarnessPath } from "@/lib/context-files";
import { apiErrorResponse } from "@/lib/api-error";

function getHarnessPath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR
    ?? join(homedir(), ".pi", "agent");
  return getGlobalHarnessPath(agentDir);
}

function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR
    ?? join(homedir(), ".pi", "agent");
}

// GET /api/harness — read global HARNESS.md
export async function GET() {
  try {
    const path = getHarnessPath();
    if (!existsSync(path)) {
      return NextResponse.json({ content: "", exists: false });
    }
    const content = readFileSync(path, "utf-8");
    return NextResponse.json({ content, exists: true, size: Buffer.byteLength(content, "utf-8") });
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/harness" });
  }
}

// PUT /api/harness — write global HARNESS.md
export async function PUT(req: Request) {
  try {
    const body = await req.json() as { content?: string };
    if (typeof body.content !== "string") {
      return NextResponse.json({ error: "Missing 'content' field" }, { status: 400 });
    }
    const path = getCanonicalGlobalHarnessPath(getAgentDir());
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body.content, "utf-8");
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/harness" });
  }
}
