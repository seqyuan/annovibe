import { AuthStorage, ModelRegistry, getAgentDir } from "@earendil-works/pi-coding-agent";
import { getModels, getProviders } from "@earendil-works/pi-ai/compat";
import { readFileSync, existsSync } from "fs";
import { join } from "path";

export const dynamic = "force-dynamic";

function normalizeProvider(name: string): string {
  return name.toLowerCase().replace(/-/g, "");
}

export async function GET() {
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
    const authStorage = AuthStorage.create();
    const registry = ModelRegistry.create(authStorage);
    const all = registry.getAvailable();
    availableCount = all.length;
    const filtered = configuredSet.size > 0
      ? all.filter((m) => configuredSet.has(normalizeProvider(m.provider)))
      : all;
    filteredCount = filtered.length;
    if (filtered.length > 0) firstModel = { provider: filtered[0].provider, id: filtered[0].id, name: filtered[0].name };
  } catch (e) {
    errors.push("ModelRegistry failed: " + String(e));
    
    // Fallback: use pi-ai compat functions directly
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
      errors.push("Compat fallback also failed: " + String(e2));
    }
  }
  
  return Response.json({
    configuredProviders,
    totalBuiltin: availableCount,
    filteredCount,
    firstModel,
    errors,
  });
}
