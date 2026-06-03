import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

const PACKAGE_NAME = "pi-subagents";
const INSTALL_COMMAND = "pi install npm:pi-subagents";

export interface PiSubagentsStatus {
  installed: boolean;
  configured: boolean;
  ready: boolean;
  packageName: string;
  packagePath: string;
  version?: string;
  installCommand: string;
}

function defaultAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

function packageSourceName(source: unknown): string | null {
  if (typeof source === "string") return source;
  if (!source || typeof source !== "object") return null;
  const record = source as Record<string, unknown>;
  if (typeof record.source === "string") return record.source;
  if (typeof record.name === "string") return record.name;
  if (typeof record.package === "string") return record.package;
  return null;
}

export function getPiSubagentsStatus(agentDir = defaultAgentDir()): PiSubagentsStatus {
  const packagePath = join(agentDir, "npm", "node_modules", PACKAGE_NAME);
  const packageJsonPath = join(packagePath, "package.json");
  const packageJson = readJson(packageJsonPath) as { version?: unknown } | null;
  const installed = existsSync(packageJsonPath);

  const settings = readJson(join(agentDir, "settings.json")) as { packages?: unknown } | null;
  const packages = Array.isArray(settings?.packages) ? settings.packages : [];
  const configured = packages
    .map(packageSourceName)
    .some((source) => source === PACKAGE_NAME || source === `npm:${PACKAGE_NAME}` || source?.endsWith(`/${PACKAGE_NAME}`));

  return {
    installed,
    configured,
    ready: installed && configured,
    packageName: PACKAGE_NAME,
    packagePath,
    version: typeof packageJson?.version === "string" ? packageJson.version : undefined,
    installCommand: INSTALL_COMMAND,
  };
}
