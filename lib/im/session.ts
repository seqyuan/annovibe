/**
 * IM session lifecycle — manages AgentSessionWrapper instances for WeCom bots.
 */
import { getRpcSession, startRpcSession } from "../rpc-manager";
import {
  readProjectImConfig,
  readProjectImSession,
  writeProjectImSession,
  clearProjectImSession,
} from "./config";

export async function resetProjectImSession(cwd: string): Promise<{
  cleared: boolean;
  previousSessionId: string | null;
}> {
  const stored = readProjectImSession(cwd);
  const previousSessionId = stored?.sessionId?.trim() || null;

  if (previousSessionId) {
    const session = getRpcSession(previousSessionId);
    if (session?.isAlive()) {
      session.destroy();
    }
  }

  const cleared = clearProjectImSession(cwd);
  return { cleared, previousSessionId };
}

export async function resolveImSessionForProject(cwd: string): Promise<{ sessionId: string }> {
  const stored = readProjectImSession(cwd);
  if (stored?.sessionId) {
    const session = getRpcSession(stored.sessionId);
    if (session?.isAlive()) {
      return { sessionId: stored.sessionId };
    }
  }

  // Create a new IM session
  const config = readProjectImConfig(cwd);
  const toolNames = config?.enabled ? undefined : undefined; // Use default tools for IM

  const { realSessionId } = await startRpcSession(
    `__im__${Date.now()}`,
    "",
    cwd,
    undefined,
    "im",
  );

  writeProjectImSession(cwd, realSessionId);
  return { sessionId: realSessionId };
}
