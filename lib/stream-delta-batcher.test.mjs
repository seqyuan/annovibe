import assert from "node:assert/strict";
import test from "node:test";

const {
  DELTA_FLUSH_MS,
  MAX_PENDING_DELTAS,
  coalesceDeltaEvents,
  flushBeforeAgentEvent,
  flushBeforeStreamAction,
  planDeltaFlush,
} = await import("./stream-delta-batcher.ts");

test("documented constants", () => {
  assert.equal(DELTA_FLUSH_MS, 40);
  assert.equal(MAX_PENDING_DELTAS, 400);
});

test("an empty queue neither flushes nor arms a timer", () => {
  assert.deepEqual(
    planDeltaFlush({ pendingCount: 0, timerArmed: false }),
    { flushNow: false, armTimer: false, delayMs: 0 },
  );
});

test("the first delta arms the coalescing timer", () => {
  assert.deepEqual(
    planDeltaFlush({ pendingCount: 1, timerArmed: false }),
    { flushNow: false, armTimer: true, delayMs: DELTA_FLUSH_MS },
  );
});

test("further deltas leave an armed timer alone", () => {
  assert.deepEqual(
    planDeltaFlush({ pendingCount: 7, timerArmed: true }),
    { flushNow: false, armTimer: false, delayMs: DELTA_FLUSH_MS },
  );
});

test("a full queue forces an immediate flush", () => {
  assert.deepEqual(
    planDeltaFlush({ pendingCount: MAX_PENDING_DELTAS, timerArmed: true }),
    { flushNow: true, armTimer: false, delayMs: 0 },
  );
  assert.equal(planDeltaFlush({ pendingCount: MAX_PENDING_DELTAS + 5, timerArmed: false }).flushNow, true);
});

test("flushMs/maxPending can be overridden", () => {
  assert.deepEqual(
    planDeltaFlush({ pendingCount: 1, timerArmed: false, flushMs: 10, maxPending: 2 }),
    { flushNow: false, armTimer: true, delayMs: 10 },
  );
  assert.equal(
    planDeltaFlush({ pendingCount: 2, timerArmed: true, flushMs: 10, maxPending: 2 }).flushNow,
    true,
  );
});

test("only message_update may be applied with a pending batch", () => {
  assert.equal(flushBeforeAgentEvent("message_update"), false);
  for (const type of [
    "message_start",
    "message_end",
    "agent_settled",
    "agent_end",
    "prompt_error",
    "tool_execution_end",
    "bash_done",
    "compaction_end",
    "heartbeat",
  ]) {
    assert.equal(flushBeforeAgentEvent(type), true, type);
  }
});

test("only delta stream actions may be applied with a pending batch", () => {
  assert.equal(flushBeforeStreamAction("delta"), false);
  assert.equal(flushBeforeStreamAction("deltas"), false);
  for (const type of ["start", "end", "reset", "snapshot"]) {
    assert.equal(flushBeforeStreamAction(type), true, type);
  }
});

test("merges consecutive deltas of the same block", () => {
  const events = [
    { type: "text_start", contentIndex: 0 },
    { type: "text_delta", contentIndex: 0, delta: "hel" },
    { type: "text_delta", contentIndex: 0, delta: "lo" },
    { type: "text_delta", contentIndex: 0, delta: "!" },
    { type: "text_end", contentIndex: 0, content: "hello!" },
  ];
  const merged = coalesceDeltaEvents(events);
  assert.equal(merged.length, 3);
  assert.deepEqual(merged[1], { type: "text_delta", contentIndex: 0, delta: "hello!" });
  assert.equal(merged[0], events[0]);
  assert.equal(merged[2], events[4]);
});

test("never merges across content indexes", () => {
  const events = [
    { type: "thinking_delta", contentIndex: 0, delta: "a" },
    { type: "thinking_delta", contentIndex: 1, delta: "b" },
  ];
  assert.deepEqual(coalesceDeltaEvents(events), events);
});

test("never merges a start/end boundary away", () => {
  const events = [
    { type: "toolcall_start", contentIndex: 1, id: "call-1", toolName: "bash" },
    { type: "toolcall_delta", contentIndex: 1, delta: '{"command":' },
    { type: "toolcall_delta", contentIndex: 1, delta: '"ls"}' },
    { type: "toolcall_end", contentIndex: 1, toolCall: { id: "call-1", name: "bash", arguments: { command: "ls" } } },
  ];
  const merged = coalesceDeltaEvents(events);
  assert.equal(merged.length, 3);
  assert.equal(merged[1].delta, '{"command":"ls"}');
  // the final arguments still replace the assembled raw input
  assert.deepEqual(merged[2].toolCall.arguments, { command: "ls" });
});

test("never merges deltas that carry different tool identities", () => {
  const events = [
    { type: "toolcall_delta", contentIndex: 0, id: "call-1", toolName: "bash", delta: "a" },
    { type: "toolcall_delta", contentIndex: 0, id: "call-2", toolName: "bash", delta: "b" },
  ];
  assert.equal(coalesceDeltaEvents(events).length, 2);
});

test("never merges cumulative or snapshot payloads", () => {
  const events = [
    { type: "text_delta", contentIndex: 0, delta: "a" },
    { type: "text_delta", contentIndex: 0, delta: "b", content: "ab" },
  ];
  assert.equal(coalesceDeltaEvents(events).length, 2);
  const withPartial = [
    { type: "text_delta", contentIndex: 0, delta: "a" },
    { type: "text_delta", contentIndex: 0, delta: "b", partial: { role: "assistant", content: [] } },
  ];
  assert.equal(coalesceDeltaEvents(withPartial).length, 2);
});

test("keeps non-delta and unknown events in order", () => {
  const events = [
    { type: "start" },
    { type: "text_delta", contentIndex: 0, delta: "a" },
    { type: "unknown_event" },
    { type: "text_delta", contentIndex: 0, delta: "b" },
  ];
  const merged = coalesceDeltaEvents(events);
  assert.deepEqual(merged.map((event) => event.type), ["start", "text_delta", "unknown_event", "text_delta"]);
});

test("an empty batch stays empty", () => {
  assert.deepEqual(coalesceDeltaEvents([]), []);
});
