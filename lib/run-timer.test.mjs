import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { nextRunStartedAt } = await import("./run-timer.ts");

test("prompt_admitted starts a null clock and a later agent_start keeps it", () => {
  const admitted = nextRunStartedAt(null, { type: "prompt_admitted" }, 1_000);
  assert.equal(admitted, 1_000);
  const started = nextRunStartedAt(admitted, { type: "agent_start" }, 5_000);
  assert.equal(started, 1_000);
});

test("agent_start starts the clock when nothing has started it", () => {
  assert.equal(nextRunStartedAt(null, { type: "agent_start" }, 2_000), 2_000);
});

test("agent_settled and a final agent_end clear the clock", () => {
  assert.equal(nextRunStartedAt(1_000, { type: "agent_settled" }, 9_000), null);
  assert.equal(nextRunStartedAt(1_000, { type: "agent_end", willRetry: false }, 9_000), null);
  assert.equal(nextRunStartedAt(1_000, { type: "agent_end" }, 9_000), null);
  assert.equal(nextRunStartedAt(null, { type: "agent_settled" }, 9_000), null);
});

test("a retrying agent_end and unrelated events leave the clock alone", () => {
  assert.equal(nextRunStartedAt(1_000, { type: "agent_end", willRetry: true }, 9_000), 1_000);
  assert.equal(nextRunStartedAt(1_000, { type: "message_update" }, 9_000), 1_000);
  assert.equal(nextRunStartedAt(null, { type: "message_update" }, 9_000), null);
});

test("the hook applies the helper with a functional update and does not clear the leaf pin", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const hook = readFileSync(join(root, "hooks/useAgentSession.ts"), "utf8");
  const start = hook.indexOf("const handleAgentEvent = useCallback");
  const end = hook.indexOf("const sid = sessionIdRef.current;", start);
  const head = hook.slice(start, end);
  assert.match(head, /setRunStartedAt\(\(current\) => nextRunStartedAt\(/);
  assert.equal(head.includes("branchLeafPinRef"), false);
  assert.equal(head.includes('setRunStartedAt(Date.now())'), false);
});
