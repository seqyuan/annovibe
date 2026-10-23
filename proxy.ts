import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifyAuthToken, getCookieName, COOKIE_NAME, LEGACY_COOKIE_NAME } from "@/lib/auth-token";
import { isApiRequestAllowed, isApiRequestHostAllowed } from "@/lib/request-security";

interface AuthConfig {
  passwordHash?: string;
  enabled?: boolean;
}

function getAuthConfig(): AuthConfig | null {
  try {
    const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
    const authFile = join(agentDir, "web-auth.json");
    if (!existsSync(authFile)) return null;
    return JSON.parse(readFileSync(authFile, "utf8")) as AuthConfig;
  } catch {
    return null;
  }
}

function isPublicPath(pathname: string): boolean {
  return pathname === "/login" ||
    pathname === "/icon.svg" ||
    pathname === "/favicon.ico" ||
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/status" ||
    pathname === "/api/debug-models";
}

function isLocalHostRequest(request: NextRequest): boolean {
  const hostname = request.nextUrl.hostname.toLowerCase();
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return true;
  const host = (request.headers.get("host") ?? "").split(":")[0]?.toLowerCase() ?? "";
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/** Sidecar processes (IM gateway, memory MCP) call these from the same machine without browser cookies. */
function isLocalSidecarApiPath(pathname: string): boolean {
  return pathname.startsWith("/api/im/")
    || pathname.startsWith("/api/memory/");
}

function isAuthEnabled(config: AuthConfig | null): config is AuthConfig & { passwordHash: string } {
  return config?.enabled !== false && !!config?.passwordHash;
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isApiRequest = pathname === "/api" || pathname.startsWith("/api/");

  // Host/Origin validation runs before authentication: it protects the
  // password-disabled LAN workflow too. See lib/request-security.ts.
  const trustedRequest = isApiRequest
    ? isApiRequestAllowed(request)
    : isApiRequestHostAllowed(request);
  if (!trustedRequest) {
    if (isApiRequest) {
      return NextResponse.json({ error: "Untrusted request" }, { status: 403 });
    }
    return new NextResponse("Untrusted request", { status: 403 });
  }

  const authConfig = getAuthConfig();

  if (!isAuthEnabled(authConfig)) return NextResponse.next();
  if (isPublicPath(pathname)) return NextResponse.next();
  if (isLocalHostRequest(request) && isLocalSidecarApiPath(pathname)) return NextResponse.next();

  const token = request.cookies.get(getCookieName())?.value
    ?? request.cookies.get(COOKIE_NAME)?.value
    ?? request.cookies.get(LEGACY_COOKIE_NAME)?.value;
  if (token && await verifyAuthToken(token, authConfig.passwordHash)) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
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
