import { NextResponse } from "next/server";
import { getTOTPConfig, isTOTPEnabled, setTOTPRequireMode, setTOTPTrustedNetworks, startTOTPSetup, activateTOTP, disableTOTP, consumeRecoveryCode } from "@/lib/auth";
import { generateTOTPSecret, getTOTPUri, verifyTOTP, generateRecoveryCodes, verifyRecoveryCode } from "@/lib/auth-totp";
import { logAuthEvent } from "@/lib/auth-audit";

/** GET /api/auth/totp/status — return current TOTP status (no secret) */
export async function GET() {
  const config = getTOTPConfig();
  return NextResponse.json({
    status: config?.status ?? "disabled",
    enabled: isTOTPEnabled(),
    requireMode: config?.requireMode ?? "always",
    trustedNetworks: config?.trustedNetworks ?? ["127.0.0.0/8", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
  });
}

/** POST /api/auth/totp/setup — generate a new secret and return QR URI */
export async function POST(req: Request) {
  try {
    const { action } = await req.json().catch(() => ({}));

    if (action === "check-recovery") {
      // Verify a recovery code during login
      const { recoveryCode } = await req.json() as { recoveryCode?: string };
      if (!recoveryCode) {
        return NextResponse.json({ error: "Recovery code required" }, { status: 400 });
      }
      const config = getTOTPConfig();
      if (!config?.recoveryCodes?.length) {
        return NextResponse.json({ error: "No recovery codes available" }, { status: 400 });
      }
      const matchedHash = verifyRecoveryCode(recoveryCode, config.recoveryCodes);
      if (!matchedHash) {
        logAuthEvent("totp_verify_fail");
        return NextResponse.json({ error: "Invalid recovery code" }, { status: 401 });
      }
      // Consume the recovery code
      consumeRecoveryCode(matchedHash);
      return NextResponse.json({ success: true });
    }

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
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
