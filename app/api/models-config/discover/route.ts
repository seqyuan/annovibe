import { NextRequest, NextResponse } from "next/server";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { convertToPiModels, createDiscoveryBudget, discoveryAddressBlockReason, enrichModelsWithRemoteMetadata, fetchModelsFromBaseUrl, isSupportedBaseUrl, normalizeBaseUrl } from "@/lib/model-discovery";
import { apiErrorResponse } from "@/lib/api-error";
import { storedProviderSecrets } from "@/lib/models-config-secrets";

export const dynamic = "force-dynamic";

/**
 * 读真实的 `~/.pi/agent/models.json`（与 `app/api/models-config/route.ts` 的
 * `readModelsJson()` 同源；读不出来一律按空配置处理 —— discover 只需尽力而为）。
 */
function readModelsJsonFile(): Record<string, unknown> {
  try {
    const path = join(getAgentDir(), "models.json");
    if (!existsSync(path)) return { providers: {} };
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return { providers: {} };
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      baseUrl?: unknown;
      apiKey?: unknown;
      provider?: unknown;
      enrich?: unknown;
    };

    const baseUrl = typeof body.baseUrl === "string" ? normalizeBaseUrl(body.baseUrl) : "";
    const requestedKey = typeof body.apiKey === "string" ? body.apiKey : "";
    const provider = typeof body.provider === "string" ? body.provider.trim() : "";
    if (!baseUrl) {
      return NextResponse.json({ ok: false, error: "Base URL is required" }, { status: 400 });
    }
    // Loopback/private hosts stay allowed (local Ollama/LM Studio); only the
    // scheme is restricted to http/https.
    if (!isSupportedBaseUrl(baseUrl)) {
      return NextResponse.json({ ok: false, error: "Base URL must be an http:// or https:// URL" }, { status: 400 });
    }
    // Literal link-local / cloud-metadata addresses are refused; hostnames are not resolved.
    const blockedAddress = discoveryAddressBlockReason(baseUrl);
    if (blockedAddress) {
      return NextResponse.json({ ok: false, error: `Endpoint address is not allowed: ${blockedAddress}` }, { status: 400 });
    }

    const budget = createDiscoveryBudget();
    // 输入框里的 key 为空时，服务端按 provider 名从**真实** models.json 读回（编辑器手里那份是
    // `GET /api/models-config` 脱敏过的）。否则只要这个 provider 的凭据只写在 models.json 里，
    // 重新「探测模型」就会 401。读回的值只用于本次探测，绝不写进响应。
    // 注：`headers` 里的凭据暂时无法送出 —— `fetchModelsFromBaseUrl()` 只接受 apiKey
    // （`lib/model-discovery.ts`，不在本次修复的所有权内）。
    const apiKey = requestedKey.trim()
      ? requestedKey
      : (provider ? storedProviderSecrets(readModelsJsonFile(), provider).apiKey ?? "" : "");
    const fetched = await fetchModelsFromBaseUrl(baseUrl, apiKey, budget);
    const enriched = body.enrich === false
      ? fetched.models
      : await enrichModelsWithRemoteMetadata(baseUrl, apiKey, fetched.models, budget);
    const piModels = convertToPiModels(enriched, false, provider || undefined);

    return NextResponse.json({
      ok: true,
      endpoint: fetched.endpoint,
      baseUrl,
      models: enriched,
      piModels,
    });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/models-config/discover", status: 500 });
  }
}
