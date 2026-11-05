import assert from "node:assert/strict";
import test from "node:test";

const { projectClientEvent } = await import("./agent-event-wire.ts");

test("message_update drops cumulative message and partial, keeping the delta", () => {
  const event = {
    type: "message_update",
    message: { role: "assistant", content: [{ type: "text", text: "hello" }] },
    assistantMessageEvent: {
      type: "text_delta",
      contentIndex: 0,
      delta: "hello",
      partial: { role: "assistant", content: [{ type: "text", text: "hello" }] },
    },
  };
  const projected = projectClientEvent(event);
  assert.equal(projected.type, "message_update");
  assert.equal(projected.message, undefined);
  assert.equal(projected.assistantMessageEvent.partial, undefined);
  assert.equal(projected.assistantMessageEvent.delta, "hello");
});

test("toolcall deltas gain id/toolName metadata from partial", () => {
  const event = {
    type: "message_update",
    assistantMessageEvent: {
      type: "toolcall_delta",
      contentIndex: 1,
      delta: '{"command"',
      partial: {
        role: "assistant",
        content: [
          { type: "text", text: "" },
          { type: "toolCall", id: "call-1", name: "bash", arguments: {} },
        ],
      },
    },
  };
  const projected = projectClientEvent(event);
  assert.equal(projected.assistantMessageEvent.id, "call-1");
  assert.equal(projected.assistantMessageEvent.toolName, "bash");
  assert.equal(projected.assistantMessageEvent.partial, undefined);
});

test("tool execution updates carry one progress line, not the cumulative snapshot", () => {
  const projected = projectClientEvent({
    type: "tool_execution_update",
    toolCallId: "call-1",
    toolName: "bash",
    args: { command: "sleep 10" },
    partialResult: { content: [{ type: "text", text: "line 1\nworker reading sample.h5ad...\n" }] },
  });
  assert.deepEqual(projected, {
    type: "tool_execution_update",
    toolCallId: "call-1",
    toolName: "bash",
    progress: "worker reading sample.h5ad...",
  });
  // The cumulative snapshot must not survive: it is O(n) per event and it is kept
  // in the 200-event replay buffer.
  assert.equal("partialResult" in projected, false);
});

test("a 1 MB tool snapshot projects to a bounded progress line", () => {
  const huge = `start\n${"x".repeat(1_000_000)}\n`;
  const projected = projectClientEvent({
    type: "tool_execution_update",
    toolCallId: "call-1",
    toolName: "bash",
    partialResult: { content: [{ type: "text", text: huge }] },
  });
  assert.ok(projected.progress.length <= 500, `progress=${projected.progress.length}`);
  assert.ok(JSON.stringify(projected).length <= 600, `wire=${JSON.stringify(projected).length}`);
});

test("a snapshot without text yields a null progress", () => {
  const projected = projectClientEvent({
    type: "tool_execution_update",
    toolCallId: "call-1",
    toolName: "bash",
    partialResult: { content: [{ type: "image", data: "abc" }] },
  });
  assert.equal(projected.progress, null);
});

test("other events pass through", () => {
  const event = { type: "message_end", message: { role: "assistant", content: [] } };
  assert.equal(projectClientEvent(event), event);
});
