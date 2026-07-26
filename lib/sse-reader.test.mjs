import assert from "node:assert/strict";
import test from "node:test";

const { consumeSSEStream, createSSEReader } = await import("./sse-reader.ts");

function streamFromChunks(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function waitFor(predicate, timeoutMs = 1000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("consumeSSEStream associates fragmented id and data lines", async () => {
  const events = [];
  const stream = streamFromChunks([
    "id: stream-a:4\nda",
    "ta: {\"type\":\"message_update\"}\n\n",
    "data: {\"type\":\"heartbeat\"}\n\n",
  ]);

  await consumeSSEStream(stream.getReader(), (data, eventId) => {
    events.push({ data: JSON.parse(data), eventId });
  });

  assert.deepEqual(events, [
    { data: { type: "message_update" }, eventId: "stream-a:4" },
    { data: { type: "heartbeat" }, eventId: undefined },
  ]);
});

test("createSSEReader sends Last-Event-ID when reconnecting", async () => {
  const originalFetch = globalThis.fetch;
  const requestHeaders = [];
  let calls = 0;

  globalThis.fetch = async (_url, init = {}) => {
    calls += 1;
    requestHeaders.push(new Headers(init.headers));
    if (calls === 1) {
      return new Response("id: stream-b:9\ndata: {\"type\":\"message_update\"}\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    return new Response(streamFromChunks(["data: {\"type\":\"connected\"}\n\n"]), {
      headers: { "Content-Type": "text/event-stream" },
    });
  };

  const reader = createSSEReader({
    url: "http://example.test/events",
    onEvent: () => {},
    reconnectBaseMs: 1,
    reconnectMaxMs: 1,
  });

  try {
    reader.connect();
    await waitFor(() => calls >= 2);
    assert.equal(requestHeaders[0].get("Last-Event-ID"), null);
    assert.equal(requestHeaders[1].get("Last-Event-ID"), "stream-b:9");
  } finally {
    reader.close();
    globalThis.fetch = originalFetch;
  }
});
