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

/* ------------------------------------------------------------------------- *
 * message_end 的内联图片载荷（R6）
 *
 * HTTP 那侧有 deferMedia=1，SSE 这侧没有：一条 toolResult 的 message_end 会把
 * 整张 base64 图片原样推给每个监听者，并留在 200 条回放环里。`message_update`
 * 与 `tool_execution_update` 早就瘦身了，最大的那一帧反而没管。
 * ------------------------------------------------------------------------- */

const bigData = (chars) => "A".repeat(chars);
const toolResultEvent = (content) => ({
  type: "message_end",
  message: { role: "toolResult", toolCallId: "call-1", content },
});

test("小图片原样转发（不为省几百字节多一次往返）", () => {
  const event = toolResultEvent([
    { type: "text", text: "ok" },
    { type: "image", mimeType: "image/png", data: bigData(1024) },
  ]);
  assert.equal(projectClientEvent(event), event);
});

test("超过上限的图片剥离载荷，但**块下标不变**", () => {
  const event = toolResultEvent([
    { type: "text", text: "before" },
    { type: "image", mimeType: "image/png", data: bigData(300 * 1024) },
    { type: "text", text: "after" },
  ]);
  const projected = projectClientEvent(event);
  const content = projected.message.content;
  assert.equal(content.length, 3);
  assert.equal(content[0].text, "before");
  assert.equal(content[2].text, "after");
  assert.equal(content[1].type, "image");
  assert.equal(content[1].deferred, true);
  assert.equal(content[1].data, undefined);
  assert.equal(content[1].mimeType, "image/png");
  // 剥离必须真的把字节从帧里拿走，而不是只加一个标记。
  assert.ok(JSON.stringify(projected).length < 2048, JSON.stringify(projected).length);
  // 稠密：没有空洞，每一项都是块（`lib/streaming-message.ts` 的不变量）。
  for (const block of content) assert.ok(block && typeof block.type === "string");
});

test("多张小图加起来超限也剥离（上限是**一帧**的，不是单块的）", () => {
  const event = toolResultEvent(
    Array.from({ length: 6 }, () => ({ type: "image", mimeType: "image/png", data: bigData(60 * 1024) })),
  );
  const projected = projectClientEvent(event);
  assert.equal(projected.message.content.length, 6);
  for (const block of projected.message.content) {
    assert.equal(block.deferred, true);
    assert.equal(block.data, undefined);
  }
});

test("source.data 形态同样算进上限并被剥离", () => {
  const event = toolResultEvent([
    { type: "image", mimeType: "image/png", source: { type: "base64", media_type: "image/png", data: bigData(300 * 1024) } },
  ]);
  const projected = projectClientEvent(event);
  assert.equal(projected.message.content[0].deferred, true);
  assert.equal(projected.message.content[0].source.data, undefined);
});

test("path 承载的图片不算内联载荷，也不被剥离", () => {
  const event = toolResultEvent([
    { type: "image", mimeType: "image/png", path: "/tmp/x.png" },
  ]);
  assert.equal(projectClientEvent(event), event);
});

test("assistant 的 message_end 不受影响（thinking 走 HTTP 的 deferThinking）", () => {
  const event = {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "thinking", thinking: bigData(300 * 1024) }] },
  };
  assert.equal(projectClientEvent(event), event);
});

test("原事件不被就地修改（回放环与文件读的是同一批对象）", () => {
  const data = bigData(300 * 1024);
  const event = toolResultEvent([{ type: "image", mimeType: "image/png", data }]);
  projectClientEvent(event);
  assert.equal(event.message.content[0].data, data);
  assert.equal(event.message.content[0].deferred, undefined);
});
