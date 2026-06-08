import { randomUUID } from "crypto";

export interface ReplayEntry {
  token: string;
  scriptPath: string;
  outputDir: string;
  language: "r" | "python";
  saveTargetKind: "object" | "device" | null;
  expiresAt: number;
}

const TOKEN_TTL_MS = 30 * 60 * 1000;
const tokenStore = new Map<string, ReplayEntry>();

// Cleanup expired tokens every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of tokenStore) {
    if (now > entry.expiresAt) tokenStore.delete(token);
  }
}, 5 * 60 * 1000);

export function issueReplayToken(context: {
  scriptPath: string;
  outputDir: string;
  language: "r" | "python";
  saveTargetKind: "object" | "device" | null;
}): string {
  const token = randomUUID().replace(/-/g, "").slice(0, 24);
  tokenStore.set(token, {
    ...context,
    token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
  });
  return token;
}

export function resolveReplayToken(token: string): ReplayEntry | null {
  const entry = tokenStore.get(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    tokenStore.delete(token);
    return null;
  }
  return entry;
}
