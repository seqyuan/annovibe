import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { AuthStorage, ModelRegistry, SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

export const dynamic = "force-dynamic";

type ModelListItem = {
  id: string;
  name: string;
  provider: string;
  input?: string[];
};

export async function GET() {
  const nameMap = new Map<string, string>();
  let modelList: ModelListItem[] = [];
  let defaultModel: { provider: string; modelId: string } | null = null;
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};

  try {
    const agentDir = getAgentDir();

    // Read models.json to get which providers are explicitly configured
    const modelsJsonPath = join(agentDir, "models.json");
    let configuredProviders: string[] = [];
    try {
      if (existsSync(modelsJsonPath)) {
        const raw = JSON.parse(readFileSync(modelsJsonPath, "utf-8"));
        configuredProviders = Object.keys(raw.providers ?? {});
      }
    } catch { /* fall through to empty */ }
    const configuredSet = new Set(configuredProviders);

    const authStorage = AuthStorage.create();
    const registry = ModelRegistry.create(authStorage);
    const allAvailable = registry.getAvailable();
    // When no providers are configured in models.json, show all models from
    // providers that have valid auth. Otherwise the model selector disappears
    // entirely and the user can't switch models.
    const available = configuredSet.size > 0
      ? allAvailable.filter((m) => configuredSet.has(m.provider))
      : allAvailable;
    modelList = available.map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      ...(Array.isArray(m.input) ? { input: [...m.input] } : {}),
    }));
    for (const m of available) {
      const key = `${m.provider}:${m.id}`;
      nameMap.set(key, m.name);
      thinkingLevels[key] = getSupportedThinkingLevels(m);
      if (m.thinkingLevelMap) thinkingLevelMaps[key] = m.thinkingLevelMap;
    }

    const settings = SettingsManager.create(process.cwd(), agentDir);
    const provider = settings.getDefaultProvider();
    const modelId = settings.getDefaultModel();
    const firstModel = available[0] ?? allAvailable[0];
    if (provider) {
      defaultModel = { provider, modelId: modelId ?? firstModel?.id ?? "" };
    }
  } catch { /* return empty */ }

  return Response.json({ models: Object.fromEntries(nameMap), modelList, defaultModel, thinkingLevels, thinkingLevelMaps });
}
