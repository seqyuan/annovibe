import { NextResponse } from "next/server";
import { verifyPassword, createAuthTokenFromConfig, getAuthCookieHeader } from "@/lib/auth";
import { checkLoginAllowed, getLoginClientInfo, recordLoginFailure, recordLoginSuccess } from "@/lib/auth-rate-limit";
import { logAuthEvent } from "@/lib/auth-audit";

export async function POST(req: Request) {
  try {
    const { password } = await req.json() as { password?: string };
    if (!password || typeof password !== "string") {
      return NextResponse.json({ error: "Password required" }, { status: 400 });
    }

    const { rateLimitKey, auditIp } = getLoginClientInfo(req);

    if (!checkLoginAllowed(rateLimitKey)) {
      logAuthEvent("login_rate_limited", auditIp);
      return NextResponse.json({ error: "Too many login attempts. Try again later." }, { status: 429 });
    }

    if (!verifyPassword(password)) {
      recordLoginFailure(rateLimitKey);
      logAuthEvent("login_fail", auditIp);
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }

    recordLoginSuccess(rateLimitKey);
    logAuthEvent("login_success", auditIp);

    const token = await createAuthTokenFromConfig();
    const response = NextResponse.json({ success: true });
    response.headers.set("Set-Cookie", getAuthCookieHeader(token));
    return response;
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
