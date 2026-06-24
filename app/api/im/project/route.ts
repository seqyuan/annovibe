/**
 * GET/PATCH/DELETE /api/im/project — CRUD for project IM config.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  readProjectImConfig,
  writeProjectImConfig,
  deleteProjectImConfig,
  readProjectImSession,
  ensureImGatewayToken,
  type ProjectImConfig,
} from "@/lib/im/config";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cwd = request.nextUrl.searchParams.get("cwd");
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }

  const cwdDecoded = decodeURIComponent(cwd);
  const config = readProjectImConfig(cwdDecoded);
  const gatewayToken = ensureImGatewayToken();
  const session = readProjectImSession(cwdDecoded);

  if (!config) {
    return NextResponse.json({ enabled: false, channel: "wecom", botId: "", requireMentionInGroup: false, allowedUsers: [], pairingCode: "", sessionId: null, gatewayToken });
  }

  return NextResponse.json({ ...config, botSecret: undefined, hasSecret: !!config.botSecret, sessionId: session?.sessionId ?? null, gatewayToken });
}

export async function PATCH(request: NextRequest) {
  const body = await request.json() as { cwd?: string; config?: Partial<ProjectImConfig> & { regeneratePairingCode?: boolean } };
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

  const patch = { ...body.config };
  if ((patch as Record<string, unknown>).regeneratePairingCode) {
    delete (patch as Record<string, unknown>).regeneratePairingCode;
    patch.pairingCode = Math.floor(Math.random() * 1000000).toString().padStart(6, "0");
  }

  const updated: ProjectImConfig = { ...existing, ...patch };
  writeProjectImConfig(cwd, updated);

  const session = readProjectImSession(cwd);
  const gatewayToken = ensureImGatewayToken();
  return NextResponse.json({ ...updated, botSecret: undefined, hasSecret: !!updated.botSecret, sessionId: session?.sessionId ?? null, gatewayToken });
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
