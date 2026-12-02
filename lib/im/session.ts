/**
 * IM session lifecycle — manages AgentSessionWrapper instances for WeCom bots.
 */
import type { AgentSessionWrapper } from "../rpc-manager.ts";
import { getRpcSession, startRpcSession } from "../rpc-manager.ts";
import { resolveSessionPath } from "../session-reader.ts";
import {
  readProjectImConfig,
  readProjectImSession,
  writeProjectImSession,
  clearProjectImSession,
} from "./config.ts";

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

export function readProjectImModelInfo(cwd: string): { provider: string; modelId: string } | null {
  const config = readProjectImConfig(cwd);
  const provider = config?.modelProvider?.trim();
  const modelId = config?.modelId?.trim();
  if (!provider || !modelId) return null;
  return { provider, modelId };
}

export async function applyProjectImModel(cwd: string, session: AgentSessionWrapper): Promise<void> {
  const modelInfo = readProjectImModelInfo(cwd);
  if (!modelInfo) return;
  await session.send({ type: "set_model", provider: modelInfo.provider, modelId: modelInfo.modelId });
}

export async function resolveImSessionForProject(cwd: string): Promise<{ sessionId: string }> {
  const stored = readProjectImSession(cwd);

  if (stored?.sessionId) {
    // Quick path: live session in registry — reuse it (still apply model in case it drifted)
    const liveSession = getRpcSession(stored.sessionId);
    if (liveSession?.isAlive()) {
      await applyProjectImModel(cwd, liveSession).catch(() => undefined);
      return { sessionId: liveSession.sessionId };
    }

    // Dead session: try to resume from file
    const sessionFile = await resolveSessionPath(stored.sessionId);
    if (sessionFile) {
      const { session, realSessionId } = await startRpcSession(stored.sessionId, sessionFile, cwd, undefined, "im");
      if (!session.isBusy()) {
        await applyProjectImModel(cwd, session).catch(() => undefined);
      }
      writeProjectImSession(cwd, realSessionId);
      return { sessionId: realSessionId };
    }

    // Session file no longer exists — clear stale record so next start is clean
    clearProjectImSession(cwd);
  }

  const { session, realSessionId } = await startRpcSession(
    `__im__${Date.now()}`,
    "",
    cwd,
    undefined,
    "im",
  );

  await applyProjectImModel(cwd, session).catch(() => undefined);
  writeProjectImSession(cwd, realSessionId);
  return { sessionId: realSessionId };
}
