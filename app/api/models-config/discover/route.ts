import { NextRequest, NextResponse } from "next/server";
import { convertToPiModels, enrichModelsWithRemoteMetadata, fetchModelsFromBaseUrl, normalizeBaseUrl } from "@/lib/model-discovery";
import { errorDetail } from "@/lib/api-error-message";

export const dynamic = "force-dynamic";

function errorMessage(error: unknown): string {
  return errorDetail(error);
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
    const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
    const provider = typeof body.provider === "string" ? body.provider.trim() : "";
    if (!baseUrl) {
      return NextResponse.json({ ok: false, error: "Base URL is required" }, { status: 400 });
    }

    const fetched = await fetchModelsFromBaseUrl(baseUrl, apiKey);
    const enriched = body.enrich === false
      ? fetched.models
      : await enrichModelsWithRemoteMetadata(baseUrl, apiKey, fetched.models);
    const piModels = convertToPiModels(enriched, false, provider || undefined);

    return NextResponse.json({
      ok: true,
      endpoint: fetched.endpoint,
      baseUrl,
      models: enriched,
      piModels,
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: errorMessage(error) }, { status: 500 });
  }
}
