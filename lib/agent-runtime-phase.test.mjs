import assert from "node:assert/strict";
import test from "node:test";

const { agentPhaseFromRuntimeState } = await import("./agent-runtime-phase.ts");

test("restores active tools after switching back to a running session", () => {
  assert.deepEqual(agentPhaseFromRuntimeState({
    phase: "running_tools",
    activeTools: [
      { id: "tool-1", name: "bash" },
      { id: "tool-2", name: "read" },
    ],
  }), {
    kind: "running_tools",
    tools: [
      { id: "tool-1", name: "bash" },
      { id: "tool-2", name: "read" },
    ],
  });
});

test("does not label model output or compaction as waiting", () => {
  assert.equal(agentPhaseFromRuntimeState({ phase: "streaming" }), null);
  assert.equal(agentPhaseFromRuntimeState({ phase: "compacting" }), null);
  assert.equal(agentPhaseFromRuntimeState({ phase: "idle" }), null);
});

test("uses waiting as the compatibility fallback for older runtime state", () => {
  assert.deepEqual(agentPhaseFromRuntimeState(undefined), { kind: "waiting_model" });
  assert.deepEqual(agentPhaseFromRuntimeState({ phase: "waiting_model" }), { kind: "waiting_model" });
});
