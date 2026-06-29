/**
 * IM path utilities — centralized file paths for config, secrets, sessions.
 *
 * Config:     <cwd>/.annovibe/im.json        (per-project, safe to commit)
 * Secrets:    ~/.pi/agent/im-secrets/<sha1>.json  (botSecret, never in project dir)
 * Sessions:   ~/.pi/agent/im-sessions/<sha1>.json  (session id binding)
 * Gateway:    ~/.pi/agent/im/gateway.json     (gateway state)
 */
import { createHash } from "crypto";
import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export function encodeProjectKey(cwd: string): string {
  return createHash("sha1").update(cwd).digest("hex");
}

export function getProjectImConfigPath(cwd: string): string {
  return join(cwd, ".annovibe", "im.json");
}

export function getImSecretsPath(cwd: string): string {
  return join(getAgentDir(), "im-secrets", `${encodeProjectKey(cwd)}.json`);
}

export function getImSessionPath(cwd: string): string {
  return join(getAgentDir(), "im-sessions", `${encodeProjectKey(cwd)}.json`);
}

export function getImGatewayStatePath(): string {
  return join(getAgentDir(), "im", "gateway.json");
}

/**
 * Legacy config path — used during migration from the old flat-file layout.
 * Old: ~/.pi/agent/im/<sha256_slice>.json
 */
export function getLegacyImConfigPath(cwd: string): string {
  const legacyKey = createHash("sha256").update(cwd).digest("hex").slice(0, 16);
  return join(getAgentDir(), "im", `${legacyKey}.json`);
}

export function getLegacyImSessionPath(cwd: string): string {
  const legacyKey = createHash("sha256").update(cwd).digest("hex").slice(0, 16);
  return join(getAgentDir(), "im", `${legacyKey}-session.json`);
}
