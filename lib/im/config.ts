/**
 * Project IM configuration management.
 * Reads/writes per-project WeCom bot settings under ~/.pi/agent/im/.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "fs";
import { join, relative } from "path";
import { createHash } from "crypto";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { listProjects } from "../projects";

export type ImChannel = "wecom";

export interface ProjectImConfig {
  enabled: boolean;
  channel: ImChannel;
  cwd?: string;
  botId: string;
  botSecret?: string;
  requireMentionInGroup: boolean;
  allowedUsers: string[];
  pairingCode: string;
  boundChatId?: string | null;
  modelProvider?: string | null;
  modelId?: string | null;
  updatedAt?: string;
}

export interface ProjectImSession {
  sessionId: string;
  updatedAt: string;
}

export interface ImGatewayState {
  token?: string;
  startedAt?: string;
  pid?: number;
}

export interface ProjectImPublicConfig extends ProjectImConfig {
  cwd: string;
  projectKey: string;
  hasSecret: boolean;
  sessionId: string | null;
}

function getImConfigDir(): string {
  const dir = join(getAgentDir(), "im");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function encodeProjectKey(cwd: string): string {
  return createHash("sha256").update(cwd).digest("hex").slice(0, 16);
}

export function projectNameFromCwd(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

function getProjectImConfigPath(cwd: string): string {
  return join(getImConfigDir(), `${encodeProjectKey(cwd)}.json`);
}

function getImSessionPath(cwd: string): string {
  return join(getImConfigDir(), `${encodeProjectKey(cwd)}-session.json`);
}

export function getGatewayStatePath(): string {
  return join(getImConfigDir(), "gateway.json");
}

function generatePairingCode(): string {
  const chars = "0123456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export function regeneratePairingCode(): string {
  return generatePairingCode();
}

export function readProjectImConfig(cwd: string): ProjectImConfig | null {
  const configPath = getProjectImConfigPath(cwd);
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf-8")) as Partial<ProjectImConfig>;
    return {
      enabled: raw.enabled === true,
      channel: raw.channel === "wecom" ? "wecom" : "wecom",
      cwd: typeof raw.cwd === "string" ? raw.cwd.trim() : undefined,
      botId: typeof raw.botId === "string" ? raw.botId.trim() : "",
      botSecret: typeof raw.botSecret === "string" ? raw.botSecret.trim() : undefined,
      requireMentionInGroup: raw.requireMentionInGroup === true,
      allowedUsers: Array.isArray(raw.allowedUsers) ? raw.allowedUsers : [],
      pairingCode: typeof raw.pairingCode === "string" ? raw.pairingCode : "",
      boundChatId: raw.boundChatId ?? null,
      modelProvider: raw.modelProvider ?? null,
      modelId: raw.modelId ?? null,
      updatedAt: raw.updatedAt ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function writeProjectImConfig(cwd: string, config: ProjectImConfig): void {
  const configPath = getProjectImConfigPath(cwd);
  const updated = { ...config, cwd: cwd.trim() };
  if (!updated.pairingCode) updated.pairingCode = generatePairingCode();
  updated.updatedAt = new Date().toISOString();
  writeFileSync(configPath, JSON.stringify(updated, null, 2));
}

export function deleteProjectImConfig(cwd: string): void {
  const configPath = getProjectImConfigPath(cwd);
  try { unlinkSync(configPath); } catch { /* ignore */ }
}

export function readProjectImSession(cwd: string): ProjectImSession | null {
  const sessionPath = getImSessionPath(cwd);
  try {
    return JSON.parse(readFileSync(sessionPath, "utf-8")) as ProjectImSession;
  } catch {
    return null;
  }
}

export function writeProjectImSession(cwd: string, sessionId: string): void {
  writeFileSync(
    getImSessionPath(cwd),
    JSON.stringify({ sessionId, updatedAt: new Date().toISOString() }, null, 2),
  );
}

export function clearProjectImSession(cwd: string): boolean {
  const sessionPath = getImSessionPath(cwd);
  try { unlinkSync(sessionPath); return true; } catch { return false; }
}

export function readGatewayState(): ImGatewayState | null {
  try {
    return JSON.parse(readFileSync(getGatewayStatePath(), "utf-8")) as ImGatewayState;
  } catch {
    return null;
  }
}

export function writeGatewayState(state: ImGatewayState): void {
  writeFileSync(getGatewayStatePath(), JSON.stringify(state, null, 2));
}

export function ensureImGatewayToken(): string {
  const state = readGatewayState();
  if (state?.token?.trim()) return state.token.trim();
  const token = createHash("sha256").update(Date.now().toString() + Math.random().toString()).digest("hex").slice(0, 32);
  writeGatewayState({ ...(state ?? {}), token, startedAt: state?.startedAt, pid: state?.pid });
  return token;
}

export async function listProjectImConfigs(): Promise<ProjectImPublicConfig[]> {
  const dir = getImConfigDir();
  const results: ProjectImPublicConfig[] = [];
  const projects = await listProjects({ includeHidden: true });
  const cwdByProjectKey = new Map(projects.map((project) => [encodeProjectKey(project.cwd), project.cwd]));
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json") || name.endsWith("-session.json") || name === "gateway.json") continue;
      const configPath = join(dir, name);
      try {
        const raw = JSON.parse(readFileSync(configPath, "utf-8")) as Partial<ProjectImPublicConfig>;
        if (raw.enabled !== true) continue;
        const cwd = typeof raw.cwd === "string" && raw.cwd.trim()
          ? raw.cwd.trim()
          : cwdByProjectKey.get(name.replace(/\.json$/, "")) ?? "";
        const hasSecret = typeof raw.botSecret === "string" && raw.botSecret.trim().length > 0;
        const botSecret = hasSecret ? raw.botSecret!.trim() : undefined;
        const session = readProjectImSession(cwd);
        results.push({
          enabled: true,
          channel: "wecom",
          cwd,
          botId: typeof raw.botId === "string" ? raw.botId.trim() : "",
          botSecret,
          requireMentionInGroup: raw.requireMentionInGroup === true,
          allowedUsers: Array.isArray(raw.allowedUsers) ? raw.allowedUsers : [],
          pairingCode: typeof raw.pairingCode === "string" ? raw.pairingCode : "",
          boundChatId: raw.boundChatId ?? null,
          modelProvider: raw.modelProvider ?? null,
          modelId: raw.modelId ?? null,
          projectKey: name.replace(/\.json$/, ""),
          hasSecret,
          sessionId: session?.sessionId ?? null,
          updatedAt: raw.updatedAt ?? new Date().toISOString(),
        });
      } catch { /* ignore corrupt files */ }
    }
  } catch { /* ignore */ }
  return results;
}

export function isUserAllowed(config: ProjectImConfig, userId: string): boolean {
  return config.allowedUsers.length === 0 || config.allowedUsers.includes(userId);
}

export function pairUserIfCodeMatches(
  config: ProjectImConfig,
  cwd: string,
  userId: string,
  message: string,
): { config: ProjectImConfig; paired: boolean; reply: string } {
  if (config.pairingCode && message.trim() === config.pairingCode) {
    const updated = { ...config, allowedUsers: [...config.allowedUsers, userId] };
    writeProjectImConfig(cwd, updated);
    return { config: updated, paired: true, reply: `已授权。你现在可以与此 bot 交互了。` };
  }
  return { config, paired: false, reply: "" };
}

export function pairingInstructions(config: ProjectImConfig, projectLabel: string): string {
  if (!config.pairingCode) return `${projectLabel} 的 bot 尚未配置。`;
  return [
    `${projectLabel} 的 bot 需要授权。`,
    `发送配对码 ${config.pairingCode} 即可。`,
  ].join(" ");
}
