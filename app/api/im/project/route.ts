/**
 * GET/PATCH/DELETE /api/im/project — CRUD for project IM config.
 * botSecret is stored separately in ~/.pi/agent/im-secrets/<sha1>.json
 */
import { NextRequest, NextResponse } from "next/server";
import { statSync } from "fs";
import { canonicalizeCwd } from "@/lib/session-paths";
import {
  readProjectImConfig,
  writeProjectImConfig,
  writeProjectImSecrets,
  readProjectImSecrets,
  deleteProjectImConfig,
  readProjectImSession,
  ensureImGatewayToken,
  type ProjectImConfig,
} from "@/lib/im/config";
import { upsertProject } from "@/lib/projects";
import { assertProjectWriteAllowed, ProjectAccessDeniedError } from "@/lib/file-access";
import { getProjectImConfigPath } from "@/lib/im/paths";
import { publicGatewayTokenView } from "@/lib/im/gateway-public";

function denied(error: unknown): NextResponse | null {
  if (error instanceof ProjectAccessDeniedError) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  return null;
}

function withGatewayView<T extends Record<string, unknown>>(body: T) {
  return { ...body, ...publicGatewayTokenView(ensureImGatewayToken()) };
}

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cwd = request.nextUrl.searchParams.get("cwd");
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }

  // `searchParams.get()` already percent-decodes; decoding again corrupts a
  // cwd containing `%` and can throw URIError.
  const cwdDecoded = cwd;
  try {
    await assertProjectWriteAllowed(cwdDecoded);
  } catch (error) {
    const response = denied(error);
    if (response) return response;
    throw error;
  }
  const config = readProjectImConfig(cwdDecoded);
  const secrets = readProjectImSecrets(cwdDecoded);
  const session = readProjectImSession(cwdDecoded);

  if (!config) {
    return NextResponse.json(withGatewayView({
      enabled: false,
      channel: "wecom",
      botId: "",
      requireMentionInGroup: false,
      allowedUsers: [],
      pairingCode: "",
      sessionId: null,
    }));
  }

  return NextResponse.json(withGatewayView({
    ...config,
    hasSecret: Boolean(secrets?.botSecret?.trim()),
    sessionId: session?.sessionId ?? null,
  }));
}

export async function PATCH(request: NextRequest) {
  const body = await request.json() as {
    cwd?: string;
    config?: Partial<ProjectImConfig> & { regeneratePairingCode?: boolean; botSecret?: string };
  };
  const rawCwd = body.cwd?.trim();
  if (!rawCwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }
  // Canonicalise first: the same directory must map to the key used by
  // `/api/sessions?cwd=` (lib/session-paths), otherwise the IM config is
  // orphaned for paths like `/tmp/p/../p`.
  const cwd = canonicalizeCwd(rawCwd);

  // `upsertProject` assumes an existing directory. Without this check a client
  // could persist IM config/secrets for a missing path.
  try {
    if (!statSync(cwd).isDirectory()) throw new Error("not a directory");
  } catch {
    return NextResponse.json({ error: "cwd must be an existing directory" }, { status: 400 });
  }

  try {
    await assertProjectWriteAllowed(cwd, [getProjectImConfigPath(cwd)]);
  } catch (error) {
    const response = denied(error);
    if (response) return response;
    throw error;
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
  const botSecretPatch = typeof patch.botSecret === "string" ? patch.botSecret.trim() : "";
  delete patch.botSecret;

  if ((patch as Record<string, unknown>).regeneratePairingCode) {
    delete (patch as Record<string, unknown>).regeneratePairingCode;
    patch.pairingCode = Math.floor(Math.random() * 1000000).toString().padStart(6, "0");
  }

  const updated = writeProjectImConfig(cwd, { ...existing, ...patch });

  // Register project when enabling IM
  if (updated.enabled) {
    upsertProject(cwd);
  }

  // Store secret separately if provided (non-empty)
  if (botSecretPatch) {
    writeProjectImSecrets(cwd, botSecretPatch);
  }

  const secrets = readProjectImSecrets(cwd);
  const session = readProjectImSession(cwd);
  return NextResponse.json(withGatewayView({
    ...updated,
    hasSecret: Boolean(secrets?.botSecret?.trim()),
    sessionId: session?.sessionId ?? null,
  }));
}

export async function DELETE(request: NextRequest) {
  const body = await request.json() as { cwd?: string };
  const cwd = body.cwd?.trim();
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd" }, { status: 400 });
  }

  try {
    await assertProjectWriteAllowed(cwd);
  } catch (error) {
    const response = denied(error);
    if (response) return response;
    throw error;
  }

  deleteProjectImConfig(cwd);
  return NextResponse.json({ ok: true });
}
