import { AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { buildOAuthProviderList } from "@/lib/provider-listing";
import { collectProviderListingInputs } from "@/lib/provider-listing-runtime";

export const dynamic = "force-dynamic";

export async function GET() {
  const authStorage = AuthStorage.create();
  const registry = ModelRegistry.create(authStorage);
  const callbackSupport = new Map(
    authStorage.getOAuthProviders().map((provider) => [provider.id, Boolean(provider.usesCallbackServer)]),
  );
  const providers = buildOAuthProviderList(collectProviderListingInputs(registry, authStorage)).map((provider) => ({
    ...provider,
    usesCallbackServer: callbackSupport.get(provider.id) ?? provider.usesCallbackServer,
  }));
  return Response.json({ providers });
}
