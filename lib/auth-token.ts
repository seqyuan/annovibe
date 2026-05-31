export const COOKIE_NAME = "annovibe-auth";
export const LEGACY_COOKIE_NAME = "pidex-auth";
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days

function getSecret(): string {
  return process.env.ANNOVIBE_AUTH_SECRET ?? process.env.PIDEX_AUTH_SECRET ?? "annovibe-default-secret";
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

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let ok = 0;
  for (let i = 0; i < a.length; i++) ok |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return ok === 0;
}

export async function createAuthToken(secret?: string): Promise<string> {
  const key = secret ?? getSecret();
  const payload = `${Date.now()}:${randomHex(16)}`;
  const sig = await hmacHex(key, payload);
  return `${payload}:${sig}`;
}

export async function verifyAuthToken(token: string, secret?: string): Promise<boolean> {
  try {
    const key = secret ?? getSecret();
    const parts = token.split(":");
    const sig = parts.pop();
    const payload = parts.join(":");
    if (!sig || !payload) return false;
    const expected = await hmacHex(key, payload);
    return constantTimeEqual(sig, expected);
  } catch {
    return false;
  }
}

export function getAuthCookieHeader(token: string): string {
  return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}`;
}

export function getClearCookieHeader(): string {
  return `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export function getClearLegacyCookieHeader(): string {
  return `${LEGACY_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}
