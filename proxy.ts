import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifyAuthToken, getCookieName, COOKIE_NAME, LEGACY_COOKIE_NAME } from "@/lib/auth-token";
import { isApiRequestAllowed, isApiRequestHostAllowed } from "@/lib/request-security";
import { classifyApiPath, hasBearerCredential, hasInternalToken } from "@/lib/api-auth";
import { AUTH_CONFIG_INVALID_MESSAGE, decideProxyAuth, readAuthConfigState } from "@/lib/auth-config";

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
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isApiRequest = pathname === "/api" || pathname.startsWith("/api/");

  // Host/Origin validation runs before authentication: it protects the
  // password-disabled LAN workflow too, and it is also the CSRF gate for the
  // bearer/internal sidecar channels below.
  const trustedRequest = isApiRequest
    ? isApiRequestAllowed(request)
    : isApiRequestHostAllowed(request);
  if (!trustedRequest) {
    if (isApiRequest) {
      return NextResponse.json({ error: "Untrusted request" }, { status: 403 });
    }
    return new NextResponse("Untrusted request", { status: 403 });
  }

  const access = classifyApiPath(pathname);
  const state = readAuthConfigState();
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
