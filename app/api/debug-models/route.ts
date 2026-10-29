import { ModelRuntime, getAgentDir } from "@earendil-works/pi-coding-agent";
import { debugModelFailure } from "@/lib/api-error-message";
import { getModels, getProviders } from "@earendil-works/pi-ai/compat";
import { readFileSync, existsSync } from "fs";
import { join } from "path";

export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 60_000;

interface DebugModelsData {
  configuredProviders: string[];
  totalBuiltin: number;
  filteredCount: number;
  firstModel: unknown;
  errors: string[];
}

interface DebugModelsCache {
  data: DebugModelsData | null;
  expiresAt: number;
  inFlight: Promise<DebugModelsData> | null;
}

declare global {
  var __annovibeDebugModelsCache: DebugModelsCache | undefined;
}

function getCache(): DebugModelsCache {
  if (!globalThis.__annovibeDebugModelsCache) {
    globalThis.__annovibeDebugModelsCache = { data: null, expiresAt: 0, inFlight: null };
  }
  return globalThis.__annovibeDebugModelsCache;
}

function normalizeProvider(name: string): string {
  return name.toLowerCase().replace(/-/g, "");
}

/**
 * Building this needs `ModelRuntime.create()` plus a full catalog walk, which is
 * slow and hits the network for some providers. `GET /api/debug-models` is a
 * diagnostic endpoint, so a 60s cache with in-flight coalescing (the same shape
 * as `lib/models-cache.ts`) is enough — it is never used for a user decision.
 */
async function buildDebugModels(): Promise<DebugModelsData> {
  const agentDir = getAgentDir();
  const modelsJsonPath = join(agentDir, "models.json");

  const configuredProviders: string[] = [];
  try {
    if (existsSync(modelsJsonPath)) {
      const raw = JSON.parse(readFileSync(modelsJsonPath, "utf-8"));
      configuredProviders.push(...Object.keys(raw.providers ?? {}));
    }
  } catch {}
  const configuredSet = new Set(configuredProviders.map(normalizeProvider));

  const errors: string[] = [];
  let availableCount = 0;
  let filteredCount = 0;
  let firstModel: unknown = null;

  try {
    const modelRuntime = await ModelRuntime.create();
    const all = await modelRuntime.getAvailable();
    availableCount = all.length;
    const filtered = configuredSet.size > 0
      ? all.filter((m) => configuredSet.has(normalizeProvider(m.provider)))
      : all;
    filteredCount = filtered.length;
    if (filtered.length > 0) firstModel = { provider: filtered[0].provider, id: filtered[0].id, name: filtered[0].name };
  } catch (e) {
    console.error("[api] GET /api/debug-models ModelRuntime failed", e);
    errors.push(debugModelFailure("runtime"));
    try {
      const providers = configuredSet.size > 0
        ? getProviders().filter((p) => configuredSet.has(normalizeProvider(p)))
        : getProviders();
      availableCount = getProviders().length;
      for (const provider of providers) {
        const models = getModels(provider);
        for (const m of models) {
          if (!firstModel) firstModel = { provider: m.provider, id: m.id, name: m.name };
          filteredCount++;
        }
      }
      errors.push("Compat fallback used (getModels/getProviders)");
    } catch (e2) {
      console.error("[api] GET /api/debug-models compat fallback failed", e2);
      errors.push(debugModelFailure("compat"));
    }
  }

  return { configuredProviders, totalBuiltin: availableCount, filteredCount, firstModel, errors };
}

export async function GET() {
  const cache = getCache();
  const now = Date.now();
  if (cache.data && cache.expiresAt > now) {
    return Response.json(cache.data, { headers: { "x-annovibe-cache": "hit", "Cache-Control": "no-store" } });
  }

  if (!cache.inFlight) {
    const load = buildDebugModels()
      .then((data) => {
        cache.data = data;
        cache.expiresAt = Date.now() + CACHE_TTL_MS;
        return data;
      })
      .finally(() => {
        if (cache.inFlight === load) cache.inFlight = null;
      });
    cache.inFlight = load;
  }

  const data = await cache.inFlight;
  return Response.json(data, { headers: { "x-annovibe-cache": "miss", "Cache-Control": "no-store" } });
}
