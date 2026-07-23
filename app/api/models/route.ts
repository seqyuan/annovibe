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

/** Read user-configured models from models.json, keyed by "provider:modelId". */
function readUserConfiguredModels(): Map<string, ModelListItem> {
  const map = new Map<string, ModelListItem>();
  try {
    const agentDir = getAgentDir();
    const modelsJsonPath = join(agentDir, "models.json");
    if (!existsSync(modelsJsonPath)) return map;
    const raw = JSON.parse(readFileSync(modelsJsonPath, "utf-8"));
    const providers = raw.providers ?? {};
    for (const [providerName, providerConfig] of Object.entries(providers)) {
      const models = (providerConfig as Record<string, unknown>).models as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(models)) continue;
      for (const m of models) {
        const id = String(m.id ?? "");
        const name = String(m.name ?? id);
        const input = Array.isArray(m.input) ? (m.input as string[]).filter((v): v is string => typeof v === "string") : undefined;
        map.set(`${providerName}:${id}`, {
          id,
          name: name || id,
          provider: providerName,
          ...(input && input.length > 0 ? { input } : {}),
        });
      }
    }
  } catch { /* ignore */ }
  return map;
}

/** Fallback: use pi-ai compat functions directly when ModelRegistry is broken.
 *  Merges SDK built-in models with user-configured models from models.json. */
function buildModelListFromCompat(configuredProviders: string[]): ModelListItem[] {
  const configuredSet = new Set(configuredProviders.map(normalizeProvider));
  const result: ModelListItem[] = [];
  const seen = new Set<string>();
  
  // Load user-configured models from models.json
  const userModels = readUserConfiguredModels();
  
  try {
    const sdkProviders = getProviders();
    
    if (configuredProviders.length > 0) {
      // For each configured provider, merge user-configured + built-in models.
      // User-configured models always take precedence.
      for (const providerName of configuredProviders) {
        const normName = normalizeProvider(providerName);
        const sdkMatch = sdkProviders.find((p) => normalizeProvider(p) === normName);
        
        // Add user-configured models for this provider (always include)
        for (const [, m] of userModels) {
          if (m.provider !== providerName) continue;
          const key = `${m.provider}:${m.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          result.push({ ...m });
        }
        
        // If the provider is not known to the SDK, we're done (user models only)
        if (!sdkMatch) continue;
        
        // Supplement with built-in models that the user hasn't configured
        const models = getModels(sdkMatch);
        for (const m of models) {
          const key = `${m.provider}:${m.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          result.push({
            id: m.id,
            name: m.name,
            provider: m.provider,
            ...(Array.isArray(m.input) ? { input: [...m.input] } : {}),
          });
        }
      }
    } else {
      // No configured providers: show all SDK built-in models
      // so the model selector is always visible.
      for (const provider of sdkProviders) {
        const models = getModels(provider);
        for (const m of models) {
          const key = `${m.provider}:${m.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          result.push({
            id: m.id,
            name: m.name,
            provider: m.provider,
            ...(Array.isArray(m.input) ? { input: [...m.input] } : {}),
          });
        }
      }
    }
  } catch { /* fallback also failed — return empty */ }
  return result;
}
