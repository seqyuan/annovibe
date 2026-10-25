import {
  CredentialSynchronizationError,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { NextResponse } from "next/server";
import { invalidateModelsCache } from "@/lib/models-cache";
import { apiErrorResponse } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ provider: string }> };

// GET /api/auth/api-key/[provider] — returns auth status (never returns the actual key)
export async function GET(_req: Request, { params }: Params) {
  const { provider } = await params;
  const modelRuntime = await ModelRuntime.create();
  const status = modelRuntime.getProviderAuthStatus(provider);
  const displayName = modelRuntime.getProvider(provider)?.name ?? provider;
  const models = modelRuntime.getModels(provider).length;
  return NextResponse.json({ provider, displayName, configured: status.configured, source: status.source, models });
}

// POST /api/auth/api-key/[provider]  body: { apiKey: string }
export async function POST(req: Request, { params }: Params) {
  const { provider } = await params;
  try {
    const { apiKey } = await req.json() as { apiKey?: string };
    if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
      return NextResponse.json({ error: "apiKey is required" }, { status: 400 });
    }

    const modelRuntime = await ModelRuntime.create();
    const providerDef = modelRuntime.getProvider(provider);
    if (!providerDef?.auth.apiKey?.login) {
      return NextResponse.json(
        { error: `${provider} does not support API key login` },
        { status: 400 },
      );
    }

    let submitted = false;
    try {
      // `ModelRuntime.login("api_key", …)` persists the returned credential via
      // the SDK's credential store, then refreshes the model snapshot offline
      // (allowNetwork: false). Do not call the raw auth method: that only
      // returns the credential and would leave auth.json untouched.
      await modelRuntime.login(provider, "api_key", {
        signal: req.signal,
        notify: () => {},
        prompt: async (prompt) => {
          if (prompt.type === "select") {
            const option = prompt.options.find(
              (candidate) => candidate.id === "api-key" || candidate.id === "bearer-token",
            );
            if (option) return option.id;
            throw new Error(`${provider} requires interactive authentication setup`);
          }
          if (!submitted && prompt.type === "secret") {
            submitted = true;
            return apiKey.trim();
          }
          throw new Error(`${provider} requires additional authentication settings`);
        },
      });
    } catch (error) {
      // The credential is written before the model snapshot is synchronized.
      // A catalog/config failure must not make a successfully stored key look
      // like a rejected save.
      if (!(error instanceof CredentialSynchronizationError)) throw error;
    }

    invalidateModelsCache();
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/auth/api-key/[provider]" });
  }
}

// DELETE /api/auth/api-key/[provider] — removes stored API key
export async function DELETE(_req: Request, { params }: Params) {
  const { provider } = await params;
  try {
    const modelRuntime = await ModelRuntime.create();
    const credentials = await modelRuntime.listCredentials();
    const credential = credentials.find((entry) => entry.providerId === provider);
    if (credential && credential.type !== "api_key") {
      return NextResponse.json(
        { error: `${provider} is authenticated with OAuth, not an API key` },
        { status: 409 },
      );
    }
    if (credential) await modelRuntime.logout(provider);
    invalidateModelsCache();
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "DELETE /api/auth/api-key/[provider]" });
  }
}
