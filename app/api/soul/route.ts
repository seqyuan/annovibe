import { NextResponse } from "next/server";
import { mkdirSync, readFileSync, existsSync } from "fs";
import { dirname, join } from "path";
import { homedir } from "os";
import { getCanonicalGlobalSoulPath, getGlobalSoulPath } from "@/lib/context-files";
import { apiErrorResponse } from "@/lib/api-error";
import { DANGLING_LINK_MESSAGE, isDanglingLinkWriteError, writeFileAtomicResolvingLinksSync } from "@/lib/atomic-file";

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
    // 人设文件是用户唯一的一份，`writeFileSync` 先截断再写：进程死在中途就变成空文件。
    // 写穿符号链接（`SOUL.md -> dotfiles/...`）而不是把链接换掉。
    try {
      writeFileAtomicResolvingLinksSync(path, body.content);
    } catch (writeError) {
      // 失效符号链接是用户能修的状态：409 + 可操作文案，而不是 500。
      if (isDanglingLinkWriteError(writeError)) {
        return NextResponse.json({ error: DANGLING_LINK_MESSAGE, code: "DANGLING_LINK" }, { status: 409 });
      }
      throw writeError;
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/soul" });
  }
}
