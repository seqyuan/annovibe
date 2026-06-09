import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { hashSync, compareSync } from "bcryptjs";
import { createAuthToken } from "./auth-token";
import { validatePassword } from "./auth-password-policy";
import { logAuthEvent } from "./auth-audit";

// Re-export token functions
export { createAuthToken, verifyAuthToken, getAuthCookieHeader, getClearCookieHeader, getClearLegacyCookieHeader, COOKIE_NAME, LEGACY_COOKIE_NAME } from "./auth-token";

interface AuthConfig {
  passwordHash: string;
  enabled: boolean;
}

function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

function getAuthFile(): string {
  return join(getAgentDir(), "web-auth.json");
}

function getAuthConfig(): AuthConfig | null {
  try {
    const authFile = getAuthFile();
    if (!existsSync(authFile)) return null;
    const raw = readFileSync(authFile, "utf-8");
    return JSON.parse(raw) as AuthConfig;
  } catch {
    return null;
  }
}

function saveAuthConfig(config: AuthConfig): void {
  const dir = getAgentDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(getAuthFile(), JSON.stringify(config, null, 2));
}

/** Check if password auth is enabled */
export function isAuthEnabled(): boolean {
  const config = getAuthConfig();
  return config?.enabled !== false && !!config?.passwordHash;
}

/** Hash a plaintext password */
export function hashPassword(password: string): string {
  return hashSync(password, 10);
}

/** Verify password against stored hash */
export function verifyPassword(password: string): boolean {
  const config = getAuthConfig();
  if (!config?.passwordHash) return false;
  return compareSync(password, config.passwordHash);
}

/** Set or change the password */
export function setPassword(password: string): string | null {
  const policy = validatePassword(password);
  if (!policy.valid) return policy.errors[0] ?? "Invalid password";
  saveAuthConfig({
    passwordHash: hashPassword(password),
    enabled: true,
  });
  logAuthEvent("password_changed");
  return null;
}

/** Disable password auth */
export function disableAuth(): void {
  try {
    const authFile = getAuthFile();
    if (existsSync(authFile)) {
      const raw = readFileSync(authFile, "utf-8");
      const config = JSON.parse(raw) as AuthConfig;
      config.enabled = false;
      saveAuthConfig(config);
      logAuthEvent("auth_disabled");
    }
  } catch { /* ignore */ }
}

/** Get the auth secret for token signing (derived from password hash) */
export function getAuthSecret(): string {
  const config = getAuthConfig();
  return config?.passwordHash ?? "annovibe-default-secret";
}

/** Create auth token using the stored password hash as secret */
export function createAuthTokenFromConfig(): Promise<string> {
  return createAuthToken(getAuthSecret());
}
