import { AuthStorage, ModelRegistry, getAgentDir } from "@earendil-works/pi-coding-agent";
import { readFileSync, existsSync } from "fs";
import { join } from "path";

export const dynamic = "force-dynamic";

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
  
  const errors: string[] = [];
  let availableCount = 0;
  let firstModel: unknown = null;
  
  try {
    const authStorage = AuthStorage.create();
    const registry = ModelRegistry.create(authStorage);
    const all = registry.getAvailable();
    availableCount = all.length;
    if (all.length > 0) firstModel = { provider: all[0].provider, id: all[0].id, name: all[0].name };
  } catch (e) {
    errors.push("registry: " + String(e));
  }
  
  return Response.json({
    configuredProviders,
    availableCount,
    firstModel,
    errors,
  });
}
