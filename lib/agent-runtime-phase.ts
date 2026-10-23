export type AgentRuntimePhase = "idle" | "waiting_model" | "streaming" | "running_tools" | "compacting";

export type AgentPhase =
  | { kind: "waiting_model" }
  | { kind: "running_tools"; tools: Array<{ id: string; name: string; args?: string; progress?: string }> }
  | null;

export interface AgentRuntimeState {
  phase?: AgentRuntimePhase;
  activeTools?: Array<{ id: string; name: string }>;
  isStreaming?: boolean;
}

export function agentPhaseFromRuntimeState(state: AgentRuntimeState | null | undefined): AgentPhase {
  if (state?.phase === "running_tools") {
    return {
      kind: "running_tools",
      tools: (state.activeTools ?? []).map((tool) => ({ id: tool.id, name: tool.name })),
    };
  }
  if (state?.phase === "streaming" || state?.phase === "compacting" || state?.phase === "idle") {
    return null;
  }
  return { kind: "waiting_model" };
}
