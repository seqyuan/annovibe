/**
 * Lightweight JSONL audit log for auth events.
 *
 * Appends one JSON line per event to ~/.pi/agent/auth-audit.jsonl.
 * No rotation — acceptable for a single-user app.
 */

import { appendFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { homedir } from "os";

function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

function getAuditPath(): string {
  return join(getAgentDir(), "auth-audit.jsonl");
}

export type AuditAction =
  | "login_success"
  | "login_fail"
  | "login_rate_limited"
  | "password_changed"
  | "auth_disabled"
  | "totp_setup_started"
  | "totp_enabled"
  | "totp_disabled"
  | "totp_verify_fail"
  | "recovery_code_used";

export function logAuthEvent(action: AuditAction, ip?: string): void {
  try {
    const path = getAuditPath();
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

    const entry = {
      ts: new Date().toISOString(),
      ...(ip ? { ip } : {}),
      action,
    };

    appendFileSync(path, JSON.stringify(entry) + "\n");
  } catch {
    // audit log is best-effort — never crash on logging failure
  }
}
