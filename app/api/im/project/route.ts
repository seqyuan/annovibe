/**
 * GET/PATCH/DELETE /api/im/project — CRUD for project IM config.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  readProjectImConfig,
  writeProjectImConfig,
  deleteProjectImConfig,
  readProjectImSession,
  type ProjectImConfig,
} from "@/lib/im/config";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cwd = request.nextUrl.searchParams.get("cwd");
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }

  const config = readProjectImConfig(decodeURIComponent(cwd));
  if (!config) {
    return NextResponse.json({ enabled: false, channel: "wecom", botId: "", requireMentionInGroup: false, allowedUsers: [], pairingCode: "" });
  }

  return NextResponse.json({ ...config, botSecret: undefined, hasSecret: !!config.botSecret });
}

export async function PATCH(request: NextRequest) {
  const body = await request.json() as { cwd?: string; config?: Partial<ProjectImConfig> };
  const cwd = body.cwd?.trim();
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }

  const existing = readProjectImConfig(cwd) ?? {
    enabled: false,
    channel: "wecom" as const,
    botId: "",
    requireMentionInGroup: false,
    allowedUsers: [],
    pairingCode: "",
  };

  const updated: ProjectImConfig = { ...existing, ...body.config };
  writeProjectImConfig(cwd, updated);

  const session = readProjectImSession(cwd);
  return NextResponse.json({ ...updated, botSecret: undefined, hasSecret: !!updated.botSecret, sessionId: session?.sessionId ?? null });
}

export async function DELETE(request: NextRequest) {
  const body = await request.json() as { cwd?: string };
  const cwd = body.cwd?.trim();
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }

  deleteProjectImConfig(cwd);
  return NextResponse.json({ ok: true });
}
