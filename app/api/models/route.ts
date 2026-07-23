import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { AuthStorage, ModelRegistry, SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { getModels, getProviders } from "@earendil-works/pi-ai/compat";

export const dynamic = "force-dynamic";

type ModelListItem = {
  id: string;
  name: string;
  provider: string;
  input?: string[];
};

/** Normalize provider names for comparison (case-insensitive, strip hyphens).
 *  models.json may use "moonshot-ai" while pi SDK uses "moonshotai". */
function normalizeProvider(name: string): string {
  return name.toLowerCase().replace(/-/g, "");
}

export async function GET() {
  const nameMap = new Map<string, string>();
  let modelList: ModelListItem[] = [];
  let defaultModel: { provider: string; modelId: string } | null = null;
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};

  // Read models.json early (before the try block) so it's available in both
  // the normal path and the compat fallback.
  let configuredProviders: string[] = [];
  try {
    const agentDir = getAgentDir();
    const modelsJsonPath = join(agentDir, "models.json");
    try {
      if (existsSync(modelsJsonPath)) {
        const raw = JSON.parse(readFileSync(modelsJsonPath, "utf-8"));
        configuredProviders = Object.keys(raw.providers ?? {});
      }
    } catch { /* fall through to empty */ }
  } catch { /* getAgentDir failed */ }

  try {
    const agentDir = getAgentDir();
    const configuredSet = new Set(configuredProviders.map(normalizeProvider));

    const authStorage = AuthStorage.create();
    const registry = ModelRegistry.create(authStorage);
    const allAvailable = registry.getAvailable();
    // When no providers are configured in models.json, show all models from
    // providers that have valid auth. Otherwise the model selector disappears
    // entirely and the user can't switch models.
    const available = configuredSet.size > 0
      ? allAvailable.filter((m) => configuredSet.has(normalizeProvider(m.provider)))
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
  } catch {
    // ModelRegistry.create() can throw inside Next.js bundled server context
    // (e.g. "Cannot read properties of undefined (reading 'create')").
    // Fall back to pi-ai compat functions which bypass the registry entirely.
    modelList = buildModelListFromCompat(configuredProviders);
    for (const m of modelList) {
      const key = `${m.provider}:${m.id}`;
      nameMap.set(key, m.name);
    }
    if (modelList.length > 0) {
      const settings = SettingsManager.create(process.cwd(), getAgentDir());
      const provider = settings.getDefaultProvider();
      const modelId = settings.getDefaultModel();
      const firstModel = modelList[0];
      if (provider) {
        defaultModel = { provider, modelId: modelId ?? firstModel?.id ?? "" };
      }
    }
  }

  return Response.json({ models: Object.fromEntries(nameMap), modelList, defaultModel, thinkingLevels, thinkingLevelMaps });
}

/** Fallback: use pi-ai compat functions directly when ModelRegistry is broken. */
function buildModelListFromCompat(configuredProviders: string[]): ModelListItem[] {
  const configuredSet = new Set(configuredProviders.map(normalizeProvider));
  const result: ModelListItem[] = [];
  try {
    const providers = configuredSet.size > 0
      ? getProviders().filter((p) => configuredSet.has(normalizeProvider(p)))
      : getProviders();
    for (const provider of providers) {
      const models = getModels(provider);
      for (const m of models) {
        result.push({
          id: m.id,
          name: m.name,
          provider: m.provider,
          ...(Array.isArray(m.input) ? { input: [...m.input] } : {}),
        });
      }
    }
  } catch { /* fallback also failed — return empty */ }
  return result;
}
