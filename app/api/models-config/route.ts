import { NextResponse } from "next/server";
import { readFileSync, existsSync, mkdirSync } from "fs";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { invalidateModelsCache } from "@/lib/models-cache";
import { join, dirname } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

function getModelsPath(): string {
  return join(getAgentDir(), "models.json");
}

function readModelsJson(): Record<string, unknown> {
  const path = getModelsPath();
  if (!existsSync(path)) return { providers: {} };
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return { providers: {} };
  }
}

/**
 * Reject models without an id before they reach disk. An empty id makes the
 * provider entry unusable and is easy to create from the config editor.
 */
function sanitizeModelsConfig(data: Record<string, unknown>): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { providers: {} };
  const providers = data.providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) {
    return { ...data, providers: {} };
  }
  const cleaned = Object.fromEntries(Object.entries(providers as Record<string, unknown>).map(([id, provider]) => {
    if (!provider || typeof provider !== "object" || Array.isArray(provider)) return [id, provider];
    const models = (provider as Record<string, unknown>).models;
    if (!Array.isArray(models)) return [id, provider];
    return [id, {
      ...(provider as Record<string, unknown>),
      models: models.filter((model) => (
        !model || typeof model !== "object" || Array.isArray(model)
        || typeof (model as Record<string, unknown>).id !== "string"
        || ((model as Record<string, unknown>).id as string).trim().length > 0
      )),
    }];
  }));
  return { ...data, providers: cleaned };
}

function writeModelsJson(data: Record<string, unknown>): void {
  const path = getModelsPath();
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(path, JSON.stringify(sanitizeModelsConfig(data), null, 2));
}

export async function GET() {
  return NextResponse.json(readModelsJson());
}

export async function PUT(req: Request) {
  try {
    const body = await req.json() as Record<string, unknown>;
    writeModelsJson(body);
    invalidateModelsCache();
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/models-config" });
  }
}
