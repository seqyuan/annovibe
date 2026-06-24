/**
 * TOTP (Time-based One-Time Password) support for two-factor authentication.
 *
 * Uses otplib v13 with @noble/* crypto and @scure/base for base32.
 * Generates 6-digit codes that rotate every 30 seconds (RFC 6238).
 */

import { TOTP, NobleCryptoPlugin, ScureBase32Plugin } from "otplib";
import { hashSync, compareSync } from "bcryptjs";

// Lazy singleton — created once per process so randomBytes work properly
let _totpInstance: TOTP | null = null;

function getTOTP(): TOTP {
  if (!_totpInstance) {
    const crypto = new NobleCryptoPlugin();
    const base32 = new ScureBase32Plugin();
    _totpInstance = new TOTP({ crypto, base32 });
  }
  return _totpInstance;
}

/** Generate a new cryptographically random TOTP secret (Base32). */
export function generateTOTPSecret(): string {
  return getTOTP().generateSecret();
}

/** Build an otpauth:// URI for the QR code. */
export function getTOTPUri(secret: string, label: string, issuer = "AnnoVibe"): string {
  return getTOTP().toURI({ secret, label, issuer });
}

/** Verify a TOTP code against a secret. Returns `true` if valid. */
export async function verifyTOTP(secret: string, code: string): Promise<boolean> {
  try {
    // Allow ±1 window (previous, current, next step) for clock drift
    const result = await getTOTP().verify(code, { secret, epochTolerance: 1 });
    return result.valid;
  } catch {
    return false;
  }
}

/** Hash recovery codes with bcrypt (same cost as password, 10 rounds). */
export function hashRecoveryCode(code: string): string {
  return hashSync(code, 10);
}

/** Verify a recovery code against a list of hashed codes. Returns the matched hash (for removal). */
export function verifyRecoveryCode(code: string, hashedCodes: string[]): string | null {
  for (const hash of hashedCodes) {
    if (compareSync(code, hash)) return hash;
  }
  return null;
}

/** Generate a set of 8 human-readable recovery codes and their bcrypt hashes. */
export function generateRecoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes: string[] = [];
  // Generate 8 codes, each 3 groups of 4 hex chars: XXXX-XXXX-XXXX
  for (let i = 0; i < 8; i++) {
    const bytes = new Uint8Array(6);
    globalThis.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    codes.push(`${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`);
  }
  return { codes, hashes: codes.map(hashRecoveryCode) };
}
