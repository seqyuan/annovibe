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

test("a coalesced batch applies every delta in order", () => {
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "start" },
    {
      type: "deltas",
      events: [
        { type: "text_start", contentIndex: 0 },
        { type: "text_delta", contentIndex: 0, delta: "a" },
        { type: "text_delta", contentIndex: 0, delta: "b" },
      ],
    },
    { type: "deltas", events: [{ type: "text_end", contentIndex: 0, content: "ab" }] },
  );
  assert.deepEqual(state.streamingMessage.content[0], { type: "text", text: "ab" });
  assert.equal(state.isStreaming, true);
});

test("an empty batch keeps the state untouched", () => {
  const started = reduce(
    INITIAL_STREAMING_STATE,
    { type: "deltas", events: [{ type: "start" }] },
  );
  assert.equal(streamReducer(started, { type: "deltas", events: [] }), started);
});

test("batch order across blocks matches per-delta dispatch", () => {
  const events = [
    { type: "text_start", contentIndex: 0 },
    { type: "text_delta", contentIndex: 0, delta: "hello" },
    { type: "toolcall_start", contentIndex: 1, id: "call-1", toolName: "bash" },
    { type: "toolcall_delta", contentIndex: 1, delta: '{"command":"ls"}' },
    { type: "toolcall_end", contentIndex: 1, toolCall: { id: "call-1", name: "bash", arguments: { command: "ls" } } },
  ];
  const batched = streamReducer(INITIAL_STREAMING_STATE, { type: "deltas", events });
  const sequential = events.reduce(
    (current, event) => streamReducer(current, { type: "delta", event }),
    INITIAL_STREAMING_STATE,
  );
  // timestamps are assigned by the assembler, so compare the assembled blocks.
  assert.deepEqual(batched.streamingMessage.content, sequential.streamingMessage.content);
  assert.equal(batched.isStreaming, sequential.isStreaming);
});

// ---------------------------------------------------------------------------
// Regression: a delta can arrive for an index whose `*_start` was never seen.
//
// The SSE wire format is delta-only and the replay ring is trimmed from the head,
// so after a refresh mid-run the first delta can be `contentIndex > 0`. Assigning
// `content[contentIndex]` then left a sparse array, and `blocks.entries()` /
// `for (const block of content)` yielded `undefined` — every consumer reading
// `block.type` threw `Cannot read properties of undefined (reading 'type')`,
// which the route error boundary turned into a blank page.
// ---------------------------------------------------------------------------

const { MAX_STREAM_CONTENT_INDEX } = await import("./streaming-message.ts");

test("a delta whose contentIndex skips ahead keeps content dense", () => {
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "start" },
    { type: "delta", event: { type: "toolcall_start", contentIndex: 2, id: "t1", toolName: "bash" } },
  );
  const content = state.streamingMessage.content;
  assert.equal(content.length, 3);
  assert.equal(Object.keys(content).length, content.length, "no hole may remain");
  for (const block of content) assert.ok(block, "every slot must hold a block");
  assert.equal(content[2].type, "toolCall");
  assert.equal(content[2].toolCallId, "t1");
  assert.equal(content[0].type, "text");
  assert.equal(content[0].padding, true);
  assert.equal(content[0].text, "");
});

test("padding slots are replaced by the real delta that arrives later", () => {
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "delta", event: { type: "toolcall_start", contentIndex: 1, id: "t1", toolName: "bash" } },
    { type: "delta", event: { type: "text_delta", contentIndex: 0, delta: "hello" } },
  );
  const content = state.streamingMessage.content;
  assert.equal(content.length, 2);
  assert.deepEqual(content[0], { type: "text", text: "hello" });
  assert.equal(content[0].padding, undefined);
  assert.equal(content[1].type, "toolCall");
});

test("a padded slot is not concatenated onto by a later text delta", () => {
  // The update callback must see `undefined` for a padding slot: otherwise a
  // `text_delta` would build on the placeholder instead of starting the block.
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "delta", event: { type: "text_delta", contentIndex: 2, delta: "tail" } },
  );
  const content = state.streamingMessage.content;
  assert.equal(content[2].text, "tail");
  assert.equal(content[0].padding, true);
  assert.equal(content[1].padding, true);
});

test("an absurd contentIndex is ignored instead of allocating", () => {
  const state = reduce(
    INITIAL_STREAMING_STATE,
    { type: "delta", event: { type: "text_delta", contentIndex: 1_000_000, delta: "x" } },
  );
  assert.equal(state.streamingMessage, null);
  assert.ok(MAX_STREAM_CONTENT_INDEX > 0 && MAX_STREAM_CONTENT_INDEX < 1000);
});

test("negative and non-integer indexes are ignored", () => {
  for (const contentIndex of [-1, 1.5, Number.NaN]) {
    const state = reduce(
      INITIAL_STREAMING_STATE,
      { type: "delta", event: { type: "text_delta", contentIndex, delta: "x" } },
    );
    assert.equal(state.streamingMessage, null, `index ${contentIndex} must not create a block`);
  }
});
