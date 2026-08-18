import assert from "node:assert/strict";
import test from "node:test";

const {
  applyCompletionOverlay,
  completionOverlayKey,
  COMPLETION_OVERLAY_GRACE_MS,
} = await import("./completion-overlay.ts");

const assistantMsg = (text, ts = 1000) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  timestamp: ts,
});

const userMsg = (ts = 2000) => ({ role: "user", content: "hi", timestamp: ts });

test("completionOverlayKey: assistant with timestamp → stable key", () => {
  assert.equal(completionOverlayKey(assistantMsg("x", 42)), "assistant:42");
});

test("completionOverlayKey: null for non-assistant or missing timestamp", () => {
  assert.equal(completionOverlayKey(userMsg()), null);
  assert.equal(completionOverlayKey({ role: "assistant" }), null);
});

test("empty overlay returns the same array reference", () => {
  const messages = [assistantMsg("full")];
  const result = applyCompletionOverlay(messages, new Map(), 0);
  assert.equal(result, messages);
});

test("file caught up (equal content) → keeps file version and clears overlay", () => {
  const overlay = new Map();
  overlay.set("assistant:1000", { observedAt: 0, message: assistantMsg("full", 1000) });
  const messages = [assistantMsg("full", 1000)];
  const result = applyCompletionOverlay(messages, overlay, 100);
  assert.equal(result, messages);
  assert.equal(overlay.size, 0);
});

test("partial file version → complete SSE version wins (no truncation rollback)", () => {
  const overlay = new Map();
  overlay.set("assistant:1000", { observedAt: 0, message: assistantMsg("full text", 1000) });
  const messages = [assistantMsg("full", 1000)]; // truncated file copy
  const result = applyCompletionOverlay(messages, overlay, 100);
  assert.notEqual(result, messages);
  assert.equal(result[0].content[0].text, "full text");
});

test("expired overlay → file version wins and entry is deleted", () => {
  const overlay = new Map();
  overlay.set("assistant:1000", { observedAt: 0, message: assistantMsg("full text", 1000) });
  const messages = [assistantMsg("full", 1000)];
  const result = applyCompletionOverlay(messages, overlay, COMPLETION_OVERLAY_GRACE_MS + 1);
  assert.equal(result, messages);
  assert.equal(overlay.size, 0);
});

test("non-assistant messages are left untouched", () => {
  const overlay = new Map();
  overlay.set("assistant:1000", { observedAt: 0, message: assistantMsg("full", 1000) });
  const u = userMsg();
  const messages = [u, assistantMsg("full", 1000)];
  const result = applyCompletionOverlay(messages, overlay, 100);
  assert.equal(result[0], u);
  assert.equal(overlay.size, 0);
});
