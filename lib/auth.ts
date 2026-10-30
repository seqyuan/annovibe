import { existsSync, mkdirSync } from "fs";
import { hashSync, compareSync } from "bcryptjs";
import { authConfigPath, readAuthConfigState, resolveAgentDir } from "./auth-config";
import { createAuthToken, verifyAuthToken } from "./auth-token";
import { validatePassword } from "./auth-password-policy";
import { logAuthEvent } from "./auth-audit";
import { writePrivateFileAtomicSync } from "./atomic-file";

// Re-export token functions
export { createAuthToken, verifyAuthToken, getAuthCookieHeader, getClearCookieHeader, getClearLegacyCookieHeader, getCookieName, COOKIE_NAME, LEGACY_COOKIE_NAME } from "./auth-token";

// ---------- TOTP types ----------

export type TOTPStatus = "disabled" | "pending" | "enabled";

export type TOTPRequireMode = "always" | "untrusted";

export interface TOTPConfig {
  secret: string;               // Base32-encoded TOTP secret
  status: TOTPStatus;
  recoveryCodes?: string[];     // bcrypt hashes of unused recovery codes
  requireMode?: TOTPRequireMode; // "always" = require TOTP everywhere; "untrusted" = skip on trusted nets
  trustedNetworks?: string[];   // CIDR blocks considered trusted (e.g. ["127.0.0.0/8", "10.0.0.0/8"])
}

// ---------- Auth config ----------

interface AuthConfig {
  passwordHash: string;
  enabled: boolean;
  totp?: TOTPConfig;
}

function getAgentDir(): string {
  return resolveAgentDir();
}

function getAuthFile(): string {
  return authConfigPath();
}

/**
 * Parsed config when the file is readable. `missing` and `invalid` both yield
 * null. That null is not permission to skip auth: proxy and login treat
 * `kind: "invalid"` as fail-closed via `readAuthConfigState()`.
 */
function storedAuthConfig(): AuthConfig | null {
  const state = readAuthConfigState();
  if (state.kind !== "ok") return null;
  return state.config as AuthConfig;
}

/**
 * web-auth.json holds the bcrypt hash and the TOTP secret. Write it atomically
 * with 0600 so the process umask can never widen it, and so a crash mid-write
 * cannot leave a truncated config (which would silently disable auth).
 */
function saveAuthConfig(config: AuthConfig): void {
  const dir = getAgentDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(getAuthFile(), JSON.stringify(config, null, 2));
}

// ---------- Password ----------

/**
 * True only when web-auth.json parsed and password auth is on.
 * An unreadable file returns false here. That must not be used as the proxy
 * gate — `kind: "invalid"` fail-closes everywhere except public auth routes.
 */
export function isAuthEnabled(): boolean {
  const state = readAuthConfigState();
  return state.kind === "ok" && state.enabled;
}

/** Hash a plaintext password */
export function hashPassword(password: string): string {
  return hashSync(password, 10);
}

/** Verify password against stored hash */
export function verifyPassword(password: string): boolean {
  const config = storedAuthConfig();
  if (!config?.passwordHash) return false;
  return compareSync(password, config.passwordHash);
}

/** Set or change the password */
export function setPassword(password: string): string | null {
  const policy = validatePassword(password);
  if (!policy.valid) return policy.errors[0] ?? "Invalid password";
  const config = storedAuthConfig();
  saveAuthConfig({
    passwordHash: hashPassword(password),
    enabled: true,
    totp: config?.totp, // preserve TOTP config
  });
  logAuthEvent("password_changed");
  return null;
}

/** Disable password auth */
export function disableAuth(): void {
  try {
    const state = readAuthConfigState();
    if (state.kind !== "ok") return;
    const config = state.config as AuthConfig;
    config.enabled = false;
    saveAuthConfig(config);
    logAuthEvent("auth_disabled");
  } catch { /* ignore */ }
}

// ---------- Auth token ----------

/**
 * Auth secret for token signing, derived from the stored password hash.
 * Empty when no password is configured — `createAuthToken` refuses to sign
 * with an empty secret, and `verifyAuthToken` refuses to validate.
 */
export function getAuthSecret(): string {
  const config = storedAuthConfig();
  return config?.passwordHash ?? "";
}

/** Create auth token using the stored password hash as secret */
export function createAuthTokenFromConfig(): Promise<string> {
  return createAuthToken(getAuthSecret());
}

// ---------- TOTP config ----------

/** Get current TOTP configuration */
export function getTOTPConfig(): TOTPConfig | null {
  const config = storedAuthConfig();
  return config?.totp ?? null;
}

/** Check if TOTP is enabled (status === "enabled") */
export function isTOTPEnabled(): boolean {
  const config = storedAuthConfig();
  return config?.totp?.status === "enabled";
}

// ---------- Client IP detection (for TOTP trust-check) ----------

const TRUST_PROXY_HEADERS_RE = /^(1|true|yes|on)$/i;

/** True when the operator declared that X-Forwarded-* come from a trusted proxy. */
export function isProxyHeaderTrusted(): boolean {
  return TRUST_PROXY_HEADERS_RE.test(process.env.ANNOVIBE_TRUST_PROXY_HEADERS ?? "");
}

function trustProxyHeaders(): boolean {
  return isProxyHeaderTrusted();
}

function stripWrappingQuotes(val: string): string {
  if ((val.startsWith("\"") && val.endsWith("\"")) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  }
  return val;
}

function isIpLike(val: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(val) || val.includes(":");
}

function normalizeIp(raw: string): string | null {
  let token = stripWrappingQuotes(raw.trim());
  if (!token || token.toLowerCase() === "unknown") return null;
  if (token.startsWith("[")) {
    const end = token.indexOf("]");
    if (end > 0) token = token.slice(1, end);
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(token)) {
    token = token.slice(0, token.lastIndexOf(":"));
  }
  const zone = token.indexOf("%");
  if (zone >= 0) token = token.slice(0, zone);
  return isIpLike(token) ? token : null;
}

/** Extract the real client IP from request headers (best-effort). */
export function getClientIp(req: Request): string | null {
  if (!trustProxyHeaders()) return null; // direct connection → can't determine real IP

  const forwarded = req.headers.get("forwarded");
  if (forwarded) {
    const firstHop = forwarded.split(",")[0]?.trim();
    if (firstHop) {
      for (const part of firstHop.split(";")) {
        const [k, v] = part.split("=", 2);
        if (k?.trim().toLowerCase() === "for" && v) {
          const ip = normalizeIp(v);
          if (ip) return ip;
        }
      }
    }
  }

  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const ip = normalizeIp(forwardedFor.split(",")[0] ?? "");
    if (ip) return ip;
  }

  const realIp = req.headers.get("x-real-ip");
  if (realIp) {
    const ip = normalizeIp(realIp);
    if (ip) return ip;
  }

  return null;
}

/** Convert IPv4 to a 32-bit integer for CIDR matching. Returns null for IPv6. */
function ip4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    const num = parseInt(part, 10);
    if (isNaN(num) || num < 0 || num > 255) return null;
    result = (result << 8) | num;
  }
  return result >>> 0;
}

/** Check if an IPv4 address is within a CIDR block. */
function ip4InCidr(ip: string, cidr: string): boolean {
  const [net, bitsStr] = cidr.split("/");
  const bits = parseInt(bitsStr ?? "32", 10);
  const ipInt = ip4ToInt(ip);
  const netInt = ip4ToInt(net);
  if (ipInt === null || netInt === null) return false;
  if (bits < 0 || bits > 32) return false;
  // Create a mask with the top `bits` bits set
  const mask = bits === 0 ? 0 : (~0) << (32 - bits);
  return (ipInt & mask) === (netInt & mask);
}

/** Check if an IP (v4 or v6) matches a CIDR. Full IPv6 CIDR matching not implemented — only exact /128 or ::1. */
function ipInCidr(ip: string, cidr: string): boolean {
  if (cidr.includes(":")) {
    // IPv6 — only exact match for now (loopback ::1, etc.)
    const [net, bitsStr] = cidr.split("/");
    const bits = parseInt(bitsStr ?? "128", 10);
    if (bits !== 128) return false; // subnet matching not implemented for v6
    return ip === net;
  }
  return ip4InCidr(ip, cidr);
}

/**
 * Check whether a client IP is considered "trusted" (i.e. TOTP can be skipped).
 *
 * An unknown IP is NOT trusted: without proxy headers we genuinely cannot tell
 * where the request came from, so `requireMode: "untrusted"` must fail closed
 * (ask for TOTP) instead of silently skipping the second factor for everyone.
 */
export function isIpTrusted(ip: string | null, trustedNetworks: string[]): boolean {
  if (!ip) return false;
  for (const cidr of trustedNetworks) {
    if (ipInCidr(ip, cidr)) return true;
  }
  return false;
}

/**
 * Determine whether TOTP should be required for this request.
 * Returns false if TOTP is disabled OR if requireMode is "untrusted" and the client IP is trusted.
 */
export function shouldRequireTOTP(req: Request): boolean {
  const config = storedAuthConfig();
  if (!config?.totp || config.totp.status !== "enabled") return false;
  if (config.totp.requireMode === "always" || !config.totp.requireMode) return true;
  // requireMode === "untrusted" — check IP
  const trusted = config.totp.trustedNetworks ?? ["127.0.0.0/8", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];
  const ip = getClientIp(req);
  return !isIpTrusted(ip, trusted);
}

/** Get TOTP secret (only if enabled) */
export function getTOTPSecret(): string | null {
  const config = storedAuthConfig();
  if (config?.totp?.status === "enabled" && config.totp.secret) {
    return config.totp.secret;
  }
  return null;
}

/** Save TOTP config. Merges with existing auth config. */
export function saveTOTPConfig(totp: TOTPConfig): void {
  const config = storedAuthConfig() ?? { passwordHash: "", enabled: true };
  config.totp = totp;
  saveAuthConfig(config);
}

/** Set TOTP to "pending" with a new secret (setup step 1). Preserves existing requireMode / trustedNetworks. */
export function startTOTPSetup(secret: string): void {
  const existing = getTOTPConfig();
  saveTOTPConfig({
    secret,
    status: "pending",
    requireMode: existing?.requireMode ?? "always",
    trustedNetworks: existing?.trustedNetworks,
  });
  logAuthEvent("totp_setup_started");
}

/** Activate TOTP after successful verification (setup step 2) */
export function activateTOTP(recoveryCodeHashes: string[]): void {
  const config = storedAuthConfig();
  if (!config?.totp?.secret) throw new Error("No pending TOTP setup");
  config.totp.status = "enabled";
  config.totp.recoveryCodes = recoveryCodeHashes;
  // Default requireMode if not set
  if (!config.totp.requireMode) config.totp.requireMode = "always";
  if (!config.totp.trustedNetworks) config.totp.trustedNetworks = ["127.0.0.0/8", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];
  saveAuthConfig(config);
  logAuthEvent("totp_enabled");
}

/** Update TOTP requireMode */
export function setTOTPRequireMode(mode: TOTPRequireMode): void {
  const config = storedAuthConfig();
  if (!config?.totp) return;
  config.totp.requireMode = mode;
  saveAuthConfig(config);
}

/** Update TOTP trustedNetworks */
export function setTOTPTrustedNetworks(networks: string[]): void {
  const config = storedAuthConfig();
  if (!config?.totp) return;
  config.totp.trustedNetworks = networks;
  saveAuthConfig(config);
}

/** Disable TOTP */
export function disableTOTP(): void {
  const config = storedAuthConfig();
  if (!config?.totp) return;
  delete config.totp;
  saveAuthConfig(config);
  logAuthEvent("totp_disabled");
}

/** Remove a used recovery code */
export function consumeRecoveryCode(codeHash: string): void {
  const config = storedAuthConfig();
  if (!config?.totp?.recoveryCodes) return;
  config.totp.recoveryCodes = config.totp.recoveryCodes.filter((h) => h !== codeHash);
  saveAuthConfig(config);
  logAuthEvent("recovery_code_used");
}

// ---------- Temp token (for two-step login) ----------

const TEMP_TOKEN_SECRET_SUFFIX = ":annovibe-temp-token";
const TEMP_TOKEN_MAX_AGE_MS = 2 * 60 * 1000; // 2 minutes

/** Create a short-lived temp token after password verification (pre-TOTP). */
export async function createTempToken(): Promise<string> {
  // No password hash → no secret. Signing with the bare suffix would make the
  // token forgeable by anyone, so refuse instead.
  const secret = getAuthSecret();
  if (!secret) throw new Error("Cannot create a temp token without a configured password");
  const token = await createAuthToken(secret + TEMP_TOKEN_SECRET_SUFFIX);
  // Prepend expiry for temp tokens
  return `t:${token}`;
}

/** Verify a temp token and check it hasn't expired. */
export async function verifyTempToken(tempToken: string): Promise<boolean> {
  if (!tempToken.startsWith("t:")) return false;
  const token = tempToken.slice(2);
  const secret = getAuthSecret();
  if (!secret) return false;

  if (!await verifyAuthToken(token, secret + TEMP_TOKEN_SECRET_SUFFIX)) return false;

  // Check expiry from the embedded timestamp in the token payload
  try {
    const parts = token.split(":");
    // Payload format: timestamp:randomHex:signature
    if (parts.length < 3) return false;
    const timestamp = parseInt(parts[0], 10);
    if (Date.now() - timestamp > TEMP_TOKEN_MAX_AGE_MS) return false;
  } catch {
    return false;
  }

  return true;
}
