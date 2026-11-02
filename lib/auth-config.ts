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

/**
 * Whether the Host allow-list gate must be enforced for this request.
 *
 * ADR-0005. The list exists to stop DNS rebinding, and rebinding only pays off
 * when the victim's browser already holds a credential it can be tricked into
 * using. With a password set:
 *
 * - the session cookie is `HttpOnly; SameSite=Lax` and scoped to the host the
 *   operator logged in on, so the rebound page (its own hostname) never sees it;
 * - what an unauthenticated caller can still reach is the `public` class only
 *   (`/login`, `/api/auth/login`, `/api/auth/status`, see `lib/api-auth.ts`);
 * - password guessing is limited to 10 failures/hour globally, then a 30 minute
 *   lockout (`lib/auth-rate-limit.ts`), which lands on the real operator's IP.
 *
 * So the list buys almost nothing while making every custom domain a 403 until
 * the operator finds `ANNOVIBE_ALLOWED_HOSTS`. Without a password it is the
 * only gate there is — that path keeps it unconditionally, and an explicit
 * allow-list (`-H host`, `ANNOVIBE_ALLOWED_HOSTS`, `ANNOVIBE_HOSTNAME`) always
 * wins so a deliberate setup is never loosened by this default.
 *
 * @param state - the auth config state for this request.
 * @param explicitHostAllowList - `hasExplicitHostAllowList()` from `lib/request-security.ts`.
 * @returns whether `Host` must be allow-listed (403 otherwise).
 */
export function hostAllowListRequired(state: AuthConfigState, explicitHostAllowList: boolean): boolean {
  // A broken config could mean “password gone”: fail closed and keep the gate.
  if (state.kind === "invalid") return true;
  if (explicitHostAllowList) return true;
  return !(state.kind === "ok" && state.enabled && state.passwordHash);
}
