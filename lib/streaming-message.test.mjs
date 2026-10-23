import assert from "node:assert/strict";
import test from "node:test";

const { INITIAL_STREAMING_STATE, streamReducer } = await import("./streaming-message.ts");

function reduce(state, ...events) {
  return events.reduce((current, action) => streamReducer(current, action), state);
}

test("assembles text deltas", () => {
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "start" },
    { type: "delta", event: { type: "start" } },
    { type: "delta", event: { type: "text_start", contentIndex: 0 } },
    { type: "delta", event: { type: "text_delta", contentIndex: 0, delta: "hel" } },
    { type: "delta", event: { type: "text_delta", contentIndex: 0, delta: "lo" } },
  );
  assert.equal(state.isStreaming, true);
  assert.deepEqual(state.streamingMessage.content[0], { type: "text", text: "hello" });
});

test("assembles thinking deltas", () => {
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "delta", event: { type: "thinking_start", contentIndex: 0 } },
    { type: "delta", event: { type: "thinking_delta", contentIndex: 0, delta: "plan" } },
    { type: "delta", event: { type: "thinking_end", contentIndex: 0, content: "plan done" } },
  );
  assert.deepEqual(state.streamingMessage.content[0], { type: "thinking", thinking: "plan done" });
});

test("assembles tool call metadata, partial args, and final arguments", () => {
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "delta", event: { type: "toolcall_start", contentIndex: 1, id: "call-1", toolName: "bash" } },
    { type: "delta", event: { type: "toolcall_delta", contentIndex: 1, delta: '{"command":' } },
    { type: "delta", event: { type: "toolcall_delta", contentIndex: 1, delta: '"ls"}' } },
    { type: "delta", event: { type: "toolcall_end", contentIndex: 1, toolCall: { id: "call-1", name: "bash", arguments: { command: "ls" } } } },
  );
  const block = state.streamingMessage.content[1];
  assert.equal(block.type, "toolCall");
  assert.equal(block.toolCallId, "call-1");
  assert.equal(block.toolName, "bash");
  assert.deepEqual(block.input, { command: "ls" });
});

test("uses partial metadata when the delta lacks id/toolName (pi 0.80 raw shape)", () => {
  const partial = {
    role: "assistant",
    model: "m",
    provider: "p",
    content: [{ type: "toolCall", id: "call-2", name: "read", arguments: {} }],
  };
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "delta", event: { type: "toolcall_start", contentIndex: 0, partial } },
  );
  assert.equal(state.streamingMessage.content[0].toolCallId, "call-2");
  assert.equal(state.streamingMessage.content[0].toolName, "read");
});

test("snapshot replaces the streaming message", () => {
  const message = {
    role: "assistant",
    content: [{ type: "text", text: "snapshot" }],
    model: "m",
    provider: "p",
  };
  const state = streamReducer(INITIAL_STREAMING_STATE, { type: "snapshot", message });
  assert.equal(state.streamingMessage.content[0].text, "snapshot");
});

test("end and reset clear the stream", () => {
  const started = streamReducer(INITIAL_STREAMING_STATE, { type: "start" });
  assert.equal(started.isStreaming, true);
  assert.equal(streamReducer(started, { type: "end" }).streamingMessage, null);
  assert.equal(streamReducer(started, { type: "reset" }).isStreaming, false);
});

test("ignores deltas without a valid content index", () => {
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "delta", event: { type: "text_delta", delta: "lost" } },
  );
  assert.equal(state.streamingMessage, null);
});
