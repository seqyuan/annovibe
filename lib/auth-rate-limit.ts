/**
 * Sliding-window rate limiter for login attempts.
 *
 * Two independent counters:
 *   - per-client: 5 failures in 5 minutes → 15 minute lockout
 *   - global: 10 failures in 1 hour → 30 minute lockout
 *
 * The lock is applied on the thresholding failure and clears the
 * corresponding sliding window once the lock starts. State is
 * process-local. Restart resets counters — acceptable for a
 * single-user web app where lockouts are short-lived.
 */

interface Counter {
  failures: number[];
  lockedUntil: number;
}

const IP_WINDOW_MS = 5 * 60 * 1000;
const IP_THRESHOLD = 5;
const IP_LOCKOUT_MS = 15 * 60 * 1000;

const GLOBAL_WINDOW_MS = 60 * 60 * 1000;
const GLOBAL_THRESHOLD = 10;
const GLOBAL_LOCKOUT_MS = 30 * 60 * 1000;

const ipState = new Map<string, Counter>();
const globalCounter: Counter = { failures: [], lockedUntil: 0 };
const TRUST_PROXY_HEADERS_PATTERN = /^(1|true|yes|on)$/i;

function ensureCounter(): Counter {
  return { failures: [], lockedUntil: 0 };
}

function prune(counter: Counter, now: number, windowMs: number): void {
  while (counter.failures.length > 0 && now - counter.failures[0] > windowMs) {
    counter.failures.shift();
  }
}

function checkCounter(counter: Counter, now: number, windowMs: number): boolean {
  prune(counter, now, windowMs);
  if (counter.lockedUntil > now) return false;
  if (counter.lockedUntil !== 0) counter.lockedUntil = 0;
  return true;
}

function recordFailure(counter: Counter, now: number, windowMs: number, threshold: number, lockoutMs: number): void {
  prune(counter, now, windowMs);
  counter.failures.push(now);
  if (counter.failures.length >= threshold) {
    counter.lockedUntil = now + lockoutMs;
    counter.failures = [];
  }
}

function persistIpCounter(clientKey: string, counter: Counter): void {
  if (counter.failures.length === 0 && counter.lockedUntil === 0) {
    ipState.delete(clientKey);
    return;
  }
  ipState.set(clientKey, counter);
}

function stripWrappingQuotes(value: string): string {
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function isIpLike(value: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(value) || value.includes(":");
}

function normalizeIpToken(value: string): string | null {
  let token = stripWrappingQuotes(value.trim());
  if (!token || token.toLowerCase() === "unknown") return null;

  if (token.startsWith("[")) {
    const end = token.indexOf("]");
    if (end > 0) token = token.slice(1, end);
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(token)) {
    token = token.slice(0, token.lastIndexOf(":"));
  }

  const zoneIndex = token.indexOf("%");
  if (zoneIndex >= 0) token = token.slice(0, zoneIndex);

  return isIpLike(token) ? token : null;
}

function parseForwardedHeader(value: string): string | null {
  const firstHop = value.split(",")[0]?.trim();
  if (!firstHop) return null;
  for (const part of firstHop.split(";")) {
    const [key, rawValue] = part.split("=", 2);
    if (key?.trim().toLowerCase() !== "for" || !rawValue) continue;
    return normalizeIpToken(rawValue);
  }
  return null;
}

function parseTrustedProxyIp(headers: Headers): string | null {
  const forwarded = headers.get("forwarded");
  if (forwarded) {
    const parsed = parseForwardedHeader(forwarded);
    if (parsed) return parsed;
  }

  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) {
    const parsed = normalizeIpToken(forwardedFor.split(",")[0] ?? "");
    if (parsed) return parsed;
  }

  const realIp = headers.get("x-real-ip");
  if (realIp) {
    const parsed = normalizeIpToken(realIp);
    if (parsed) return parsed;
  }

  return null;
}

function trustProxyHeaders(): boolean {
  return TRUST_PROXY_HEADERS_PATTERN.test(process.env.ANNOVIBE_TRUST_PROXY_HEADERS ?? "");
}

export interface LoginClientInfo {
  rateLimitKey: string;
  auditIp?: string;
}

export function getLoginClientInfo(req: Request): LoginClientInfo {
  if (!trustProxyHeaders()) {
    return { rateLimitKey: "direct-client" };
  }

  const trustedIp = parseTrustedProxyIp(req.headers);
  if (!trustedIp) {
    return { rateLimitKey: "trusted-proxy:unknown" };
  }

  return {
    rateLimitKey: `ip:${trustedIp}`,
    auditIp: trustedIp,
  };
}

export function checkLoginAllowed(clientKey: string): boolean {
  const now = Date.now();

  // Global lock
  if (!checkCounter(globalCounter, now, GLOBAL_WINDOW_MS)) {
    return false;
  }

  // Per-client lock
  const counter = ipState.get(clientKey) ?? ensureCounter();
  const allowed = checkCounter(counter, now, IP_WINDOW_MS);
  persistIpCounter(clientKey, counter);
  return allowed;
}

export function recordLoginFailure(clientKey: string): void {
  const now = Date.now();
  const counter = ipState.get(clientKey) ?? ensureCounter();
  recordFailure(counter, now, IP_WINDOW_MS, IP_THRESHOLD, IP_LOCKOUT_MS);
  persistIpCounter(clientKey, counter);

  recordFailure(globalCounter, now, GLOBAL_WINDOW_MS, GLOBAL_THRESHOLD, GLOBAL_LOCKOUT_MS);
}

export function recordLoginSuccess(clientKey: string): void {
  // Clear failures for this client on success.
  ipState.delete(clientKey);
  const now = Date.now();
  prune(globalCounter, now, GLOBAL_WINDOW_MS);
  if (globalCounter.lockedUntil !== 0 && globalCounter.lockedUntil <= now) {
    globalCounter.lockedUntil = 0;
  }
}
