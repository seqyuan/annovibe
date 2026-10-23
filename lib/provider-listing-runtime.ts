import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ProviderCredentialType, ProviderListingInput } from "./provider-listing";

/**
 * Adapter between `ModelRuntime` and the pure listing helpers in
 * `lib/provider-listing.ts`.
 *
 * Provider membership is capability-driven: `auth.apiKey.login` means the web
 * UI can store a key, `auth.oauth` means it can run an OAuth flow. Do not
 * hardcode provider ids here.
 */
export async function collectProviderListingInputs(
  modelRuntime: ModelRuntime,
): Promise<ProviderListingInput[]> {
  const models = modelRuntime.getModels();

  const credentialTypes = new Map<string, ProviderCredentialType>();
  try {
    for (const credential of await modelRuntime.listCredentials()) {
      if (credential.type === "api_key" || credential.type === "oauth") {
        credentialTypes.set(credential.providerId, credential.type);
      }
    }
  } catch {
    // A damaged auth.json must not empty the provider list; fall back to the
    // per-provider auth status only.
  }

  const modelCounts = new Map<string, number>();
  for (const model of models) {
    modelCounts.set(model.provider, (modelCounts.get(model.provider) ?? 0) + 1);
  }

  const result: ProviderListingInput[] = [];
  for (const provider of modelRuntime.getProviders()) {
    const modelCount = modelCounts.get(provider.id) ?? 0;
    // Match the previous UI contract: only providers that actually expose
    // models are listed, so a custom provider with no catalog cannot render a
    // dead auth row.
    if (modelCount === 0) continue;

    const status = modelRuntime.getProviderAuthStatus(provider.id);
    result.push({
      id: provider.id,
      name: provider.name,
      hasApiKeyLogin: Boolean(provider.auth.apiKey?.login),
      hasOAuth: Boolean(provider.auth.oauth),
      ...(provider.auth.oauth?.name ? { oauthName: provider.auth.oauth.name } : {}),
      status,
      ...(credentialTypes.has(provider.id)
        ? { credentialType: credentialTypes.get(provider.id) }
        : {}),
      modelCount,
    });
  }

  return result;
}
