import { AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { buildApiKeyProviderList } from "@/lib/provider-listing";
import { collectProviderListingInputs } from "@/lib/provider-listing-runtime";

export const dynamic = "force-dynamic";

// Providers that accept an API key, including dual-auth ones such as Anthropic.
// Membership is capability-based — see lib/provider-listing.ts.
export async function GET() {
  const authStorage = AuthStorage.create();
  const registry = ModelRegistry.create(authStorage);
  const providers = buildApiKeyProviderList(collectProviderListingInputs(registry, authStorage));
  return Response.json({ providers });
}
