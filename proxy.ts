import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifyAuthToken, getCookieName, COOKIE_NAME, LEGACY_COOKIE_NAME } from "@/lib/auth-token";
import {
  hasExplicitHostAllowList,
  isApiRequestHostAllowed,
  isApiRequestOriginAllowed,
  shouldCheckApiRequestOrigin,
} from "@/lib/request-security";
import { classifyApiPath, hasBearerCredential, hasInternalToken } from "@/lib/api-auth";
import {
  AUTH_CONFIG_INVALID_MESSAGE,
  decideProxyAuth,
  hostAllowListRequired,
  readAuthConfigState,
} from "@/lib/auth-config";

/**
 * Hosts already reported as “allowed without being listed” (ADR-0005).
 *
 * One line per host, capped: a scanner sending random `Host` values must not be
 * able to fill the log. The cap is per process; a restart re-arms it.
 */
const warnedUnlistedHosts = new Set<string>();
const MAX_WARNED_UNLISTED_HOSTS = 20;

function logUnlistedHostAllowed(host: string | null): void {
  if (!host) return;
  const safe = host.replace(/[^\w.:[\]-]+/g, "?").slice(0, 100);
  if (warnedUnlistedHosts.has(safe) || warnedUnlistedHosts.size >= MAX_WARNED_UNLISTED_HOSTS) return;
  warnedUnlistedHosts.add(safe);
  console.warn(
    `[auth] Host「${safe}」未在白名单里，但密码已启用 → 放行。`
    + "（ADR-0005：Host 白名单只对无密码模式强制；设置 ANNOVIBE_ALLOWED_HOSTS / ANNOVIBE_HOSTNAME 可恢复强制。）",
  );
}

function untrustedRequest(isApiRequest: boolean): NextResponse {
  if (isApiRequest) return NextResponse.json({ error: "Untrusted request" }, { status: 403 });
  return new NextResponse("Untrusted request", { status: 403 });
}

/**
 * Credential policy (ADR-0004):
 *
 *   public   -> no credential
 *   internal -> supervisor/internal token, else session cookie
 *   gateway  -> gateway bearer (route re-verifies), else session cookie
 *   memory   -> internal token, else session cookie
 *   session  -> session cookie only
 *
 * Trust is never inferred from Host / URL hostname / X-Forwarded-For. See
 * lib/api-auth.ts for the path table.
 *
 * An unreadable web-auth.json fail-closes protected routes. Public paths
 * (login page, /api/auth/login, /api/auth/status) stay reachable so the
 * operator can see that the config is broken instead of an open LAN.
 *
 * Host gate vs Origin gate (ADR-0005):
 * - Origin is always enforced for browser requests — it is the CSRF gate.
 * - Host allow-list is the anti-rebinding gate, and it is enforced **only when
 *   nothing else stops an unauthenticated caller**: no password (`web-auth.json`
 *   missing / `enabled: false`), an unreadable config, or an explicit allow-list
 *   (`-H host` / `ANNOVIBE_ALLOWED_HOSTS`). With a password set, custom domains
 *   work with no configuration and the residual surface is the `public` class,
 *   whose only write path is a rate-limited password guess.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isApiRequest = pathname === "/api" || pathname.startsWith("/api/");

  // Host/Origin validation runs before authentication: it protects the
  // password-disabled LAN workflow too, and it is also the CSRF gate for the
  // bearer/internal sidecar channels below. The two gates are evaluated
  // separately because only the **Host** one is conditional (ADR-0005); the
  // Origin gate is never relaxed.
  //
  // The auth state is read here because the Host gate's strength depends on it:
  // with a password set, an unauthenticated caller gets 401 instead of 403, and
  // the rebinding gate no longer buys anything (see `hostAllowListRequired`).
  const state = readAuthConfigState();

  const originAllowed = !isApiRequest
    || !shouldCheckApiRequestOrigin(request)
    || isApiRequestOriginAllowed(request);
  if (!originAllowed) return untrustedRequest(isApiRequest);

  const explicitHosts = hasExplicitHostAllowList();
  const hostGateRequired = hostAllowListRequired(state, explicitHosts);
  if (!isApiRequestHostAllowed(request)) {
    if (hostGateRequired) return untrustedRequest(isApiRequest);
    logUnlistedHostAllowed(request.headers.get("host"));
  }

  const access = classifyApiPath(pathname);
  const gate = decideProxyAuth(access, state);

  if (gate.action === "unavailable") {
    const detail = state.kind === "invalid" ? state.error : "unreadable auth config";
    console.error(`[auth] web-auth.json is invalid: ${detail}`);
    if (isApiRequest) {
      return NextResponse.json({ error: AUTH_CONFIG_INVALID_MESSAGE }, { status: 503 });
    }
    return new NextResponse(AUTH_CONFIG_INVALID_MESSAGE, { status: 503 });
  }

  if (gate.action === "allow") return NextResponse.next();

  if (access === "internal" && hasInternalToken(request)) return NextResponse.next();
  if (access === "gateway" && hasBearerCredential(request)) return NextResponse.next();
  if (access === "memory" && hasInternalToken(request)) return NextResponse.next();

  const token = request.cookies.get(getCookieName())?.value
    ?? request.cookies.get(COOKIE_NAME)?.value
    ?? request.cookies.get(LEGACY_COOKIE_NAME)?.value;
  if (token && await verifyAuthToken(token, gate.passwordHash)) {
    return NextResponse.next();
  }

  if (isApiRequest) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const loginUrl = new URL("/login", request.url);
  const redirect = `${pathname}${search}`;
  if (redirect !== "/") loginUrl.searchParams.set("redirect", redirect);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|public).*)",
  ],
};
