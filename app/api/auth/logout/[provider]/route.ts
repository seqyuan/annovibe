import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { invalidateModelsCache } from "@/lib/models-cache";

export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ provider: string }> }
) {
  const { provider } = await params;
  const modelRuntime = await ModelRuntime.create();
  if (!modelRuntime.getProvider(provider)?.auth.oauth) {
    return Response.json({ error: `Unknown provider: ${provider}` }, { status: 400 });
  }

  // Never let the OAuth logout path delete an API-key credential.
  const credential = (await modelRuntime.listCredentials())
    .find((entry) => entry.providerId === provider);
  if (credential && credential.type !== "oauth") {
    return Response.json(
      { error: `${provider} is authenticated with an API key, not OAuth` },
      { status: 409 },
    );
  }

  if (credential) await modelRuntime.logout(provider);
  invalidateModelsCache();
  return Response.json({ ok: true });
}
