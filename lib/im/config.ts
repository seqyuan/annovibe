/**
 * Project IM configuration management.
 *
 * Config:        <cwd>/.annovibe/im.json          (per-project; holds the pairing code,
 *                                                 so `.annovibe/` is gitignored, and it is
 *                                                 written 0600)
 * Secrets:       ~/.pi/agent/im-secrets/<sha1>.json
 * Sessions:      ~/.pi/agent/im-sessions/<sha1>.json
 * Gateway state: ~/.pi/agent/im/gateway.json
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from "fs";
import { writeFileAtomicSync, writePrivateFileAtomicSync } from "../atomic-file.ts";
import { dirname, join } from "path";
import { randomBytes } from "crypto";
import { listProjects } from "../projects.ts";
import {
  encodeProjectKey,
  getProjectImConfigPath,
  getImSecretsPath,
  getImSessionPath,
  getImGatewayStatePath,
  getLegacyImConfigPath,
  getLegacyImSessionPath,
} from "./paths.ts";

export type ImChannel = "wecom";

export interface ProjectImConfig {
  enabled: boolean;
  channel: ImChannel;
  botId: string;
  requireMentionInGroup: boolean;
  allowedUsers: string[];
  pairingCode: string;
  boundChatId?: string | null;
  modelProvider?: string | null;
  modelId?: string | null;
  updatedAt?: string;
}

export interface ProjectImSecrets {
  botSecret: string;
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

/** Full config + secrets for gateway consumption. */
export interface ImGatewayProjectConfig extends Omit<ProjectImPublicConfig, "hasSecret"> {
  botSecret: string;
  hasSecret: true;
}

// ── Helpers ──────────────────────────────────────────────────────────

function readJsonFile<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJsonFile(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // 原子写：这些文件是「读全文 → 改一处 → 整份覆盖」，`writeFileSync` 先截断再写，
  // 进程死在中途就留下半份 JSON —— `readJsonFile()` 会把它当「没有配置」，
  // 项目 IM 绑定与配对状态就这样静默消失（同一类缺陷见 lib/session-reparent.ts）。
  // 凭据文件走 `writePrivateJsonFile`，差别只在权限位由谁保证 —— 这里显式给 0600：
  // `im.json` 里有 pairing code（能把自己绑进项目的凭据），`im-session.json` 里有内部
  // session id，两者都不该是 umask 决定的 0644。
  writeFileAtomicSync(path, JSON.stringify(value, null, 2), 0o600);
}

/**
 * Same as writeJsonFile, but for files that carry credentials
 * (`im/gateway.json` bearer token, `im-secrets/*.json` bot secrets):
 * temp-file + rename + 0600 so the umask never decides.
 */
function writePrivateJsonFile(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(path, JSON.stringify(value, null, 2));
}

function generatePairingCode(): string {
  const chars = "0123456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function normalizeOptionalString(value: unknown, fallback?: string | null): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || null;
}

// ── Migration ───────────────────────────────────────────────────────

/**
 * Try to migrate config from legacy path (~/.pi/agent/im/<sha256_slice>.json)
 * to new project-directory path (<cwd>/.annovibe/im.json).
 * Also migrates botSecret to the separate secrets file.
 */
function tryMigrateFromLegacy(cwd: string): { config: ProjectImConfig | null; secret: string | null } {
  const legacyConfigPath = getLegacyImConfigPath(cwd);
  if (!existsSync(legacyConfigPath)) return { config: null, secret: null };

  const raw = readJsonFile<Record<string, unknown>>(legacyConfigPath);
  if (!raw) return { config: null, secret: null };

  const secret = typeof raw.botSecret === "string" ? raw.botSecret.trim() : null;

  const config: ProjectImConfig = {
    enabled: raw.enabled === true,
    channel: raw.channel === "wecom" ? "wecom" : "wecom",
    botId: typeof raw.botId === "string" ? raw.botId.trim() : "",
    requireMentionInGroup: raw.requireMentionInGroup === true,
    allowedUsers: Array.isArray(raw.allowedUsers)
      ? raw.allowedUsers.filter((u): u is string => typeof u === "string" && u.trim().length > 0)
      : [],
    pairingCode: typeof raw.pairingCode === "string" && raw.pairingCode.trim()
      ? raw.pairingCode.trim()
      : generatePairingCode(),
    boundChatId: normalizeOptionalString(raw.boundChatId, null),
    modelProvider: normalizeOptionalString(raw.modelProvider, null),
    modelId: normalizeOptionalString(raw.modelId, null),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  };

  try {
    // Write config to new location (without secret)
    writeJsonFile(getProjectImConfigPath(cwd), config);
    // Write secret to separate file
    if (secret) {
      writePrivateJsonFile(getImSecretsPath(cwd), { botSecret: secret });
    }
    // Remove legacy config file
    unlinkSync(legacyConfigPath);
    // Migrate session if exists
    const legacySessionPath = getLegacyImSessionPath(cwd);
    if (existsSync(legacySessionPath)) {
      const sessionData = readJsonFile<ProjectImSession>(legacySessionPath);
      if (sessionData?.sessionId) {
        writeJsonFile(getImSessionPath(cwd), sessionData);
      }
      unlinkSync(legacySessionPath);
    }
  } catch {
    // Migration failed — return what we read, caller will write to new path next time
  }

  return { config, secret };
}

// ── Config CRUD ─────────────────────────────────────────────────────

export function readProjectImConfig(cwd: string): ProjectImConfig | null {
  const trimmed = cwd.trim();
  if (!trimmed) return null;

  // Try new path first
  const configPath = getProjectImConfigPath(trimmed);
  if (existsSync(configPath)) {
    const raw = readJsonFile<Partial<ProjectImConfig>>(configPath);
    if (raw) {
      return {
        enabled: raw.enabled === true,
        channel: raw.channel === "wecom" ? "wecom" : "wecom",
        botId: typeof raw.botId === "string" ? raw.botId.trim() : "",
        requireMentionInGroup: raw.requireMentionInGroup === true,
        allowedUsers: Array.isArray(raw.allowedUsers)
          ? raw.allowedUsers.filter((u): u is string => typeof u === "string" && u.trim().length > 0)
          : [],
        pairingCode: typeof raw.pairingCode === "string" && raw.pairingCode.trim()
          ? raw.pairingCode.trim()
          : generatePairingCode(),
        boundChatId: normalizeOptionalString(raw.boundChatId, null),
        modelProvider: normalizeOptionalString(raw.modelProvider, null),
        modelId: normalizeOptionalString(raw.modelId, null),
        updatedAt: raw.updatedAt ?? new Date().toISOString(),
      };
    }
  }

  // Try migration from legacy
  const migrated = tryMigrateFromLegacy(trimmed);
  return migrated.config;
}

export function readProjectImSecrets(cwd: string): ProjectImSecrets | null {
  const trimmed = cwd.trim();
  if (!trimmed) return null;

  // Try new secrets path
  const secretsPath = getImSecretsPath(trimmed);
  const secrets = readJsonFile<ProjectImSecrets>(secretsPath);
  if (secrets?.botSecret?.trim()) return secrets;

  // Try migration
  const migrated = tryMigrateFromLegacy(trimmed);
  if (migrated.secret) return { botSecret: migrated.secret };

  return null;
}

export function writeProjectImConfig(cwd: string, patch: Partial<ProjectImConfig>): ProjectImConfig {
  const trimmed = cwd.trim();
  const existing = readProjectImConfig(trimmed);
  const base = existing ?? {
    enabled: false,
    channel: "wecom" as const,
    botId: "",
    requireMentionInGroup: true,
    allowedUsers: [],
    pairingCode: generatePairingCode(),
  };

  const next: ProjectImConfig = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : base.enabled,
    channel: patch.channel === "wecom" ? "wecom" : base.channel,
    botId: typeof patch.botId === "string" ? patch.botId.trim() : base.botId,
    requireMentionInGroup: typeof patch.requireMentionInGroup === "boolean"
      ? patch.requireMentionInGroup
      : base.requireMentionInGroup,
    allowedUsers: Array.isArray(patch.allowedUsers)
      ? patch.allowedUsers.filter((u): u is string => typeof u === "string" && u.trim().length > 0)
      : base.allowedUsers,
    pairingCode: typeof patch.pairingCode === "string" && patch.pairingCode.trim()
      ? patch.pairingCode.trim().toUpperCase()
      : base.pairingCode,
    boundChatId: patch.boundChatId === null || typeof patch.boundChatId === "string"
      ? (patch.boundChatId === null ? null : (patch.boundChatId as string).trim() || null)
      : base.boundChatId,
    modelProvider: normalizeOptionalString(patch.modelProvider, base.modelProvider),
    modelId: normalizeOptionalString(patch.modelId, base.modelId),
    updatedAt: new Date().toISOString(),
  };

  writeJsonFile(getProjectImConfigPath(trimmed), next);

  // Clean up legacy if it still exists
  const legacyPath = getLegacyImConfigPath(trimmed);
  if (existsSync(legacyPath)) {
    try { unlinkSync(legacyPath); } catch { /* ignore */ }
    const legacySessionPath = getLegacyImSessionPath(trimmed);
    try { if (existsSync(legacySessionPath)) unlinkSync(legacySessionPath); } catch { /* ignore */ }
  }

  return next;
}

export function writeProjectImSecrets(cwd: string, botSecret: string): ProjectImSecrets {
  const secrets = { botSecret: botSecret.trim() };
  writePrivateJsonFile(getImSecretsPath(cwd.trim()), secrets);

  // Clean up legacy
  const legacyPath = getLegacyImConfigPath(cwd.trim());
  if (existsSync(legacyPath)) {
    try { unlinkSync(legacyPath); } catch { /* ignore */ }
  }

  return secrets;
}

export function deleteProjectImConfig(cwd: string): void {
  const trimmed = cwd.trim();
  const files = [
    getProjectImConfigPath(trimmed),
    getImSecretsPath(trimmed),
    getImSessionPath(trimmed),
    getLegacyImConfigPath(trimmed),
    getLegacyImSessionPath(trimmed),
  ];
  for (const file of files) {
    try { if (existsSync(file)) unlinkSync(file); } catch { /* ignore */ }
  }
}

export function clearProjectImSecrets(cwd: string): void {
  const path = getImSecretsPath(cwd.trim());
  if (existsSync(path)) writeFileAtomicSync(path, "{}");
}

// ── Session ─────────────────────────────────────────────────────────

export function readProjectImSession(cwd: string): ProjectImSession | null {
  return readJsonFile<ProjectImSession>(getImSessionPath(cwd.trim()));
}

export function writeProjectImSession(cwd: string, sessionId: string): ProjectImSession {
  const session = { sessionId, updatedAt: new Date().toISOString() };
  writeJsonFile(getImSessionPath(cwd.trim()), session);
  return session;
}

export function clearProjectImSession(cwd: string): boolean {
  const path = getImSessionPath(cwd.trim());
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}

// ── Gateway state ───────────────────────────────────────────────────

export function readGatewayState(): ImGatewayState | null {
  return readJsonFile<ImGatewayState>(getImGatewayStatePath());
}

export function writeGatewayState(state: ImGatewayState): void {
  writePrivateJsonFile(getImGatewayStatePath(), state);
}

export function ensureImGatewayToken(): string {
  const state = readGatewayState() ?? {};
  if (state.token?.trim()) return state.token.trim();
  const token = randomBytes(24).toString("hex");
  writeGatewayState({ ...state, token });
  return token;
}

// ── Listing ─────────────────────────────────────────────────────────

export function toPublicImConfig(cwd: string, config: ProjectImConfig): ProjectImPublicConfig {
  const secrets = readProjectImSecrets(cwd);
  const session = readProjectImSession(cwd);
  return {
    ...config,
    cwd,
    projectKey: encodeProjectKey(cwd),
    hasSecret: Boolean(secrets?.botSecret?.trim()),
    sessionId: session?.sessionId ?? null,
  };
}

export function toGatewayImProject(cwd: string, config: ProjectImConfig): ImGatewayProjectConfig | null {
  const botSecret = readProjectImSecrets(cwd)?.botSecret?.trim() ?? "";
  if (!botSecret) return null;
  const session = readProjectImSession(cwd);
  return {
    ...config,
    cwd,
    projectKey: encodeProjectKey(cwd),
    hasSecret: true,
    sessionId: session?.sessionId ?? null,
    botSecret,
  };
}

export async function listProjectImConfigs(): Promise<ProjectImPublicConfig[]> {
  const results: ProjectImPublicConfig[] = [];
  const seen = new Set<string>();

  // 1. Scan project directories for .annovibe/im.json
  const projects = await listProjects({ includeHidden: true });
  for (const project of projects) {
    const cwd = project.cwd.trim().replace(/[\\/]+$/, "");
    if (!cwd || seen.has(cwd)) continue;
    seen.add(cwd);
    const config = readProjectImConfig(cwd);
    if (config?.enabled) {
      results.push(toPublicImConfig(cwd, config));
    }
  }

  // 2. Also scan legacy flat dir for projects not yet registered
  const { getAgentDir } = await import("@earendil-works/pi-coding-agent");
  const legacyDir = join(getAgentDir(), "im");
  try {
    for (const name of readdirSync(legacyDir)) {
      if (!name.endsWith(".json") || name.endsWith("-session.json") || name === "gateway.json") continue;
      const configPath = join(legacyDir, name);
      try {
        const raw = JSON.parse(readFileSync(configPath, "utf-8")) as Record<string, unknown>;
        if (raw.enabled !== true) continue;
        const cwdFromFile = typeof raw.cwd === "string" ? raw.cwd.trim() : "";
        const cwd = cwdFromFile || "";
        if (!cwd || seen.has(cwd)) continue;
        seen.add(cwd);

        // This is a legacy entry — migrate and add
        const config = readProjectImConfig(cwd);
        if (config?.enabled) {
          results.push(toPublicImConfig(cwd, config));
        }
      } catch { /* ignore corrupt */ }
    }
  } catch { /* dir doesn't exist */ }

  return results;
}

export function listEnabledImGatewayProjects(): ImGatewayProjectConfig[] {
  const projects = listRegisteredProjectCwds();
  const results: ImGatewayProjectConfig[] = [];

  for (const cwd of projects) {
    const config = readProjectImConfig(cwd);
    if (!config?.enabled || !config.botId) continue;
    const project = toGatewayImProject(cwd, config);
    if (project) results.push(project);
  }

  return results;
}

function listRegisteredProjectCwds(): string[] {
  const agentDir = (() => {
    try {
      // Dynamic require for pi-coding-agent
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pi = require("@earendil-works/pi-coding-agent") as { getAgentDir: () => string };
      return pi.getAgentDir();
    } catch {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const os = require("os") as typeof import("os");
      return join(os.homedir(), ".pi", "agent");
    }
  })();
  const cwds = new Set<string>();

  // Read the main project registry (annovibe-projects.json)
  const registryPath = join(agentDir, "annovibe-projects.json");
  if (existsSync(registryPath)) {
    try {
      const raw = JSON.parse(readFileSync(registryPath, "utf-8")) as { projects?: Record<string, { cwd?: string }> };
      for (const [key, value] of Object.entries(raw.projects ?? {})) {
        const cwd = (typeof value?.cwd === "string" ? value.cwd : key).trim().replace(/[\\/]+$/, "");
        if (cwd) cwds.add(cwd);
      }
    } catch { /* ignore */ }
  }

  // Also scan legacy
  const legacyDir = join(agentDir, "im");
  if (existsSync(legacyDir)) {
    try {
      for (const name of readdirSync(legacyDir)) {
        if (!name.endsWith(".json") || name.endsWith("-session.json") || name === "gateway.json") continue;
        try {
          const raw = JSON.parse(readFileSync(join(legacyDir, name), "utf-8")) as { cwd?: string };
          if (typeof raw.cwd === "string" && raw.cwd.trim()) {
            cwds.add(raw.cwd.trim().replace(/[\\/]+$/, ""));
          }
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  return [...cwds];
}

// ── Auth helpers ────────────────────────────────────────────────────

export function isUserAllowed(config: ProjectImConfig, userId: string): boolean {
  const normalized = userId.trim();
  if (!normalized) return false;
  if (config.allowedUsers.length === 0) return false;
  return config.allowedUsers.some((entry) => entry.trim() === normalized);
}

export function pairUserIfCodeMatches(
  config: ProjectImConfig,
  cwd: string,
  userId: string,
  message: string,
): { config: ProjectImConfig; paired: boolean; reply?: string } {
  const trimmed = message.trim().toUpperCase();
  const code = config.pairingCode.trim().toUpperCase();
  if (trimmed === code || trimmed === `PAIR ${code}`) {
    if (isUserAllowed(config, userId)) {
      return { config, paired: true, reply: "已授权。你现在可以与此 bot 交互了。" };
    }
    const updated = writeProjectImConfig(cwd, {
      allowedUsers: [...config.allowedUsers, userId.trim()],
    });
    return { config: updated, paired: true, reply: "已授权。你现在可以与此 bot 交互了。" };
  }
  return { config, paired: false };
}

export function pairingInstructions(config: ProjectImConfig, projectLabel: string): string {
  if (!config.pairingCode) return `${projectLabel} 的 bot 尚未配置。`;
  return [
    `${projectLabel} 的 bot 需要授权。`,
    `发送配对码 ${config.pairingCode} 即可。`,
  ].join(" ");
}

export function projectNameFromCwd(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

export { encodeProjectKey } from "./paths.ts";

export { getImGatewayStatePath as getGatewayStatePath } from "./paths.ts";
