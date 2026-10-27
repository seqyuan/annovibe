export const COOKIE_NAME = "annovibe-auth";
export const LEGACY_COOKIE_NAME = "pidex-auth";
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days
/**
 * Server-side token lifetime. The cookie `Max-Age` is only honoured by the
 * browser; without this check a copied token stayed valid until the password
 * changed. Kept equal to the cookie lifetime so behaviour is unchanged for
 * legitimate users.
 */
const TOKEN_MAX_AGE_MS = COOKIE_MAX_AGE * 1000;
/** Tolerate small forward clock skew (another machine issuing the timestamp). */
const TOKEN_FUTURE_SKEW_MS = 5 * 60 * 1000;

function getPort(): string {
  if (process.env.PORT) return process.env.PORT;
  // Fallback: parse from next CLI args (next start -p <port>)
  const argv = process.argv;
  for (let i = 0; i < argv.length; i++) {
    if ((argv[i] === "-p" || argv[i] === "--port") && i + 1 < argv.length) {
      return argv[i + 1];
    }
  }
  return "30141";
}

/** Cookie name scoped by port so multiple instances on the same host don't collide. */
export function getCookieName(): string {
  return `annovibe-auth-${getPort()}`;
}

function getLegacyCookieName(): string {
  return `pidex-auth-${getPort()}`;
}

/**
 * Optional operator override. Callers normally pass the password hash derived
 * from web-auth.json; there is deliberately no hard-coded fallback secret
 * anymore, because a known default makes every cookie forgeable.
 */
function environmentSecret(): string {
  return process.env.ANNOVIBE_AUTH_SECRET ?? process.env.PIDEX_AUTH_SECRET ?? "";
}

function randomHex(bytes: number): string {
  const data = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(data);
  return Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let ok = 0;
  for (let i = 0; i < a.length; i++) ok |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return ok === 0;
}

export async function createAuthToken(secret: string): Promise<string> {
  const key = secret || environmentSecret();
  if (!key) throw new Error("auth secret is not configured");
  const payload = `${Date.now()}:${randomHex(16)}`;
  const sig = await hmacHex(key, payload);
  return `${payload}:${sig}`;
}

export async function verifyAuthToken(token: string, secret: string, now = Date.now()): Promise<boolean> {
  try {
    const key = secret || environmentSecret();
    if (!key) return false;
    const parts = token.split(":");
    const sig = parts.pop();
    const payload = parts.join(":");
    if (!sig || !payload) return false;
    const expected = await hmacHex(key, payload);
    if (!constantTimeEqual(sig, expected)) return false;

    // Payload format: <issuedAtMs>:<random>
    const issuedAt = Number.parseInt(payload.split(":", 1)[0] ?? "", 10);
    if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) return false;
    const age = now - issuedAt;
    if (age > TOKEN_MAX_AGE_MS) return false;
    if (age < -TOKEN_FUTURE_SKEW_MS) return false;

    return true;
  } catch {
    return false;
  }
}

/**
 * Session cookie. `Secure` is opt-in: the documented local/LAN HTTP workflow
 * would lose every login if it were always set. Callers pass `secure` when the
 * operator declared HTTPS (`ANNOVIBE_HTTPS=1`) or a proxy terminated TLS.
 */
export function getAuthCookieHeader(token: string, options: { secure?: boolean } = {}): string {
  const secure = options.secure ? "; Secure" : "";
  return `${getCookieName()}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}${secure}`;
}

export function getClearCookieHeader(options: { secure?: boolean } = {}): string {
  const secure = options.secure ? "; Secure" : "";
  return `${getCookieName()}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

export function getClearLegacyCookieHeader(): string {
  return `${getLegacyCookieName()}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}
