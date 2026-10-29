/**
 * API credential classification and sidecar credential detection.
 *
 * ADR-0004 / docs/plans/2026-10-25-api-auth-hardening.md:
 * a request's trust level is NEVER derived from the `Host` header, the request
 * URL hostname, or `X-Forwarded-For`. Those are attacker-controlled. Only three
 * credentials count:
 *
 *  - session cookie  (browser)
 *  - gateway bearer  (IM gateway child process, verified by the route itself)
 *  - internal token  (supervisor / local sidecars, `ANNOVIBE_INTERNAL_TOKEN`)
 *
 * This module must stay runtime-neutral (no `node:fs`, no `node:crypto`) so the
 * proxy/middleware layer can import it.
 */

export type ApiAccessClass = "public" | "internal" | "gateway" | "memory" | "session";

/**
 * Paths that never require a credential. Keep this list minimal: every entry is
 * reachable by an unauthenticated client.
 */
const PUBLIC_PATHS = new Set([
  "/login",
  "/icon.svg",
  "/favicon.ico",
  "/api/auth/login",
  "/api/auth/status",
]);

/**
 * Exact paths owned by the IM gateway. They carry `Authorization: Bearer …`
 * and each route calls `verifyGatewayToken()` before doing any work — the proxy
 * only lets them through so a cookie-less sidecar is not rejected here.
 * Exact matches only: a prefix rule would leak the channel to
 * `/api/im/turn-anything`.
 */
const GATEWAY_PATHS = new Set([
  "/api/im/turn",
  "/api/im/cancel",
  "/api/im/projects",
]);

/**
 * Same algorithm as `constantTimeEqual` in lib/auth-token.ts. Kept local on
 * purpose: `npm test` runs modules through `node --experimental-strip-types`,
 * which cannot resolve extensionless relative *value* imports between lib
 * modules (type-only imports are erased and fine).
 */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function stripTrailingSlashes(pathname: string): string {
  if (!pathname) return "/";
  let end = pathname.length;
  while (end > 1 && pathname[end - 1] === "/") end -= 1;
  return pathname.slice(0, end);
}

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Single source of truth for "what credential does this path need".
 * Unknown API paths fall through to `session` (fail closed).
 */
export function classifyApiPath(pathname: string): ApiAccessClass {
  const path = stripTrailingSlashes(pathname);
  if (PUBLIC_PATHS.has(path)) return "public";
  if (matchesPrefix(path, "/api/internal")) return "internal";
  if (GATEWAY_PATHS.has(path)) return "gateway";
  if (matchesPrefix(path, "/api/memory")) return "memory";
  return "session";
}

/** True when the request carries a well-formed `Authorization: Bearer <token>`. */
export function hasBearerCredential(req: Pick<Request, "headers">): boolean {
  const header = req.headers.get("authorization")?.trim();
  if (!header) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return Boolean(match?.[1]?.trim());
}

/**
 * True when the request carries the supervisor's internal token.
 * An unset/blank `ANNOVIBE_INTERNAL_TOKEN` never matches.
 */
export function hasInternalToken(req: Pick<Request, "headers">): boolean {
  const expected = process.env.ANNOVIBE_INTERNAL_TOKEN?.trim();
  if (!expected) return false;
  const provided = req.headers.get("x-annovibe-internal-token")?.trim();
  if (!provided) return false;
  return constantTimeEqual(provided, expected);
}

/**
 * Null when the internal token matches. 401 when the caller did not present
 * the configured secret, 403 when a token was presented and it is wrong.
 */
export function internalTokenFailureStatus(req: Pick<Request, "headers">): 401 | 403 | null {
  if (hasInternalToken(req)) return null;
  const provided = req.headers.get("x-annovibe-internal-token")?.trim();
  const configured = Boolean(process.env.ANNOVIBE_INTERNAL_TOKEN?.trim());
  return configured && provided ? 403 : 401;
}

export const __testing = { PUBLIC_PATHS, GATEWAY_PATHS };
