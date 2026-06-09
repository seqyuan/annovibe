import { NextResponse } from "next/server";
import { verifyPassword, createAuthTokenFromConfig, getAuthCookieHeader } from "@/lib/auth";
import { checkLoginAllowed, recordLoginFailure, recordLoginSuccess } from "@/lib/auth-rate-limit";
import { logAuthEvent } from "@/lib/auth-audit";

export async function POST(req: Request) {
  try {
    const { password } = await req.json() as { password?: string };
    if (!password || typeof password !== "string") {
      return NextResponse.json({ error: "Password required" }, { status: 400 });
    }

    const clientIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
      ?? req.headers.get("x-real-ip")
      ?? "unknown";

    if (!checkLoginAllowed(clientIp)) {
      logAuthEvent("login_rate_limited", clientIp);
      return NextResponse.json({ error: "Too many login attempts. Try again later." }, { status: 429 });
    }

    if (!verifyPassword(password)) {
      recordLoginFailure(clientIp);
      logAuthEvent("login_fail", clientIp);
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }

    recordLoginSuccess(clientIp);
    logAuthEvent("login_success", clientIp);

    const token = await createAuthTokenFromConfig();
    const response = NextResponse.json({ success: true });
    response.headers.set("Set-Cookie", getAuthCookieHeader(token));
    return response;
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
