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

/**
 * Build model list when ModelRegistry.create() is unavailable inside Next.js.
 *
 * The compat API (getProviders / getModels) only knows SDK-built-in providers
 * (moonshotai, deepseek, …) – NOT user-configured custom providers from
 * models.json (deep-provider, moonshot-ai, …).  We therefore use models.json
 * as the authoritative source and optionally enrich with SDK data.
 *
 * Provider names are kept as models.json keys, which registry.find() accepts
 * (verified for both hyphenated and unhyphenated forms).
 */
function buildModelListFromCompat(configuredProviders: string[]): ModelListItem[] {
  const result: ModelListItem[] = [];
  const userModels = readUserConfiguredModels();

  if (configuredProviders.length > 0) {
    // Build a lookup of SDK data for enrichment: normalized provider → SDK provider name
    let sdkProvMap: Map<string, string> | undefined;
    try {
      const sdkProviders = getProviders();
      sdkProvMap = new Map();
      for (const sp of sdkProviders) {
        sdkProvMap.set(normalizeProvider(sp), sp);
      }
    } catch { /* sdkProvMap stays undefined → no enrichment */ }

    for (const providerName of configuredProviders) {
      // Collect user-configured models for this provider.
      const providerModels: ModelListItem[] = [];
      for (const [, m] of userModels) {
        if (m.provider !== providerName) continue;
        providerModels.push({
          id: m.id,
          name: m.name,
          provider: providerName, // keep models.json key as canonical provider
          ...(m.input && m.input.length > 0 ? { input: [...m.input] } : {}),
        });
      }
      if (providerModels.length === 0) continue;

      // Try to enrich with SDK model data (input types like ["text","image"]).
      const normName = normalizeProvider(providerName);
      const sdkProv = sdkProvMap?.get(normName);
      if (sdkProv) {
        try {
          const sdkModels = (getModels as (p: string) => any)(sdkProv);
          const sdkById = new Map<string, (typeof sdkModels)[0]>();
          for (const sm of sdkModels) {
            sdkById.set(normalizeProvider(sm.id), sm);
          }
          for (const pm of providerModels) {
            const normId = normalizeProvider(pm.id);
            const sdkMatch = sdkById.get(normId);
            if (sdkMatch && Array.isArray(sdkMatch.input) && sdkMatch.input.length > 0) {
              // Enrich with SDK input types but keep user-configured ID & provider.
              pm.input = [...sdkMatch.input];
            }
          }
        } catch { /* enrichment failed – use models.json data as-is */ }
      }

      result.push(...providerModels);
    }
  } else {
    // No configured providers: show all SDK built-in models.
    try {
      const seen = new Set<string>();
      for (const provider of getProviders()) {
        const models = getModels(provider);
        for (const m of models) {
          const key = m.provider + ':' + m.id;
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
    } catch { /* fallback also failed — return empty */ }
  }

  return result;
}
