import { NextResponse } from "next/server";
import { getTOTPConfig, isTOTPEnabled, isProxyHeaderTrusted, setTOTPRequireMode, setTOTPTrustedNetworks, startTOTPSetup, activateTOTP, disableTOTP } from "@/lib/auth";
import { generateTOTPSecret, getTOTPUri, verifyTOTP, generateRecoveryCodes } from "@/lib/auth-totp";
import { logAuthEvent } from "@/lib/auth-audit";
import { apiErrorResponse } from "@/lib/api-error";

/** GET /api/auth/totp/status — return current TOTP status (no secret) */
export async function GET() {
  const config = getTOTPConfig();
  return NextResponse.json({
    status: config?.status ?? "disabled",
    enabled: isTOTPEnabled(),
    requireMode: config?.requireMode ?? "always",
    trustedNetworks: config?.trustedNetworks ?? ["127.0.0.0/8", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
    // `untrusted` mode can only skip TOTP when the client IP is known, which
    // requires a trusted reverse proxy. The UI warns when this is false.
    proxyHeaderTrusted: isProxyHeaderTrusted(),
  });
}

/** POST /api/auth/totp/setup — generate a new secret and return QR URI */
export async function POST(req: Request) {
  try {
    const { action } = await req.json().catch(() => ({}));

    if (action === "setup") {
      // Step 1: generate secret and return QR URI
      const secret = generateTOTPSecret();
      startTOTPSetup(secret);
      const uri = getTOTPUri(secret, "AnnoVibe", "AnnoVibe");
      return NextResponse.json({ secret, uri });
    }

    if (action === "verify-setup") {
      // Step 2: verify TOTP code and activate
      const config = getTOTPConfig();
      if (!config || config.status !== "pending") {
        return NextResponse.json({ error: "No pending TOTP setup" }, { status: 400 });
      }
      const { code } = await req.json() as { code?: string };
      if (!code || !/^\d{6}$/.test(code)) {
        return NextResponse.json({ error: "6-digit verification code required" }, { status: 400 });
      }
      const valid = await verifyTOTP(config.secret, code);
      if (!valid) {
        logAuthEvent("totp_verify_fail");
        return NextResponse.json({ error: "Invalid verification code" }, { status: 401 });
      }
      // Generate recovery codes
      const { codes: recoveryCodes, hashes } = generateRecoveryCodes();
      activateTOTP(hashes);
      return NextResponse.json({ success: true, recoveryCodes });
    }

    if (action === "disable") {
      // Disable TOTP (requires valid TOTP code)
      const config = getTOTPConfig();
      if (!config || config.status !== "enabled") {
        return NextResponse.json({ error: "TOTP is not enabled" }, { status: 400 });
      }
      const { code } = await req.json() as { code?: string };
      if (!code || !/^\d{6}$/.test(code)) {
        return NextResponse.json({ error: "6-digit verification code required" }, { status: 400 });
      }
      const valid = await verifyTOTP(config.secret, code);
      if (!valid) {
        logAuthEvent("totp_verify_fail");
        return NextResponse.json({ error: "Invalid verification code" }, { status: 401 });
      }
      disableTOTP();
      return NextResponse.json({ success: true });
    }

    if (action === "get-recovery-codes") {
      // Return existing recovery codes (only during setup)
      const config = getTOTPConfig();
      return NextResponse.json({
        recoveryCodesLeft: config?.recoveryCodes?.length ?? 0,
      });
    }

    if (action === "set-require-mode") {
      const { requireMode } = await req.json() as { requireMode?: string };
      if (requireMode !== "always" && requireMode !== "untrusted") {
        return NextResponse.json({ error: "Invalid requireMode. Use 'always' or 'untrusted'" }, { status: 400 });
      }
      setTOTPRequireMode(requireMode);
      return NextResponse.json({ success: true });
    }

    if (action === "set-trusted-networks") {
      const { trustedNetworks } = await req.json() as { trustedNetworks?: string[] };
      if (!Array.isArray(trustedNetworks)) {
        return NextResponse.json({ error: "trustedNetworks must be an array of CIDR strings" }, { status: 400 });
      }
      setTOTPTrustedNetworks(trustedNetworks);
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/auth/totp" });
  }
}
