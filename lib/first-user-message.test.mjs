import assert from "node:assert/strict";
import test from "node:test";

const { FIRST_MESSAGE_SCAN_BYTES, firstUserMessageFromText, isPlaceholderFirstMessage } = await import(
  "./first-user-message.ts"
);

function line(entry) {
  return JSON.stringify(entry);
}

function header() {
  return line({ type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/p" });
}

function userMessage(text) {
  return line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: text } });
}

test("finds the first user message", () => {
  assert.equal(firstUserMessageFromText(`${header()}\n${userMessage("hello")}\n`), "hello");
});

test("skips metadata entries and assistant turns", () => {
  const text = [
    header(),
    line({ type: "model_change", id: "m1", parentId: null, provider: "p", modelId: "m" }),
    line({ type: "custom_message", id: "c1", parentId: "m1", customType: "x", content: "note" }),
    line({ type: "message", id: "a1", parentId: "c1", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } }),
    userMessage("the real prompt"),
  ].join("\n");
  assert.equal(firstUserMessageFromText(text), "the real prompt");
});

test("reads array content and trims it", () => {
  const text = `${header()}\n${line({ type: "message", id: "u1", message: { role: "user", content: [{ type: "text", text: "  padded  " }] } })}\n`;
  assert.equal(firstUserMessageFromText(text), "padded");
});

test("a truncated final line is not treated as a message", () => {
  const complete = `${header()}\n${userMessage("cut me")}`;
  // Simulate a bounded read that stopped mid-line: the JSON never closes.
  const truncated = complete.slice(0, complete.length - 5);
  assert.equal(firstUserMessageFromText(truncated, false), null);
  // The same text is simply malformed when the caller claims completeness.
  assert.equal(firstUserMessageFromText(truncated, true), null);
});

test("an empty or userless file yields null", () => {
  assert.equal(firstUserMessageFromText(""), null);
  assert.equal(firstUserMessageFromText(`${header()}\n`), null);
  assert.equal(firstUserMessageFromText(`${header()}\n${line({ type: "message", id: "a", message: { role: "assistant", content: [] } })}\n`), null);
});

test("empty user content does not win over a later non-empty message", () => {
  const text = [
    header(),
    line({ type: "message", id: "u0", message: { role: "user", content: "   " } }),
    userMessage("second try"),
  ].join("\n");
  assert.equal(firstUserMessageFromText(text), "second try");
});

test("the placeholder is recognised so the UI cannot print it as a name", () => {
  assert.equal(isPlaceholderFirstMessage("(no messages)"), true);
  assert.equal(isPlaceholderFirstMessage("  "), true);
  assert.equal(isPlaceholderFirstMessage(undefined), true);
  assert.equal(isPlaceholderFirstMessage("real prompt"), false);
});

test("the scan cap is bounded", () => {
  assert.ok(FIRST_MESSAGE_SCAN_BYTES > 5 * 1024);
  assert.ok(FIRST_MESSAGE_SCAN_BYTES <= 1024 * 1024);
});
