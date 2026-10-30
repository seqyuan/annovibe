import { NextResponse } from "next/server";
import { verifyPassword, shouldRequireTOTP, getTOTPSecret, getTOTPConfig, createAuthTokenFromConfig, createTempToken, verifyTempToken, consumeRecoveryCode, getAuthCookieHeader } from "@/lib/auth";
import { AUTH_CONFIG_INVALID_MESSAGE, readAuthConfigState } from "@/lib/auth-config";
import { verifyTOTP, verifyRecoveryCode } from "@/lib/auth-totp";
import { checkLoginAllowed, getLoginClientInfo, recordLoginFailure, recordLoginSuccess } from "@/lib/auth-rate-limit";
import { logAuthEvent } from "@/lib/auth-audit";
import { apiErrorResponse } from "@/lib/api-error";

/**
 * Only mark the cookie `Secure` when TLS is actually in play. Setting it on the
 * documented LAN/HTTP workflow would make the login response unusable.
 */
function usesHttps(req: Request): boolean {
  if (process.env.ANNOVIBE_HTTPS === "1") return true;
  const proto = req.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim().toLowerCase();
  return proto === "https";
}

export async function POST(req: Request) {
  try {
    const authState = readAuthConfigState();
    if (authState.kind === "invalid") {
      console.error(`[auth] refusing login; web-auth.json is invalid: ${authState.error}`);
      return NextResponse.json({ error: AUTH_CONFIG_INVALID_MESSAGE }, { status: 503 });
    }

    const body = await req.json() as {
      password?: string;
      tempToken?: string;
      totpCode?: string;
      recoveryCode?: string;
    };

    const { rateLimitKey, auditIp } = getLoginClientInfo(req);

    if (!checkLoginAllowed(rateLimitKey)) {
      logAuthEvent("login_rate_limited", auditIp);
      return NextResponse.json({ error: "Too many login attempts. Try again later." }, { status: 429 });
    }

    // --- Step 1: Password verification ---
    if (body.password) {
      if (!verifyPassword(body.password)) {
        recordLoginFailure(rateLimitKey);
        logAuthEvent("login_fail", auditIp);
        return NextResponse.json({ error: "Invalid password" }, { status: 401 });
      }

      recordLoginSuccess(rateLimitKey);

      // If TOTP should be required for this request, return temp token for step 2
      if (shouldRequireTOTP(req)) {
        const tempToken = await createTempToken();
        return NextResponse.json({ step: "totp", tempToken });
      }

      // Otherwise, issue full auth token directly
      logAuthEvent("login_success", auditIp);
      const token = await createAuthTokenFromConfig();
      const response = NextResponse.json({ success: true });
      response.headers.set("Set-Cookie", getAuthCookieHeader(token, { secure: usesHttps(req) }));
      return response;
    }

    // --- Step 2: TOTP / Recovery Code verification ---
    if (body.tempToken) {
      if (!await verifyTempToken(body.tempToken)) {
        return NextResponse.json({ error: "Session expired. Please sign in again." }, { status: 401 });
      }

      const secret = getTOTPSecret();
      if (!secret) {
        return NextResponse.json({ error: "TOTP is not configured" }, { status: 400 });
      }

      // Try TOTP code
      if (body.totpCode && /^\d{6}$/.test(body.totpCode)) {
        const valid = await verifyTOTP(secret, body.totpCode);
        if (!valid) {
          recordLoginFailure(rateLimitKey);
          logAuthEvent("totp_verify_fail", auditIp);
          return NextResponse.json({ error: "Invalid verification code" }, { status: 401 });
        }

        logAuthEvent("login_success", auditIp);
        const token = await createAuthTokenFromConfig();
        const response = NextResponse.json({ success: true });
        response.headers.set("Set-Cookie", getAuthCookieHeader(token, { secure: usesHttps(req) }));
        return response;
      }

      // Try recovery code
      if (body.recoveryCode) {
        const config = getTOTPConfig();
        if (!config?.recoveryCodes?.length) {
          return NextResponse.json({ error: "No recovery codes available" }, { status: 400 });
        }
        const matchedHash = verifyRecoveryCode(body.recoveryCode, config.recoveryCodes);
        if (!matchedHash) {
          recordLoginFailure(rateLimitKey);
          logAuthEvent("totp_verify_fail", auditIp);
          return NextResponse.json({ error: "Invalid recovery code" }, { status: 401 });
        }
        consumeRecoveryCode(matchedHash);

        logAuthEvent("login_success", auditIp);
        const token = await createAuthTokenFromConfig();
        const response = NextResponse.json({ success: true, recoveryCodeUsed: true });
        response.headers.set("Set-Cookie", getAuthCookieHeader(token, { secure: usesHttps(req) }));
        return response;
      }

      return NextResponse.json({ error: "Verification code or recovery code required" }, { status: 400 });
    }

    return NextResponse.json({ error: "Password required" }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/auth/login" });
  }
}
