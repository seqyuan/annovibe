export interface ExplicitPlanModeState {
  enabled: boolean;
  updatedAt: number;
}

declare global {
  // Shared between the RPC wrapper and the in-process plan-mode extension.
  var __annovibePlanModeStates: Map<string, ExplicitPlanModeState> | undefined;
}

function getStore(): Map<string, ExplicitPlanModeState> {
  if (!globalThis.__annovibePlanModeStates) {
    globalThis.__annovibePlanModeStates = new Map();
  }
  return globalThis.__annovibePlanModeStates;
}

export function setExplicitPlanMode(sessionId: string, enabled: boolean): void {
  getStore().set(sessionId, { enabled, updatedAt: Date.now() });
}

export function getExplicitPlanMode(sessionId: string): ExplicitPlanModeState | undefined {
  return getStore().get(sessionId);
}

export function clearExplicitPlanMode(sessionId: string): void {
  getStore().delete(sessionId);
}
