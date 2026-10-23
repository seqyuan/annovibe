export interface ModelsData {
  models: Record<string, string>;
  modelList: { id: string; name: string; provider: string; input?: string[] }[];
  defaultModel: { provider: string; modelId: string } | null;
  thinkingLevels: Record<string, string[]>;
  thinkingLevelMaps: Record<string, Record<string, string | null>>;
  /** `provider/modelId` → thinking level pinned by an `enabledModels` `:level` suffix. */
  thinkingLevelPins: Record<string, string>;
  /** Resolver diagnostics, e.g. an `enabledModels` pattern that matched nothing. */
  modelScopeWarnings: string[];
}

interface ModelsCacheState {
  entries: Map<string, { data: ModelsData; expiresAt: number }>;
  inFlight: Map<string, Promise<ModelsData>>;
  generation: number;
}

declare global {
  var __annovibeModelsCacheState: ModelsCacheState | undefined;
}

const MODELS_CACHE_TTL_MS = 60_000;
const MAX_MODELS_CACHE_ENTRIES = 8;

function getState(): ModelsCacheState {
  if (!globalThis.__annovibeModelsCacheState) {
    globalThis.__annovibeModelsCacheState = {
      entries: new Map(),
      inFlight: new Map(),
      generation: 0,
    };
  }
  return globalThis.__annovibeModelsCacheState;
}

export function invalidateModelsCache(): void {
  const state = getState();
  state.generation += 1;
  state.entries.clear();
  state.inFlight.clear();
}

/**
 * Cache the fairly expensive `/api/models` build (models.json parse, registry
 * construction, full provider/model catalog walk).
 *
 * Concurrent callers share one in-flight load. A mutation that calls
 * `invalidateModelsCache()` bumps the generation; a load that started before
 * the bump is not stored, so callers never observe stale data after a write.
 */
export function loadModelsWithCache(
  key: string,
  loader: () => Promise<ModelsData>,
): Promise<ModelsData> {
  const state = getState();
  const cached = state.entries.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) return Promise.resolve(cached.data);
    state.entries.delete(key);
  }

  const existing = state.inFlight.get(key);
  if (existing) return existing;

  const generation = state.generation;
  const loadPromise = Promise.resolve()
    .then(loader)
    .then((data) => {
      if (state.generation === generation && state.inFlight.get(key) === loadPromise) {
        const now = Date.now();
        for (const [entryKey, entry] of state.entries) {
          if (entry.expiresAt <= now) state.entries.delete(entryKey);
        }
        while (state.entries.size >= MAX_MODELS_CACHE_ENTRIES) {
          const oldest = state.entries.keys().next().value;
          if (oldest === undefined) break;
          state.entries.delete(oldest);
        }
        state.entries.set(key, { data, expiresAt: now + MODELS_CACHE_TTL_MS });
      }
      return data;
    })
    .finally(() => {
      if (state.inFlight.get(key) === loadPromise) state.inFlight.delete(key);
    });

  state.inFlight.set(key, loadPromise);
  return loadPromise;
}
