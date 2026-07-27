import assert from "node:assert/strict";
import test from "node:test";

const {
  applyAgentEvent,
  clearStreamSnapshot,
  ensureStreamActive,
  getStreamSnapshot,
} = await import("./stream-session-manager.ts");

test("agent_end keeps the stream active while pi schedules a retry", (t) => {
  const sessionId = "retry-session";
  clearStreamSnapshot(sessionId);
  t.after(() => clearStreamSnapshot(sessionId));
  ensureStreamActive(sessionId);
  applyAgentEvent(sessionId, {
    type: "message_update",
    message: { role: "assistant", content: [{ type: "text", text: "partial failed response" }] },
  });

  const retrying = applyAgentEvent(sessionId, { type: "agent_end", willRetry: true });
  assert.equal(retrying?.phase, "active");
  assert.equal(retrying?.isStreaming, true);
  assert.equal(retrying?.streamingMessage, null);
  assert.equal(retrying?.accumulatedText, "");

  applyAgentEvent(sessionId, { type: "agent_start" });
  applyAgentEvent(sessionId, {
    type: "message_update",
    message: { role: "assistant", content: [{ type: "text", text: "successful retry" }] },
  });
  applyAgentEvent(sessionId, { type: "message_end" });
  const retried = getStreamSnapshot(sessionId);
  assert.equal(retried?.phase, "active");
  assert.equal(retried?.accumulatedText, "successful retry");

  const completed = applyAgentEvent(sessionId, { type: "agent_end" });
  assert.equal(completed?.phase, "completed");
  assert.equal(completed?.isStreaming, false);
});
