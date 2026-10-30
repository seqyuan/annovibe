import { NextRequest, NextResponse } from "next/server";
import { convertToPiModels, createDiscoveryBudget, discoveryAddressBlockReason, enrichModelsWithRemoteMetadata, fetchModelsFromBaseUrl, isSupportedBaseUrl, normalizeBaseUrl } from "@/lib/model-discovery";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      baseUrl?: unknown;
      apiKey?: unknown;
      provider?: unknown;
      enrich?: unknown;
    };

    const baseUrl = typeof body.baseUrl === "string" ? normalizeBaseUrl(body.baseUrl) : "";
    const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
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
