import { readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import type { ApiAccessClass } from "./api-auth";

/** Shown on login and on fail-closed responses. Does not include filesystem details. */
export const AUTH_CONFIG_INVALID_MESSAGE =
  "Authentication configuration is invalid. Fix web-auth.json and try again.";

export interface AuthConfigFile {
  passwordHash?: string;
  enabled?: boolean;
  totp?: unknown;
}

export type AuthConfigState =
  | { kind: "missing" }
  | { kind: "invalid"; error: string }
  | { kind: "ok"; config: AuthConfigFile; enabled: boolean; passwordHash?: string };

export type ProxyAuthGate =
  | { action: "allow" }
  | { action: "unavailable" }
  | { action: "require-cookie"; passwordHash: string };

export function resolveAgentDir(agentDir?: string): string {
  const explicit = agentDir?.trim();
  if (explicit) return explicit;
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

export function authConfigPath(agentDir?: string): string {
  return join(resolveAgentDir(agentDir), "web-auth.json");
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && (error as { code?: unknown }).code === "ENOENT";
}

/**
 * A missing file is the documented open-LAN mode. Permission errors and other
 * read failures must not take that path — `existsSync` reports both as "no".
 */
export function authStateForReadError(error: unknown): AuthConfigState {
  if (isEnoent(error)) return { kind: "missing" };
  return { kind: "invalid", error: errorText(error) };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readAuthConfigState(agentDir?: string): AuthConfigState {
  const authFile = authConfigPath(agentDir);
  let raw: string;
  try {
    raw = readFileSync(authFile, "utf-8");
  } catch (error) {
    return authStateForReadError(error);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { kind: "invalid", error: errorText(error) };
  }

  if (!isPlainObject(parsed)) {
    return { kind: "invalid", error: "web-auth.json must be a JSON object" };
  }

  const rawHash = typeof parsed.passwordHash === "string" ? parsed.passwordHash : "";
  // Keep a real hash verbatim (including any accidental surrounding space) so
  // cookie verification still matches the file. Whitespace-only is empty.
  const passwordHash = rawHash.trim().length > 0 ? rawHash : undefined;
  // `enabled: true` with no hash is a hand-edited or corrupt file. Fail closed
  // instead of treating it as the documented open-LAN mode.
  if (parsed.enabled === true && !passwordHash) {
    return {
      kind: "invalid",
      error: "web-auth.json enables authentication without a password hash",
    };
  }
  const enabled = parsed.enabled !== false && !!passwordHash;
  return {
    kind: "ok",
    config: parsed as AuthConfigFile,
    enabled,
    passwordHash,
  };
}

export function authStatusFromState(state: AuthConfigState): { authEnabled: boolean; authConfigError: boolean } {
  if (state.kind === "invalid") return { authEnabled: true, authConfigError: true };
  if (state.kind === "ok") return { authEnabled: state.enabled, authConfigError: false };
  return { authEnabled: false, authConfigError: false };
}

/**
 * Proxy decision.
 *
 * Public paths (`/login`, `/api/auth/login`, `/api/auth/status`) stay up when
 * the file is unreadable so the operator can see the breakage. Every other
 * path fail-closes. Missing file and `enabled: false` stay open-LAN.
 * `enabled: true` without a password hash is `invalid` (see the reader).
 */
export function decideProxyAuth(access: ApiAccessClass, state: AuthConfigState): ProxyAuthGate {
  if (access === "public") return { action: "allow" };
  if (state.kind === "invalid") return { action: "unavailable" };
  if (state.kind === "ok" && state.enabled && state.passwordHash) {
    return { action: "require-cookie", passwordHash: state.passwordHash };
  }
  return { action: "allow" };
}
