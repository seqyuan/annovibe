import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifyAuthToken, getCookieName, COOKIE_NAME, LEGACY_COOKIE_NAME } from "@/lib/auth-token";
import { isApiRequestAllowed, isApiRequestHostAllowed } from "@/lib/request-security";
import { classifyApiPath, hasBearerCredential, hasInternalToken } from "@/lib/api-auth";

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

function isAuthEnabled(config: AuthConfig | null): config is AuthConfig & { passwordHash: string } {
  return config?.enabled !== false && !!config?.passwordHash;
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
  if (access === "public") return NextResponse.next();

  const authConfig = getAuthConfig();

  // No password configured: documented open-LAN workflow. Host/Origin still apply.
  if (!isAuthEnabled(authConfig)) return NextResponse.next();

  if (access === "internal" && hasInternalToken(request)) return NextResponse.next();
  if (access === "gateway" && hasBearerCredential(request)) return NextResponse.next();
  if (access === "memory" && hasInternalToken(request)) return NextResponse.next();

  const token = request.cookies.get(getCookieName())?.value
    ?? request.cookies.get(COOKIE_NAME)?.value
    ?? request.cookies.get(LEGACY_COOKIE_NAME)?.value;
  if (token && await verifyAuthToken(token, authConfig.passwordHash)) {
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
