import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { AuthStorage, ModelRegistry, SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ThinkingLevelMap } from "@earendil-works/pi-ai";
import { getModels, getProviders } from "@earendil-works/pi-ai/compat";
import { loadModelsWithCache, type ModelsData } from "@/lib/models-cache";
import { resolveModelScope } from "@/lib/model-scope";

export const dynamic = "force-dynamic";

type ModelListItem = {
  id: string;
  name: string;
  provider: string;
  input?: string[];
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
};

/** Normalize provider names for comparison (case-insensitive, strip hyphens).
 *  models.json may use "moonshot-ai" while pi SDK uses "moonshotai". */
function normalizeProvider(name: string): string {
  return name.toLowerCase().replace(/-/g, "");
}

const FALLBACK_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"];

function getFallbackThinkingLevels(model: ModelListItem): string[] {
  if (!model.reasoning) return ["off"];
  return FALLBACK_THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    return level !== "xhigh" || mapped !== undefined;
  });
}

function parseThinkingLevelMap(value: unknown): Record<string, string | null> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: Record<string, string | null> = {};
  for (const [level, mapped] of Object.entries(value as Record<string, unknown>)) {
    if (typeof mapped === "string" || mapped === null) result[level] = mapped;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Catalog backfill lookup for `thinkingLevelMap` / `reasoning`, keyed by
 * "normalizedProvider:id".
 *
 * models.json `models[]` entries REPLACE a built-in catalog model wholesale
 * rather than merging, so a redeclared model loses the catalog's
 * `thinkingLevelMap` (and its `compat`), while the registry defaults an
 * omitted `reasoning` to `false`. `modelOverrides` is the intended deep-merge
 * mechanism; this lookup lets `/api/models` repair the metadata a `models[]`
 * redeclaration drops, so the UI still offers the model's real thinking
 * levels. Provider keys are normalized so "moonshot-ai" matches the
 * unhyphenated "moonshotai" catalog id.
 */
function buildCatalogThinkingLevelLookup(): Map<string, { thinkingLevelMap?: ThinkingLevelMap; reasoning?: boolean }> {
  const lookup = new Map<string, { thinkingLevelMap?: ThinkingLevelMap; reasoning?: boolean }>();
  try {
    for (const provider of getProviders()) {
      for (const m of getModels(provider)) {
        lookup.set(`${normalizeProvider(provider)}:${m.id}`, {
          reasoning: m.reasoning,
          ...(m.thinkingLevelMap ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
        });
      }
    }
  } catch { /* catalog unavailable — no backfill */ }
  return lookup;
}

async function loadModels(): Promise<ModelsData> {
  const nameMap = new Map<string, string>();
  let modelList: ModelListItem[] = [];
  let defaultModel: { provider: string; modelId: string } | null = null;
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};

  // Read models.json early (before the try block) so it's available in both
  // the normal path and the compat fallback.
  let configuredProviders: string[] = [];
  const configuredProviderModels = new Map<string, Set<string> | null>();
  try {
    const agentDir = getAgentDir();
    const modelsJsonPath = join(agentDir, "models.json");
    try {
      if (existsSync(modelsJsonPath)) {
        const raw = JSON.parse(readFileSync(modelsJsonPath, "utf-8"));
        const providers = raw.providers ?? {};
        configuredProviders = Object.keys(providers);
        for (const [providerName, providerConfig] of Object.entries(providers)) {
          const models = (providerConfig as Record<string, unknown>).models;
          configuredProviderModels.set(providerName, Array.isArray(models)
            ? new Set(models.map((model) => String((model as Record<string, unknown>).id ?? "")).filter(Boolean))
            : null);
        }
      }
    } catch { /* fall through to empty */ }
  } catch { /* getAgentDir failed */ }

  try {
    const agentDir = getAgentDir();
    const configuredSet = new Set(configuredProviders.map(normalizeProvider));

    const authStorage = AuthStorage.create();
    const registry = ModelRegistry.create(authStorage);
    const allAvailable = registry.getAvailable();
    const registryProviders = new Set(allAvailable.map((model) => model.provider));
    // Explicit models arrays are authoritative. A normalized provider alias is
    // only used when the registry did not preserve the models.json provider key.
    const available = configuredSet.size > 0
      ? allAvailable.filter((model) => {
        const exactModels = configuredProviderModels.get(model.provider);
        if (exactModels !== undefined) return exactModels === null || exactModels.has(model.id);
        for (const [providerName, modelIds] of configuredProviderModels) {
          if (registryProviders.has(providerName)) continue;
          if (normalizeProvider(providerName) !== normalizeProvider(model.provider)) continue;
          return modelIds === null || modelIds.has(model.id);
        }
        return false;
      })
      : allAvailable;
    modelList = available.map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      ...(Array.isArray(m.input) ? { input: [...m.input] } : {}),
    }));
    const catalogLookup = buildCatalogThinkingLevelLookup();
    const userModels = readUserConfiguredModels();
    for (const m of available) {
      const key = `${m.provider}:${m.id}`;
      nameMap.set(key, m.name);
      const catalog = catalogLookup.get(`${normalizeProvider(m.provider)}:${m.id}`);
      const userDeclared = userModels.get(`${m.provider}:${m.id}`);
      // Repair metadata a `models[]` redeclaration drops (see helper doc),
      // while respecting an explicit user-declared value.
      const thinkingLevelMap = (m.thinkingLevelMap ?? catalog?.thinkingLevelMap) as typeof m.thinkingLevelMap;
      let effective: typeof m = m;
      if (thinkingLevelMap && thinkingLevelMap !== m.thinkingLevelMap) {
        effective = { ...m, thinkingLevelMap };
      }
      if (effective.reasoning === false && userDeclared?.reasoning === undefined && catalog?.reasoning === true) {
        effective = { ...effective, reasoning: true };
      }
      thinkingLevels[key] = getSupportedThinkingLevels(effective);
      if (thinkingLevelMap) thinkingLevelMaps[key] = thinkingLevelMap;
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
      thinkingLevels[key] = getFallbackThinkingLevels(m);
      if (m.thinkingLevelMap) thinkingLevelMaps[key] = m.thinkingLevelMap;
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

  // Apply the `enabledModels` scope the same way the CLI does. A stale or
  // typo'd pattern must never leave the selector empty, so resolveModelScope
  // falls back to every model and reports warnings.
  let enabledModels: string[] | undefined;
  try {
    enabledModels = SettingsManager.create(process.cwd(), getAgentDir()).getEnabledModels();
  } catch {
    // Settings unavailable — show all models.
  }
  const scope = resolveModelScope(modelList, enabledModels);
  modelList = scope.visible;
  const visibleKeys = new Set(modelList.map((model) => `${model.provider}:${model.id}`));
  for (const key of [...nameMap.keys()]) {
    if (!visibleKeys.has(key)) {
      nameMap.delete(key);
      delete thinkingLevels[key];
      delete thinkingLevelMaps[key];
    }
  }
  if (defaultModel && !visibleKeys.has(`${defaultModel.provider}:${defaultModel.modelId}`)) {
    const first = modelList[0];
    defaultModel = first ? { provider: first.provider, modelId: first.id } : null;
  }

  return {
    models: Object.fromEntries(nameMap),
    modelList,
    defaultModel,
    thinkingLevels,
    thinkingLevelMaps,
    thinkingLevelPins: scope.thinkingLevelPins,
    modelScopeWarnings: scope.warnings,
  };
}

export async function GET() {
  const data = await loadModelsWithCache(getAgentDir(), loadModels);
  return Response.json(data);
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
        const thinkingLevelMap = parseThinkingLevelMap(m.thinkingLevelMap);
        map.set(`${providerName}:${id}`, {
          id,
          name: name || id,
          provider: providerName,
          ...(input && input.length > 0 ? { input } : {}),
          ...(typeof m.reasoning === "boolean" ? { reasoning: m.reasoning } : {}),
          ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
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
          ...(typeof m.reasoning === "boolean" ? { reasoning: m.reasoning } : {}),
          ...(m.thinkingLevelMap ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
        });
      }
      if (providerModels.length === 0) continue;

      // Try to enrich with SDK model data (input types like ["text","image"]).
      const normName = normalizeProvider(providerName);
      const sdkProv = sdkProvMap?.get(normName);
      if (sdkProv) {
        try {
          const sdkModels = (getModels as unknown as (provider: string) => Array<{
            id: string;
            input?: string[];
            reasoning?: boolean;
            thinkingLevelMap?: Record<string, string | null>;
          }>)(sdkProv);
          const sdkById = new Map<string, (typeof sdkModels)[0]>();
          for (const sm of sdkModels) {
            sdkById.set(normalizeProvider(sm.id), sm);
          }
          for (const pm of providerModels) {
            const normId = normalizeProvider(pm.id);
            const sdkMatch = sdkById.get(normId);
            if (sdkMatch) {
              if (Array.isArray(sdkMatch.input) && sdkMatch.input.length > 0) pm.input = [...sdkMatch.input];
              if (pm.reasoning === undefined && typeof sdkMatch.reasoning === "boolean") pm.reasoning = sdkMatch.reasoning;
              if (!pm.thinkingLevelMap && sdkMatch.thinkingLevelMap) pm.thinkingLevelMap = { ...sdkMatch.thinkingLevelMap };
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
            ...(typeof m.reasoning === "boolean" ? { reasoning: m.reasoning } : {}),
            ...(m.thinkingLevelMap ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
          });
        }
      }
    } catch { /* fallback also failed — return empty */ }
  }

  return result;
}
