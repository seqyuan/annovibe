import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent";
import type { ProviderCredentialType, ProviderListingInput } from "./provider-listing";

interface ProviderAuthShape {
  id: string;
  name: string;
  auth: {
    apiKey?: { name?: string };
    oauth?: { name?: string };
  };
}

/**
 * Adapter between the SDK's model registry/auth storage and the pure listing
 * helpers in `lib/provider-listing.ts`.
 */
export function collectProviderListingInputs(
  registry: ModelRegistry,
  authStorage: AuthStorage,
): ProviderListingInput[] {
  const models = registry.getAll();
  const modelCounts = new Map<string, number>();
  for (const model of models) {
    modelCounts.set(model.provider, (modelCounts.get(model.provider) ?? 0) + 1);
  }

  const builtinById = new Map<string, ProviderAuthShape>();
  try {
    for (const provider of builtinProviders() as unknown as ProviderAuthShape[]) {
      builtinById.set(provider.id, provider);
      builtinById.set(provider.id.toLowerCase(), provider);
    }
  } catch {
    // Bundled SDK context may not expose the provider factory list. Fall back
    // to permissive capability detection below.
  }

  const oauthIds = new Set(authStorage.getOAuthProviders().map((provider) => provider.id));

  const result: ProviderListingInput[] = [];
  for (const [providerId, modelCount] of modelCounts) {
    const definition = builtinById.get(providerId) ?? builtinById.get(providerId.toLowerCase());
    const credential = authStorage.get(providerId);
    const status = registry.getProviderAuthStatus(providerId);

    // Custom providers are rendered from models.json; don't duplicate them in
    // the auth picker.
    if (status.source === "models_json_key" || status.source === "models_json_command") continue;

    const hasOAuth = definition ? Boolean(definition.auth.oauth) : oauthIds.has(providerId);
    const hasApiKeyLogin = definition ? Boolean(definition.auth.apiKey) : !oauthIds.has(providerId);

    // Unknown provider with no auth capability and no OAuth registration is a
    // custom models.json entry we failed to classify — skip it rather than
    // presenting a dead "API key" row.
    if (!definition && !hasOAuth) continue;

    result.push({
      id: providerId,
      name: registry.getProviderDisplayName(providerId) || definition?.name || providerId,
      hasApiKeyLogin,
      hasOAuth,
      ...(definition?.auth.oauth?.name ? { oauthName: definition.auth.oauth.name } : {}),
      status,
      ...(credential ? { credentialType: credential.type as ProviderCredentialType } : {}),
      modelCount,
    });
  }

  return result;
}
